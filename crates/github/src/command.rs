//! Running `gh`, `git`, `jj` and `curl`, and why one failed.

use std::path::Path;

use tokio::process::Command;

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error("cannot run {program}: {source}")]
    Spawn {
        program: String,
        source: std::io::Error,
    },
    #[error("{program} failed: {stderr}")]
    Failed { program: String, stderr: String },
}

/// What `program` prints, run with `args` in `cwd`, or why it failed.
pub(crate) async fn run(program: &str, args: &[&str], cwd: Option<&Path>) -> Result<String, Error> {
    run_with_env(program, args, cwd, &[]).await
}

pub(crate) async fn github(args: &[&str]) -> Result<String, Error> {
    run_with_env("gh", args, None, &[("GH_HOST", "github.com")]).await
}

async fn run_with_env(
    program: &str,
    args: &[&str],
    cwd: Option<&Path>,
    env: &[(&str, &str)],
) -> Result<String, Error> {
    let mut cmd = Command::new(program);
    cmd.envs(env.iter().copied());
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    if let Some(cwd) = cwd {
        cmd.current_dir(cwd);
    }
    let out = cmd.output().await.map_err(|source| Error::Spawn {
        program: program.into(),
        source,
    })?;
    if !out.status.success() {
        return Err(Error::Failed {
            program: program.into(),
            stderr: String::from_utf8_lossy(&out.stderr).trim().to_string(),
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}
