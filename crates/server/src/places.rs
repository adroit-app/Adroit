//! The sources offered when a window chooses a working directory.
use adroit_protocol::file::FileReply;
use std::path::PathBuf;
use std::sync::Arc;

pub struct Places {
    pub roots: Vec<PathBuf>,
    pub ghq: bool,
}
impl Default for Places {
    fn default() -> Self {
        Self {
            roots: Vec::new(),
            ghq: true,
        }
    }
}

/// Reads the machine's current choice of directory sources.
pub trait Source: Send + Sync {
    fn read(&self) -> Result<Places, String>;
    /// The configured scratch folder; none uses the machine's own folder.
    fn scratch(&self) -> Result<Option<PathBuf>, String> {
        Ok(None)
    }
}

pub(crate) async fn read(source: Option<Arc<dyn Source>>, env: &adroit_vcs::ghq::Env) -> FileReply {
    let loaded = tokio::task::spawn_blocking(move || {
        let places = source.map_or_else(|| Ok(Places::default()), |source| source.read())?;
        let (folders, truncated) = adroit_files::folders_in(&places.roots);
        Ok::<_, String>((places, folders, truncated))
    })
    .await;
    let (places, folders, truncated) = match loaded {
        Ok(Ok(loaded)) => loaded,
        Ok(Err(reason)) => return FileReply::Refused { reason },
        Err(error) => {
            return FileReply::Refused {
                reason: error.to_string(),
            };
        }
    };
    let (repositories, ghq_roots) = if places.ghq {
        tokio::join!(adroit_vcs::ghq::list(env), adroit_vcs::ghq::roots(env))
    } else {
        (Vec::new(), Vec::new())
    };
    let clones = !ghq_roots.is_empty();
    let mut roots = Vec::new();
    for root in ghq_roots.into_iter().chain(places.roots) {
        let root = root.display().to_string();
        if !roots.contains(&root) {
            roots.push(root);
        }
    }
    FileReply::Places {
        roots,
        folders,
        repositories: repositories
            .into_iter()
            .map(|path| path.display().to_string())
            .collect(),
        clones,
        truncated,
    }
}
