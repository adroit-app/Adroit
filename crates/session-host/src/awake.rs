//! Idle-sleep inhibitors owned by a session host, not by its server.

use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::process::Command;
use tokio::task::JoinHandle;

const RETRY_FIRST: Duration = Duration::from_secs(5);
const RETRY_MOST: Duration = Duration::from_secs(300);

pub(crate) struct Awake {
    tasks: Vec<JoinHandle<()>>,
}
impl Awake {
    pub(crate) fn take() -> Self {
        Self::start(inhibitors(), RETRY_FIRST)
    }
    fn start(programs: Vec<(String, Vec<String>)>, retry: Duration) -> Self {
        let tasks = programs
            .into_iter()
            .map(|(program, args)| tokio::spawn(hold(program, args, retry)))
            .collect();
        Self { tasks }
    }
}

async fn hold(program: String, args: Vec<String>, retry: Duration) {
    let mut delay = retry;
    loop {
        let began = Instant::now();
        match Command::new(&program)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
        {
            Ok(mut child) => {
                // wait() closes the child's stdin unless its pipe is held separately.
                let _pipe = child.stdin.take();
                match child.wait().await {
                    Ok(status) if !status.success() => {
                        eprintln!("idle-sleep inhibitor {program} ended: {status}")
                    }
                    Err(error) => {
                        eprintln!("idle-sleep inhibitor {program} could not be awaited: {error}")
                    }
                    _ => {}
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => eprintln!("idle-sleep inhibitor {program} could not start: {error}"),
        }
        let held = began.elapsed();
        tokio::time::sleep(delay).await;
        delay = if held >= RETRY_FIRST {
            retry
        } else {
            delay.saturating_mul(2).min(RETRY_MOST)
        };
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

fn inhibitors() -> Vec<(String, Vec<String>)> {
    #[cfg(target_os = "macos")]
    {
        vec![(
            "/usr/bin/caffeinate".into(),
            vec!["-i".into(), "-w".into(), std::process::id().to_string()],
        )]
    }
    #[cfg(target_os = "linux")]
    {
        let reason = format!("adroit-next: session host {}", std::process::id());
        vec![
            (
                "systemd-inhibit".into(),
                vec![
                    "--no-ask-password".into(),
                    "--what=idle".into(),
                    "--who=adroit-next".into(),
                    format!("--why={reason}"),
                    "--mode=block".into(),
                    "cat".into(),
                ],
            ),
            (
                "gnome-session-inhibit".into(),
                vec![
                    "--app-id".into(),
                    "adroit-next".into(),
                    "--reason".into(),
                    reason,
                    "--inhibit".into(),
                    "suspend".into(),
                    "cat".into(),
                ],
            ),
        ]
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    fn alive(pid: &str) -> bool {
        Command::new("kill")
            .args(["-0", pid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    }

    #[tokio::test]
    async fn a_helper_waits_on_the_hosts_pipe_and_ends_when_its_owner_is_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pid");
        let script =
            "open my $f, '>', $ARGV[0] or die $!; print $f qq($$); close $f; while (<STDIN>) {}";
        let guard = Awake::start(
            vec![(
                "perl".into(),
                vec!["-e".into(), script.into(), path.display().to_string()],
            )],
            Duration::from_millis(10),
        );
        let pid = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(pid) = std::fs::read_to_string(&path)
                    && !pid.is_empty()
                {
                    break pid;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(alive(&pid));
        drop(guard);
        tokio::time::timeout(Duration::from_secs(5), async {
            while alive(&pid) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
}
