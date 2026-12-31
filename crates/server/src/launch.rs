//! Starting a session with the choices an agent's start through MCP, or a
//! program's from the command line, makes: its profile, model, permissions,
//! worktree and name.

use std::path::{Path, PathBuf};

use adroit_protocol::sessions::{Fetched, Launch, Session, SessionsReply, SessionsRequest};
use adroit_sessions::sessions::{Sessions, Startup, agent_name};

/// Starts the session `launch` chooses. Naming it and confirming its model
/// follow with [`settle`], once whoever started it has recorded what it
/// keeps of the start.
///
/// With `model_needed`, a launch that names no model where its profile offers
/// several is refused with those it offers.
pub(crate) async fn start(
    sessions: &Sessions,
    launch: &Launch,
    model_needed: bool,
) -> Result<Session, String> {
    let Launch {
        cwd,
        profile,
        agent,
        model,
        permissions,
        worktree,
        base,
        name,
    } = launch;
    let configured = sessions.configured()?;
    let agent = crate::profiles::select(
        &configured.agents,
        configured.default_agent(),
        profile.as_deref(),
        agent.as_deref(),
    )?;
    if let Some(name) = name {
        agent_name(name)?;
    }
    if base.is_some() && worktree.is_none() {
        return Err("a base revision needs a new worktree".into());
    }
    let from = base.as_ref().map(|revision| Fetched::Revision {
        revision: revision.clone(),
    });
    if model.is_some() || permissions.is_some() {
        directory(cwd).await?;
    }
    let meta = permissions
        .as_ref()
        .map(|permissions| serde_json::json!({"acpAdapter":{"permissions":permissions}}));
    if model.is_some() || model_needed || meta.is_some() {
        return configured
            .start_selected(
                cwd,
                agent,
                worktree.as_deref(),
                from.as_ref(),
                Startup {
                    model: model.as_deref(),
                    model_needed,
                    meta: meta.as_ref(),
                },
            )
            .await;
    }
    let request = SessionsRequest::Start {
        options_cwd: None,
        profile_revision: None,
        config_options: Vec::new(),
        cwd: cwd.clone(),
        agent: agent.into(),
        resume: None,
        worktree: worktree.clone(),
        from,
    };
    match configured.answer(request).await {
        SessionsReply::Started { session } => Ok(session),
        SessionsReply::Refused { reason } | SessionsReply::SignInRequired { reason } => Err(reason),
        _ => Err("the sessions answered something other than the session started".into()),
    }
}

/// Names the started `session` as `launch` asks, and confirms the agent
/// took the model asked for, before anything is sent to it.
pub(crate) async fn settle(
    sessions: &Sessions,
    session: &Session,
    launch: &Launch,
) -> Result<(), String> {
    if let Some(name) = &launch.name {
        let name = agent_name(name)?;
        sessions
            .name_from_agent(&session.id, name)
            .await
            .map_err(|error| {
                format!(
                    "the session {} started, but could not be named: {error}",
                    session.id
                )
            })?;
    }
    if let Some(model) = &launch.model {
        let socket =
            adroit_sessions::relay::socket_for(&sessions.dir, &format!("session/{}", session.id))
                .ok_or("invalid session id")?;
        let logged = adroit_sessions::archive::logged(&socket, u64::MAX)
            .await
            .map_err(|_| {
                format!(
                    "the session {} started, but its actual model could not be confirmed; no first prompt was sent",
                    session.id
                )
            })?;
        if !adroit_sessions::startup::applied(&logged, model) {
            return Err(format!(
                "the session {} started, but the native setup did not accept the requested model; no first prompt was sent",
                session.id
            ));
        }
    }
    Ok(())
}

/// The real directory `path` names, which must be absolute.
pub(crate) async fn directory(path: &str) -> Result<PathBuf, String> {
    if !Path::new(path).is_absolute() {
        return Err("session filters require absolute directories".into());
    }
    let real = tokio::fs::canonicalize(path)
        .await
        .map_err(|error| format!("cannot read directory {path}: {error}"))?;
    if !tokio::fs::metadata(&real)
        .await
        .map_err(|error| error.to_string())?
        .is_dir()
    {
        return Err(format!("{path} is not a directory"));
    }
    Ok(real)
}
