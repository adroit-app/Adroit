//! What a window of the content shows, and the names new sessions are given.

use std::path::PathBuf;

use adroit_model::profile::ProfileId;
use adroit_model::{AgentPermissions, DraftId, EnvironmentId};

use super::{Kept, KeptNode, KeptTab};

/// What a window shows, by the environment it belongs to and its own
/// identity there.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Tab {
    /// A Claude Code session, by id.
    Session(EnvironmentId, String),
    /// A shell adroit started in a worktree, by the daemon's id.
    Terminal(EnvironmentId, u128),
    /// A session not started yet: the next prompt sent from here starts it.
    Draft {
        environment: EnvironmentId,
        worktree: PathBuf,
        id: DraftId,
    },
    /// A file shown in the viewer of its kind.
    Viewer(EnvironmentId, PathBuf),
    /// A pull request or an issue `number` of `listing` in the repository at
    /// `repository`, read whole from GitHub.
    GitHub {
        environment: EnvironmentId,
        repository: PathBuf,
        listing: adroit_model::github::Listing,
        number: u64,
    },
    /// An image `session`'s console drew, `width` by `height` pixels, shown
    /// in the image viewer from the copy the window keeps by `id`.
    Drawn {
        environment: EnvironmentId,
        session: String,
        id: u64,
        width: u32,
        height: u32,
    },
}

/// Whether the prompt is shown under the console of a window showing `tab`, or
/// with nothing open: a shell takes every key in the console itself, and a
/// viewer has no console.
pub fn shows_prompt(tab: Option<&Tab>) -> bool {
    !matches!(
        tab,
        Some(Tab::Terminal(..) | Tab::Viewer(..) | Tab::Drawn { .. } | Tab::GitHub { .. })
    )
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DraftOptions {
    /// The profile chosen, which names its agent; the default profile when
    /// none is.
    pub profile: Option<ProfileId>,
    pub model: Option<String>,
    pub permissions: AgentPermissions,
}

impl DraftOptions {
    /// The options chosen with nothing open, used up by the draft they were
    /// chosen for, or else the defaults.
    pub fn for_new_draft(next: &mut Option<Self>) -> Self {
        next.take().unwrap_or_default()
    }
}

impl Tab {
    pub fn draft(environment: EnvironmentId, worktree: impl Into<PathBuf>) -> Self {
        Self::Draft {
            environment,
            worktree: worktree.into(),
            id: DraftId::new(),
        }
    }

    pub fn environment(&self) -> &EnvironmentId {
        match self {
            Tab::Session(environment, _)
            | Tab::Terminal(environment, _)
            | Tab::Viewer(environment, _)
            | Tab::Draft { environment, .. }
            | Tab::Drawn { environment, .. }
            | Tab::GitHub { environment, .. } => environment,
        }
    }
}

/// How a tab is kept for the next run of the window: `<environment>@` and
/// what it is in that environment, or what it is alone in a window without
/// an environment, as every tab was kept before environments. A draft holds
/// nothing to come back to, a viewer opens again from the tree in a moment, as does a pull
/// request or an issue,
/// and an image drawn is gone with the window that kept it, so none is kept.
pub fn kept_name(tab: &Tab) -> Option<String> {
    let name = match tab {
        Tab::Session(_, id) => format!("session:{id}"),
        Tab::Terminal(_, id) => format!("terminal:{id:x}"),
        Tab::Draft { .. } | Tab::Viewer(..) | Tab::Drawn { .. } | Tab::GitHub { .. } => {
            return None;
        }
    };
    let environment = tab.environment();
    Some(if environment.is_unbound() {
        name
    } else {
        format!("{environment}@{name}")
    })
}

/// The tab a name [`kept_name`] gave stands for, in `window`'s environment
/// when the name was kept without one.
pub fn from_kept(name: &str, window: &EnvironmentId) -> Option<Tab> {
    let name = name.trim();
    // An environment's id holds no `:`, so a name that starts with what it
    // is was kept without one, whatever `@` its session id holds.
    let (environment, name) = match name.split_once('@') {
        Some((environment, rest)) if !environment.contains(':') => {
            (EnvironmentId::new(environment), rest)
        }
        _ => (window.clone(), name),
    };
    if let Some(id) = name.strip_prefix("session:") {
        return Some(Tab::Session(environment, id.to_string()));
    }
    let id = name.strip_prefix("terminal:")?;
    u128::from_str_radix(id, 16)
        .ok()
        .map(|id| Tab::Terminal(environment, id))
}

/// The content kept for the next run, as it is written down: each window by
/// the name [`kept_name`] gave its tab.
pub fn kept_text(kept: &Kept<String>) -> String {
    serde_json::to_string(kept).expect("the content kept is plain data")
}

/// The content [`kept_text`] wrote. A window kept only the one tab it
/// showed before the rest of the content was kept, by its name alone, which
/// reads as that tab alone; anything else reads as nothing kept.
pub fn read_kept(text: &str) -> Kept<String> {
    if let Ok(kept) = serde_json::from_str(text) {
        return kept;
    }
    match from_kept(text, &EnvironmentId::unbound()) {
        Some(_) => Kept {
            tabs: vec![KeptTab {
                root: KeptNode::Window(text.trim().to_string()),
                focus: 0,
            }],
            current: 0,
        },
        None => Kept::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content::{Axis, Content};
    use crate::testing::here;

    #[test]
    fn options_chosen_with_nothing_open_go_to_the_next_draft_only() {
        let chosen = DraftOptions {
            profile: None,
            model: Some("opus".into()),
            permissions: AgentPermissions::ReadOnly,
        };
        let mut next = Some(chosen.clone());
        assert_eq!(DraftOptions::for_new_draft(&mut next), chosen);
        assert_eq!(next, None);
        assert_eq!(
            DraftOptions::for_new_draft(&mut next),
            DraftOptions::default()
        );
    }

    #[test]
    fn a_shell_or_a_viewer_shows_no_prompt_and_a_session_a_draft_or_nothing_open_does() {
        let draft = Tab::Draft {
            environment: here(),
            worktree: PathBuf::from("/w"),
            id: Default::default(),
        };
        assert!(!shows_prompt(Some(&Tab::Terminal(here(), 1))));
        assert!(!shows_prompt(Some(&Tab::Viewer(here(), "/a.png".into()))));
        assert!(!shows_prompt(Some(&Tab::Drawn {
            environment: here(),
            session: "a".into(),
            id: 1,
            width: 2,
            height: 2,
        })));
        assert!(shows_prompt(Some(&Tab::Session(here(), "a".into()))));
        assert!(shows_prompt(Some(&draft)));
        assert!(shows_prompt(None));
    }

    #[test]
    fn a_session_s_or_a_shell_s_tab_is_kept_by_name_and_a_draft_s_or_a_drawn_image_s_is_not() {
        for tab in [
            Tab::Session(here(), "ab12".into()),
            Tab::Terminal(here(), 0xff),
        ] {
            let name = kept_name(&tab).unwrap();
            assert_eq!(from_kept(&name, &here()), Some(tab), "{name}");
        }
        let draft = Tab::Draft {
            environment: here(),
            worktree: "/src".into(),
            id: Default::default(),
        };
        assert_eq!(kept_name(&draft), None);
        let drawn = Tab::Drawn {
            environment: here(),
            session: "a".into(),
            id: 1,
            width: 2,
            height: 2,
        };
        assert_eq!(kept_name(&drawn), None);
        assert_eq!(from_kept("shell:not hex", &here()), None);
        assert_eq!(from_kept("something else", &here()), None);
    }

    #[test]
    fn a_tab_is_kept_with_its_environment_and_reads_back_in_it_in_any_window() {
        let here = EnvironmentId::new("here");
        let away = EnvironmentId::new("away");
        for tab in [
            Tab::Session(away.clone(), "ab12".into()),
            Tab::Terminal(away.clone(), 0xff),
        ] {
            let name = kept_name(&tab).unwrap();
            assert_eq!(from_kept(&name, &here), Some(tab), "{name}");
        }
    }

    #[test]
    fn a_tab_kept_before_environments_reads_back_in_the_window_s_environment() {
        let here = EnvironmentId::new("here");
        assert_eq!(
            from_kept("session:ab12", &here),
            Some(Tab::Session(here.clone(), "ab12".into()))
        );
        assert_eq!(
            from_kept("terminal:ff", &here),
            Some(Tab::Terminal(here, 0xff))
        );
    }

    #[test]
    fn a_tab_of_a_window_without_an_environment_is_kept_as_before() {
        let unbound = EnvironmentId::unbound();
        assert_eq!(
            kept_name(&Tab::Session(unbound.clone(), "ab12".into())).as_deref(),
            Some("session:ab12")
        );
        assert_eq!(
            kept_name(&Tab::Terminal(unbound, 0xff)).as_deref(),
            Some("terminal:ff")
        );
    }

    #[test]
    fn the_content_kept_reads_back_as_it_was_written() {
        let mut windows = Content::default();
        windows.open(Tab::Session(here(), "a".into()));
        windows.split(Axis::Row, Tab::Terminal(here(), 7));
        windows.open_tab(Tab::Session(here(), "b".into()));
        let kept = windows.kept(kept_name);
        assert_eq!(read_kept(&kept_text(&kept)), kept);
    }

    #[test]
    fn an_old_file_holding_one_kept_tab_reads_as_that_tab_alone_and_anything_else_as_nothing() {
        let one = Kept {
            tabs: vec![KeptTab {
                root: KeptNode::Window("session:a".to_string()),
                focus: 0,
            }],
            current: 0,
        };
        assert_eq!(read_kept("session:a\n"), one);
        assert_eq!(read_kept(""), Kept::default());
        assert_eq!(read_kept("{not json"), Kept::default());
    }
}
