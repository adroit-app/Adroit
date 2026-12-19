//! ghq clones run where the user can answer them: a machine terminal.

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use adroit_protocol::file::{CloneOffer, FileReply};
use adroit_vcs::CloneTarget;

use crate::places::{Places, Source};
use crate::terminals::Terminals;

const RUN: &str = r#"status_file=$1
shift
tries=0
while [ ! -f "$status_file.ready" ] && [ "$tries" -lt 200 ]; do
    sleep 0.05
    tries=$((tries + 1))
done
if [ -f "$status_file.ready" ]; then
    "$@"
    result=$?
else
    printf 'Clone could not be registered.\n'
    result=125
fi
(umask 077; printf '%s\n' "$result" > "$status_file.next") && mv -f "$status_file.next" "$status_file"
if [ "$result" -ne 0 ]; then
    printf '\nClone failed (exit %s). Press Enter to close.\n' "$result"
    IFS= read -r ignored
fi
exit "$result"
"#;

pub(crate) struct Clones {
    dir: PathBuf,
    starting: tokio::sync::Mutex<()>,
    /// What ghq runs with.
    variables: Option<Arc<dyn crate::environments::Variables>>,
}

pub(crate) struct Offers {
    kept: Vec<PathBuf>,
    incomplete: std::collections::HashSet<String>,
}

impl Offers {
    pub(crate) fn get(&self, typed: &str) -> Option<CloneOffer> {
        let target = CloneTarget::parse(typed)?;
        (self.incomplete.contains(&target.path.to_ascii_lowercase())
            || target.kept_in(&self.kept).is_none())
        .then_some(CloneOffer {
            target: target.typed,
            path: target.path,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn one_offers_snapshot_reuses_kept_paths_and_reopens_an_incomplete_clone() {
        let dir = tempfile::tempdir().unwrap();
        let clones = Clones::new(dir.path().join("clones"));
        let status = clones.prepare().unwrap();
        clones
            .record(
                "0123456789abcdef0123456789abcdef",
                &Job {
                    target: "github.com/o/pending".into(),
                    status,
                },
            )
            .unwrap();
        let offered = clones
            .offers(vec![
                PathBuf::from("/ghq/github.com/o/kept"),
                PathBuf::from("/ghq/github.com/o/pending"),
            ])
            .unwrap();
        assert!(offered.get("https://github.com/o/kept").is_none());
        assert!(offered.get("github.com/o/pending").is_some());
        assert_eq!(
            offered.get("ssh://git@github.com/o/new.git"),
            Some(CloneOffer {
                target: "ssh://git@github.com/o/new.git".into(),
                path: "github.com/o/new".into()
            })
        );
    }

    #[test]
    fn incomplete_clones_are_not_advertised_as_regular_work_folders() {
        let dir = tempfile::tempdir().unwrap();
        let clones = Clones::new(dir.path().join("clones"));
        let mut paths = Vec::new();
        for (index, (name, result)) in [("pending", "running"), ("failed", "1"), ("ready", "0")]
            .into_iter()
            .enumerate()
        {
            let status = clones.prepare().unwrap();
            std::fs::write(&status, result).unwrap();
            clones
                .record(
                    &format!("{index:032x}"),
                    &Job {
                        target: format!("github.com/o/{name}"),
                        status,
                    },
                )
                .unwrap();
            paths.push(format!("/ghq/github.com/o/{name}"));
        }
        paths.push("/ghq/github.com/o/failed-other".into());
        let FileReply::Repositories { paths } =
            clones.filter_reply(FileReply::Repositories { paths })
        else {
            panic!("not repositories");
        };
        assert_eq!(
            paths,
            ["/ghq/github.com/o/ready", "/ghq/github.com/o/failed-other"]
        );
    }

    #[tokio::test]
    async fn a_failed_or_interrupted_clone_never_offers_a_partial_repository_after_restart() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("clones");
        let clones = Clones::new(folder.clone());
        let status = clones.prepare().unwrap();
        let after = "0123456789abcdef0123456789abcdef";
        clones
            .record(
                after,
                &Job {
                    target: "github.com/o/r".into(),
                    status: status.clone(),
                },
            )
            .unwrap();
        assert_eq!(
            std::fs::metadata(&folder).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(&status).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            std::fs::metadata(folder.join(format!("{after}.json")))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        let restarted = Clones::new(folder);
        let terminals = Terminals::new(dir.path().join("terminals"), vec![]);
        for outcome in ["1\n", "130\n", ""] {
            std::fs::write(&status, outcome).unwrap();
            assert_eq!(
                restarted
                    .finished(&terminals, "github.com/o/r", after)
                    .await
                    .unwrap(),
                FileReply::Cloned {
                    running: false,
                    path: None
                }
            );
        }
        std::fs::write(&status, "running\n").unwrap();
        assert_eq!(
            restarted
                .finished(&terminals, "github.com/o/r", after)
                .await
                .unwrap(),
            FileReply::Cloned {
                running: true,
                path: None
            }
        );
        assert!(
            restarted
                .finished(&terminals, "github.com/other/repo", after)
                .await
                .unwrap_err()
                .contains("another repository")
        );
        assert!(
            restarted
                .finished(&terminals, "github.com/o/r", "../../other")
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn turning_off_ghq_refuses_a_direct_clone_without_starting_a_terminal() {
        struct Off;
        impl Source for Off {
            fn read(&self) -> Result<Places, String> {
                Ok(Places {
                    ghq: false,
                    roots: vec![],
                })
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("clones");
        let clones = Clones::new(folder.clone());
        let terminals = Terminals::new(dir.path().join("terminals"), vec![]);
        assert_eq!(
            offer(&clones, Some(Arc::new(Off)), "github.com/o/r")
                .await
                .unwrap(),
            FileReply::CloneOffer { repository: None }
        );
        assert!(
            clones
                .start(
                    Some(Arc::new(Off)),
                    &terminals,
                    Some(dir.path()),
                    "github.com/o/r",
                    (80, 24)
                )
                .await
                .unwrap_err()
                .contains("does not offer")
        );
        assert!(!folder.exists());
        assert_eq!(terminals.list().await.unwrap(), vec![]);
    }
}

#[derive(Serialize, Deserialize)]
struct Job {
    target: String,
    status: PathBuf,
}
struct Saved {
    updated: std::time::SystemTime,
    terminal: String,
    job: Job,
}

impl Clones {
    pub(crate) fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            starting: tokio::sync::Mutex::new(()),
            variables: None,
        }
    }

    pub(crate) fn offers(&self, kept: Vec<PathBuf>) -> Result<Offers, String> {
        Ok(Offers {
            kept,
            incomplete: self
                .incomplete()?
                .into_iter()
                .map(|target| target.trim_start_matches('/').to_string())
                .collect(),
        })
    }

    fn latest(&self, target: &CloneTarget) -> Result<Option<(String, Job)>, String> {
        Ok(self
            .saved()?
            .remove(&target.path.to_ascii_lowercase())
            .map(|saved| (saved.terminal, saved.job)))
    }

    fn saved(&self) -> Result<std::collections::BTreeMap<String, Saved>, String> {
        let entries = match std::fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Default::default());
            }
            Err(error) => return Err(error.to_string()),
        };
        let mut found: std::collections::BTreeMap<String, Saved> = Default::default();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|id| id.to_str()) else {
                continue;
            };
            if adroit_term::id_of(id).is_none() {
                continue;
            }
            let bytes = std::fs::read(&path).map_err(|error| error.to_string())?;
            let job: Job = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
            let updated = entry
                .metadata()
                .and_then(|metadata| metadata.modified())
                .map_err(|error| error.to_string())?;
            let key = job.target.to_ascii_lowercase();
            if found.get(&key).is_none_or(|old| old.updated <= updated) {
                found.insert(
                    key,
                    Saved {
                        updated,
                        terminal: id.to_string(),
                        job,
                    },
                );
            }
        }
        Ok(found)
    }

    fn incomplete(&self) -> Result<Vec<String>, String> {
        self.saved()?
            .into_iter()
            .filter_map(
                |(target, saved)| match std::fs::read_to_string(saved.job.status) {
                    Ok(status) if status.trim() == "0" => None,
                    Ok(_) => Some(Ok(format!("/{target}"))),
                    Err(error) => Some(Err(error.to_string())),
                },
            )
            .collect()
    }

    pub(crate) fn filter_reply(&self, mut reply: FileReply) -> FileReply {
        let incomplete = match self.incomplete() {
            Ok(incomplete) => incomplete,
            Err(reason) => return FileReply::Refused { reason },
        };
        match &mut reply {
            FileReply::Places {
                roots,
                folders,
                repositories,
                ..
            } => {
                for paths in [roots, folders, repositories] {
                    retain_complete(paths, &incomplete);
                }
            }
            FileReply::Repositories { paths } => retain_complete(paths, &incomplete),
            _ => {}
        }
        reply
    }

    fn prepare(&self) -> Result<PathBuf, String> {
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.dir)
            .map_err(|error| error.to_string())?;
        let token =
            adroit_link::Fingerprint::of(adroit_link::Identity::generate().public()).to_string();
        let status = self.dir.join(format!("{token}.status"));
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&status)
            .and_then(|mut file| file.write_all(b"running\n"))
            .map_err(|error| error.to_string())?;
        Ok(status)
    }

    fn record(&self, terminal: &str, job: &Job) -> Result<(), String> {
        let bytes = serde_json::to_vec(job).map_err(|error| error.to_string())?;
        let pending = self.dir.join(format!("{terminal}.pending"));
        let result = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&pending)
            .and_then(|mut file| file.write_all(&bytes))
            .and_then(|()| std::fs::rename(&pending, self.dir.join(format!("{terminal}.json"))));
        if result.is_err() {
            let _ = std::fs::remove_file(pending);
        }
        result.map_err(|error| error.to_string())
    }
}

async fn enabled(source: Option<Arc<dyn Source>>) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        source
            .map_or_else(|| Ok(Places::default()), |source| source.read())
            .map(|places| places.ghq)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) async fn offer(
    clones: &Clones,
    source: Option<Arc<dyn Source>>,
    typed: &str,
) -> Result<FileReply, String> {
    if CloneTarget::parse(typed).is_none() || !clones.available(source).await? {
        return Ok(FileReply::CloneOffer { repository: None });
    }
    let repository = clones.offers(clones.repositories().await)?.get(typed);
    Ok(FileReply::CloneOffer { repository })
}

impl Clones {
    pub(crate) fn with_variables(
        mut self,
        variables: Arc<dyn crate::environments::Variables>,
    ) -> Self {
        self.variables = Some(variables);
        self
    }

    /// The variables ghq runs with; none while they cannot be read, as a
    /// listing has no one to tell.
    pub(crate) fn env(&self) -> Vec<(String, String)> {
        self.variables
            .as_ref()
            .and_then(|variables| variables.read().ok())
            .unwrap_or_default()
    }

    /// The repositories ghq keeps.
    pub(crate) async fn repositories(&self) -> Vec<PathBuf> {
        adroit_vcs::ghq::list(&self.env()).await
    }

    pub(crate) async fn available(&self, source: Option<Arc<dyn Source>>) -> Result<bool, String> {
        Ok(enabled(source).await? && !adroit_vcs::ghq::roots(&self.env()).await.is_empty())
    }

    pub(crate) async fn start(
        &self,
        source: Option<Arc<dyn Source>>,
        terminals: &Terminals,
        home: Option<&Path>,
        typed: &str,
        size: (u16, u16),
    ) -> Result<FileReply, String> {
        let _starting = self.starting.lock().await;
        let target = CloneTarget::parse(typed).ok_or("not a repository to clone")?;
        if !self.available(source).await? {
            return Err("this machine does not offer ghq clones".into());
        }
        let mut failed = false;
        if let Some((id, job)) = self.latest(&target)? {
            let status = std::fs::read_to_string(&job.status).map_err(|error| error.to_string())?;
            if status.trim() == "running" {
                match terminals.confirmed(&id).await {
                    Ok(Some(terminal)) if terminal.running => {
                        return Ok(FileReply::Cloning { terminal });
                    }
                    Ok(_) => {
                        failed = std::fs::read_to_string(&job.status)
                            .map_err(|error| error.to_string())?
                            .trim()
                            != "0"
                    }
                    Err(reason) => {
                        return Err(format!("the earlier clone could not be checked: {reason}"));
                    }
                }
            } else {
                failed = status.trim() != "0";
                if failed
                    && let Ok(Some(terminal)) = terminals.confirmed(&id).await
                    && terminal.running
                {
                    return Ok(FileReply::Cloning { terminal });
                }
            }
        }
        if let Some(path) = adroit_vcs::ghq::kept(&target, &self.env()).await {
            if failed {
                return Err(format!(
                    "an earlier clone failed; inspect {} before cloning it again",
                    path.display()
                ));
            }
            return Ok(FileReply::Cloned {
                running: false,
                path: Some(path.display().to_string()),
            });
        }
        let home = home.ok_or("this machine names no home folder")?;
        let (program, args) = adroit_vcs::ghq::get(&target);
        let status = self.prepare()?;
        // Arguments are passed separately: an address is never shell source.
        let command = [
            "sh".into(),
            "-c".into(),
            RUN.into(),
            "adroit-clone".into(),
            status.display().to_string(),
            program,
        ]
        .into_iter()
        .chain(args)
        .collect();
        let terminal = match terminals
            .start(
                &home.display().to_string(),
                command,
                size.0,
                size.1,
                &format!("Clone {}", target.path),
            )
            .await
        {
            Ok(terminal) => terminal,
            Err(reason) => {
                let _ = std::fs::remove_file(status);
                return Err(reason);
            }
        };
        if let Err(reason) = self.record(
            &terminal.id,
            &Job {
                target: target.path,
                status: status.clone(),
            },
        ) {
            let _ = terminals.stop(&terminal.id).await;
            let _ = std::fs::remove_file(status);
            return Err(reason);
        }
        let ready = PathBuf::from(format!("{}.ready", status.display()));
        if let Err(error) = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(ready)
        {
            let _ = terminals.stop(&terminal.id).await;
            return Err(error.to_string());
        }
        Ok(FileReply::Cloning { terminal })
    }

    pub(crate) async fn finished(
        &self,
        terminals: &Terminals,
        typed: &str,
        after: &str,
    ) -> Result<FileReply, String> {
        let target = CloneTarget::parse(typed).ok_or("not a repository to clone")?;
        adroit_term::id_of(after).ok_or("not a terminal id")?;
        let bytes = std::fs::read(self.dir.join(format!("{after}.json")))
            .map_err(|error| format!("the clone is not recorded: {error}"))?;
        let job: Job = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
        if !job.target.eq_ignore_ascii_case(&target.path) {
            return Err("that terminal cloned another repository".into());
        }
        let mut status = std::fs::read_to_string(&job.status).map_err(|error| error.to_string())?;
        if status.trim() == "running"
            && !matches!(
                terminals.confirmed(after).await,
                Ok(None)
                    | Ok(Some(adroit_protocol::terminals::Terminal {
                        running: false,
                        ..
                    }))
            )
        {
            return Ok(FileReply::Cloned {
                running: true,
                path: None,
            });
        }
        if status.trim() == "running" {
            status = std::fs::read_to_string(&job.status).map_err(|error| error.to_string())?;
        }
        Ok(FileReply::Cloned {
            running: false,
            path: if status.trim() == "0" {
                adroit_vcs::ghq::kept(&target, &self.env())
                    .await
                    .map(|path| path.display().to_string())
            } else {
                None
            },
        })
    }
}

fn retain_complete(paths: &mut Vec<String>, incomplete: &[String]) {
    paths.retain(|path| {
        let path = path.trim_end_matches('/').to_ascii_lowercase();
        !incomplete.iter().any(|target| path.ends_with(target))
    });
}
