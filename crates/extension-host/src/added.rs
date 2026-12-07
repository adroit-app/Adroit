//! What an extension's updates may add, held against what its manifest
//! declares, and what of it a window of a kind is shown.

use adroit_extension::{Declared, Manifest, SubjectKind};
use adroit_protocol::extension::{ClientKind, Contribution, Subject};

/// What an extension adds about a subject, as a window is shown it.
#[derive(Clone, Debug, PartialEq)]
pub struct Added {
    pub extension: String,
    pub subject: Subject,
    pub contributions: Vec<Contribution>,
}

pub fn kind_of(subject: &Subject) -> SubjectKind {
    match subject {
        Subject::Machine => SubjectKind::Machine,
        Subject::Workspace { .. } => SubjectKind::Workspace,
        Subject::Worktree { .. } => SubjectKind::Worktree,
        Subject::Session { .. } => SubjectKind::Session,
        Subject::Account { .. } => SubjectKind::Account,
    }
}

/// Whether `manifest` declares anything about subjects of `subject`'s kind,
/// so the extension is to be told when one is watched.
pub fn cares_about(manifest: &Manifest, subject: &Subject) -> bool {
    let kind = kind_of(subject);
    let contributes = &manifest.contributes;
    [
        &contributes.status,
        &contributes.details,
        &contributes.commands,
    ]
    .into_iter()
    .flatten()
    .any(|declared| declared.subjects.contains(&kind))
}

/// The declaration `contribution` answers to about `subject`, if its
/// manifest has one.
pub fn declared<'a>(
    manifest: &'a Manifest,
    subject: &Subject,
    contribution: &Contribution,
) -> Option<&'a Declared> {
    let (declared, id) = match contribution {
        Contribution::Status { id, .. } => (&manifest.contributes.status, id),
        Contribution::Details { id, .. } => (&manifest.contributes.details, id),
        Contribution::Command { id, .. } => (&manifest.contributes.commands, id),
    };
    let kind = kind_of(subject);
    declared
        .iter()
        .find(|one| &one.id == id && one.subjects.contains(&kind))
}

/// The most bytes, as JSON, of what one extension adds about one subject,
/// so that it always fits in a message to a window.
pub const MAX_ADDED: usize = 1 << 20;

/// What of `contributions` the extension may add about `subject`: those its
/// manifest declares for that kind of subject, each once, with a meter's
/// level from 0 to 1, as many as fit in [`MAX_ADDED`] in the order told; each
/// meter and command with the title its manifest declares.
pub fn accepted(
    manifest: &Manifest,
    subject: &Subject,
    contributions: Vec<Contribution>,
) -> Vec<Contribution> {
    let mut seen = std::collections::HashSet::new();
    let mut bytes = 0;
    contributions
        .into_iter()
        .filter_map(|mut contribution| {
            let declared = declared(manifest, subject, &contribution)?;
            if let Contribution::Status { title, .. } | Contribution::Command { title, .. } =
                &mut contribution
            {
                *title = Some(declared.title.clone());
            }
            if let Contribution::Status {
                level: Some(level), ..
            } = &contribution
                && !(0.0..=1.0).contains(level)
            {
                return None;
            }
            let size = serde_json::to_vec(&contribution).map_or(usize::MAX, |json| json.len());
            if size > MAX_ADDED - bytes
                || !seen.insert((std::mem::discriminant(&contribution), declared.id.clone()))
            {
                return None;
            }
            bytes += size;
            Some(contribution)
        })
        .collect()
}

/// What of `contributions` is for a window of the kind `client`, or for
/// every kind with none.
pub fn for_client(
    manifest: &Manifest,
    subject: &Subject,
    contributions: &[Contribution],
    client: Option<&ClientKind>,
) -> Vec<Contribution> {
    contributions
        .iter()
        .filter(|contribution| {
            declared(manifest, subject, contribution)
                .is_some_and(|declared| manifest.is_for(declared, client))
        })
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use adroit_protocol::extension::View;

    use super::*;

    const SOURCE: &str = r#"
id = "me.load"
version = "1.0.0"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = ["me-load"]

[[contributes.status]]
id = "load"
title = "Load"
subjects = ["machine"]

[[contributes.status]]
id = "memory"
title = "Memory"
subjects = ["machine"]
clients = ["desktop"]

[[contributes.details]]
id = "top"
title = "Top"
subjects = ["worktree"]

[[contributes.commands]]
id = "refresh"
title = "Read again"
subjects = ["machine"]
"#;

    fn manifest() -> Manifest {
        Manifest::parse(SOURCE, false).unwrap()
    }

    /// A meter as the host keeps it, with the title its manifest declares.
    fn status(id: &str, level: Option<f64>) -> Contribution {
        Contribution::Status {
            id: id.into(),
            title: Some(
                match id {
                    "load" => "Load",
                    "memory" => "Memory",
                    other => other,
                }
                .into(),
            ),
            text: "1".into(),
            level,
            tone: None,
            note: None,
            icon: None,
        }
    }

    fn details(id: &str) -> Contribution {
        Contribution::Details {
            id: id.into(),
            title: "T".into(),
            view: View::Text { text: "t".into() },
        }
    }

    #[test]
    fn only_what_the_manifest_declares_for_that_kind_of_subject_is_kept() {
        let worktree = Subject::Worktree { path: "/w".into() };

        assert_eq!(
            accepted(
                &manifest(),
                &Subject::Machine,
                vec![status("load", None), status("cpu", None), details("top")]
            ),
            vec![status("load", None)]
        );
        assert_eq!(
            accepted(
                &manifest(),
                &worktree,
                vec![status("load", None), details("top")]
            ),
            vec![details("top")]
        );
    }

    #[test]
    fn a_meter_is_kept_with_the_title_its_manifest_declares() {
        let told = Contribution::Status {
            id: "load".into(),
            title: Some("Mine".into()),
            text: "1".into(),
            level: None,
            tone: None,
            note: None,
            icon: None,
        };

        assert_eq!(
            accepted(&manifest(), &Subject::Machine, vec![told]),
            vec![status("load", None)]
        );
    }

    #[test]
    fn a_command_is_kept_with_the_title_its_manifest_declares() {
        let command = |id: &str, title: Option<&str>| Contribution::Command {
            id: id.into(),
            title: title.map(Into::into),
            icon: None,
        };

        assert_eq!(
            accepted(
                &manifest(),
                &Subject::Machine,
                vec![command("refresh", Some("Mine")), command("delete", None)]
            ),
            vec![command("refresh", Some("Read again"))]
        );
    }

    #[test]
    fn a_meter_whose_level_is_not_from_0_to_1_is_dropped() {
        let told = vec![status("load", Some(1.5)), status("memory", Some(f64::NAN))];

        assert_eq!(accepted(&manifest(), &Subject::Machine, told), vec![]);
        assert_eq!(
            accepted(
                &manifest(),
                &Subject::Machine,
                vec![status("load", Some(1.0))]
            ),
            vec![status("load", Some(1.0))]
        );
    }

    #[test]
    fn a_contribution_told_twice_in_one_update_is_kept_once() {
        let told = vec![status("load", Some(0.1)), status("load", Some(0.2))];

        assert_eq!(
            accepted(&manifest(), &Subject::Machine, told),
            vec![status("load", Some(0.1))]
        );
    }

    #[test]
    fn what_does_not_fit_in_the_bound_is_dropped_in_the_order_told() {
        let big = |id: &str| Contribution::Details {
            id: id.into(),
            title: "T".into(),
            view: View::Text {
                text: "x".repeat(MAX_ADDED / 2),
            },
        };
        let worktree = Subject::Worktree { path: "/w".into() };

        assert_eq!(
            accepted(&manifest(), &worktree, vec![big("top")]),
            vec![big("top")]
        );
        let manifest = Manifest::parse(
            &format!("{}\n[[contributes.details]]\nid = \"more\"\ntitle = \"More\"\nsubjects = [\"worktree\"]\n", SOURCE),
            false,
        )
        .unwrap();
        assert_eq!(
            accepted(&manifest, &worktree, vec![big("top"), big("more")]),
            vec![big("top")]
        );
    }

    #[test]
    fn a_window_is_shown_only_what_is_for_its_kind() {
        let added = [status("load", None), status("memory", None)];

        assert_eq!(
            for_client(
                &manifest(),
                &Subject::Machine,
                &added,
                Some(&ClientKind::new("web"))
            ),
            vec![status("load", None)]
        );
        assert_eq!(
            for_client(
                &manifest(),
                &Subject::Machine,
                &added,
                Some(&ClientKind::new("desktop"))
            ),
            added.to_vec()
        );
    }

    #[test]
    fn an_extension_is_told_only_of_the_subjects_it_adds_to() {
        assert!(cares_about(&manifest(), &Subject::Machine));
        assert!(cares_about(
            &manifest(),
            &Subject::Worktree { path: "/w".into() }
        ));
        assert!(!cares_about(
            &manifest(),
            &Subject::Session { id: "s".into() }
        ));
    }

    #[test]
    fn an_extension_offering_only_commands_about_a_subject_is_told_of_it() {
        let only_commands = Manifest::parse(
            &SOURCE.replace(
                "[[contributes.commands]]\nid = \"refresh\"\ntitle = \"Read again\"\nsubjects = [\"machine\"]",
                "[[contributes.commands]]\nid = \"refresh\"\ntitle = \"Read again\"\nsubjects = [\"session\"]",
            ),
            false,
        )
        .unwrap();

        assert!(cares_about(
            &only_commands,
            &Subject::Session { id: "s".into() }
        ));
    }
}
