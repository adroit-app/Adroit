//! adroit.usage-limits: how much of the usage limits of the accounts the
//! machine's agents use is used, as acp-adapter reads them, about each
//! agent's account and about the machine.

use std::collections::{BTreeSet, HashSet};
use std::io;
use std::path::Path;
use std::time::Duration;

use acp_adapter::usage::{self, Account, AccountUsage, Severity, UsageError, UsageLimit};
use adroit_chat::agent::{Agent, Kind, expanded};
use adroit_extension::{Commanded, Event, Link, RpcError};
use adroit_protocol::extension::{
    Contribution, Gauge, Mark, Section, Subject, Tone, TreeItem, View,
};
use serde_json::{Map, Value};
use tokio::sync::mpsc;
use tokio::time::MissedTickBehavior;

/// Its manifest. The host replaces the program it names with the one it
/// runs from.
pub const MANIFEST: &str = r#"
id = "adroit.usage-limits"
version = "0.1.0"
name = "Usage limits"
about = "How much of the limits of the agents' accounts is used."
runs = "machine"
permissions = ["agents"]

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "usage-limits"]

[[contributes.details]]
id = "limits"
title = "Usage limits"
subjects = ["machine", "account"]

[[contributes.commands]]
id = "refresh"
title = "Read the limits again"
subjects = ["machine"]

[[contributes.settings]]
key = "claude"
title = "Show Claude Code's limits"
type = "boolean"
default = true

[[contributes.settings]]
key = "codex"
title = "Show Codex's limits"
type = "boolean"
default = true

[[contributes.settings]]
key = "every"
title = "Minutes between readings"
type = "number"
default = 5
"#;

/// The page where an account of each kind whose limits acp-adapter reads
/// shows its usage.
const USAGE_PAGES: &[(&str, &str)] = &[
    ("claude", "https://claude.ai/settings/usage"),
    ("codex", "https://chatgpt.com/settings/usage"),
];

/// The fewest and the most minutes between readings: each one runs the
/// agents, which ask their services.
const SHORTEST: f64 = 1.0;
const LONGEST: f64 = 1440.0;

/// A profile, as the machine names it.
#[derive(Clone, Debug, PartialEq)]
struct Profile {
    id: String,
    label: String,
}

/// The accounts to read, each with the profiles that use it, and the id of
/// every profile the machine has, read or not.
#[derive(Clone, Debug, Default, PartialEq)]
struct Plan {
    accounts: Vec<(Account, Vec<Profile>)>,
    known: BTreeSet<String>,
}

/// What one reading found.
#[derive(Debug, Default)]
struct Reading {
    /// Each account read, the profiles that use it, and what it said.
    accounts: Vec<(Account, Vec<Profile>, Result<AccountUsage, UsageError>)>,
    known: BTreeSet<String>,
    /// Why the machine's agents could not be read, if they could not.
    failed: Option<String>,
}

/// Serves its host on standard input and output until the host is done.
pub async fn run() -> io::Result<()> {
    let (mut link, settings) = Link::stdio().await?;
    let every = settings
        .get("every")
        .and_then(Value::as_f64)
        .filter(|every| every.is_finite())
        .map_or(5.0, |every| every.clamp(SHORTEST, LONGEST));
    let mut readings = tokio::time::interval(Duration::from_secs_f64(every * 60.0));
    readings.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let (told, mut heard) = mpsc::channel::<Reading>(1);
    let mut watched = HashSet::<Subject>::new();
    let mut latest: Option<Reading> = None;
    let mut reading = false;
    // The requests to read again: those waiting for a reading to start, and
    // those the one under way answers.
    let (mut asked, mut answering) = (Vec::<Value>::new(), Vec::<Value>::new());
    loop {
        tokio::select! {
            event = link.next() => match event {
                Event::Watch(subject @ (Subject::Machine | Subject::Account { .. })) => {
                    // A window that comes to look is told what was last read
                    // rather than made to wait for the agents to answer again,
                    // unless it looks at a profile that reading did not know.
                    match &latest {
                        Some(read) if knows(read, &subject) => {
                            link.update(subject.clone(), contributions(read, &subject)).await?;
                        }
                        _ => readings.reset_immediately(),
                    }
                    watched.insert(subject);
                }
                Event::Unwatch(subject) => {
                    watched.remove(&subject);
                    if watched.is_empty() {
                        for request in asked.drain(..) {
                            link.answer(&request, Ok(Commanded::default())).await?;
                        }
                    }
                }
                Event::Command { request, id, subject, .. } => {
                    if id != "refresh" || subject != Subject::Machine {
                        let refused = RpcError {
                            code: RpcError::METHOD_NOT_FOUND,
                            message: format!("no command {id} about that"),
                        };
                        link.answer(&request, Err(refused)).await?;
                    } else if watched.is_empty() {
                        link.answer(&request, Ok(Commanded::default())).await?;
                    } else {
                        asked.push(request);
                        readings.reset_immediately();
                    }
                }
                Event::Shutdown { request } => link.let_go(&request).await?,
                Event::Provide { request, provider, .. } => {
                    let refused = RpcError {
                        code: RpcError::METHOD_NOT_FOUND,
                        message: format!("it provides no {provider}"),
                    };
                    link.provided(&request, Err(refused)).await?;
                }
                Event::End => return Ok(()),
                Event::Watch(_) => {}
            },
            _ = readings.tick(), if !watched.is_empty() && !reading => {
                reading = true;
                answering.append(&mut asked);
                let (host, settings, told) = (link.replier(), settings.clone(), told.clone());
                tokio::spawn(async move {
                    // Asked afresh each time, so a profile added, changed or
                    // removed is read as it is now.
                    let reading = match host.agents().await {
                        Ok(agents) => {
                            let plan = plan(&agents, &settings, std::env::home_dir().as_deref());
                            let mut accounts = Vec::new();
                            for (account, profiles) in plan.accounts {
                                let read = usage::read(&account).await;
                                accounts.push((account, profiles, read));
                            }
                            Reading { accounts, known: plan.known, failed: None }
                        }
                        Err(error) => Reading {
                            failed: Some(error.message),
                            ..Reading::default()
                        },
                    };
                    let _ = told.send(reading).await;
                });
            }
            Some(read) = heard.recv() => {
                reading = false;
                for subject in &watched {
                    link.update(subject.clone(), contributions(&read, subject)).await?;
                }
                latest = Some(read);
                for request in answering.drain(..) {
                    link.answer(&request, Ok(Commanded::default())).await?;
                }
            }
        }
    }
}

/// Whether `reading` knows what `subject` names.
fn knows(reading: &Reading, subject: &Subject) -> bool {
    match subject {
        Subject::Account { agent } => reading.known.contains(agent),
        _ => true,
    }
}

/// The accounts the machine's `agents` use, as their own program, folder
/// and environment name them, of the kinds whose limits can be read and
/// that `settings` leave on. Profiles that name the same account share it.
fn plan(agents: &[Value], settings: &Map<String, Value>, home: Option<&Path>) -> Plan {
    let mut plan = Plan::default();
    for agent in agents {
        let Ok(agent) = serde_json::from_value::<Agent>(agent.clone()) else {
            continue;
        };
        plan.known.insert(agent.id.clone());
        let kind = agent.kind.name();
        if !usage::supported(kind) || settings.get(kind).and_then(Value::as_bool) == Some(false) {
            continue;
        }
        let account = account_of(&agent, home);
        let profile = Profile {
            id: agent.id.clone(),
            label: agent.label(),
        };
        match plan.accounts.iter_mut().find(|(of, _)| *of == account) {
            Some((_, profiles)) => profiles.push(profile),
            None => plan.accounts.push((account, vec![profile])),
        }
    }
    plan
}

/// The account `agent` signs in with: the folder its kind keeps the sign-in
/// in, and the program and environment it runs with.
fn account_of(agent: &Agent, home: Option<&Path>) -> Account {
    let folder = match &agent.kind {
        Kind::Claude { config_dir } => config_dir.as_ref(),
        Kind::Codex { home: folder } => folder.as_ref(),
        _ => None,
    };
    Account {
        agent: agent.kind.name().into(),
        home: folder.map(|folder| expanded(folder.to_string_lossy(), home)),
        program: agent.program_in(home),
        env: acp_adapter::command::env(&agent.env),
    }
}

/// What `reading` shows about `subject`: an account's limits as gauges, or
/// every account's on the machine, each in a section, with the command to
/// read them again.
fn contributions(reading: &Reading, subject: &Subject) -> Vec<Contribution> {
    let limits = |view| Contribution::Details {
        id: "limits".into(),
        title: "Usage limits".into(),
        view,
    };
    match subject {
        Subject::Machine => {
            let view = match &reading.failed {
                Some(why) => not_read("Could not read the machine's agents", why),
                None => View::Sections {
                    sections: reading
                        .accounts
                        .iter()
                        .map(|(account, profiles, read)| Section {
                            title: profiles
                                .iter()
                                .map(|profile| profile.label.as_str())
                                .collect::<Vec<_>>()
                                .join(", "),
                            text: read.as_ref().ok().and_then(|usage| usage.account.clone()),
                            view: shown(&account.agent, read),
                            folded: false,
                        })
                        .collect(),
                },
            };
            vec![
                limits(view),
                Contribution::Command {
                    id: "refresh".into(),
                    title: None,
                    icon: Some("refresh".into()),
                },
            ]
        }
        Subject::Account { agent } => reading
            .accounts
            .iter()
            .filter(|(_, profiles, _)| profiles.iter().any(|profile| &profile.id == agent))
            .map(|(account, _, read)| limits(shown(&account.agent, read)))
            .collect(),
        _ => Vec::new(),
    }
}

/// What an account of the kind `kind` shows of what was `read` of it.
fn shown(kind: &str, read: &Result<AccountUsage, UsageError>) -> View {
    match read {
        Ok(usage) if usage.limits.is_empty() => View::Text {
            text: "No limits".into(),
        },
        Ok(usage) => View::Gauges {
            gauges: usage.limits.iter().map(gauge).collect(),
            link: usage_page(kind).map(String::from),
        },
        Err(error) => not_read("Could not read its limits", &error.to_string()),
    }
}

/// `what` could not be read, said in words; the reason `why` is kept for
/// who looks closer.
fn not_read(what: &str, why: &str) -> View {
    View::Tree {
        items: vec![TreeItem {
            label: what.into(),
            text: None,
            command: None,
            items: Vec::new(),
            icon: None,
            badges: Vec::new(),
            mark: Some(Mark {
                icon: "warning".into(),
                tone: Some(Tone::Warn),
                title: Some(why.into()),
            }),
            muted: true,
            link: None,
        }],
    }
}

fn gauge(limit: &UsageLimit) -> Gauge {
    let (id, label) = limit_name(&limit.label);
    Gauge {
        id,
        label,
        percent: limit.percent.max(0.0).round() as u32,
        tone: Some(tone(limit.severity)),
        note: limit
            .amount
            .as_ref()
            .map(|amount| format!("{} / {} {}", amount.used, amount.limit, amount.unit)),
        resets_at: limit.resets_at,
    }
}

/// What a limit acp-adapter calls `label` is called, and the id of one a
/// window may pick out: the session's, the week's, or one model's week.
fn limit_name(label: &str) -> (Option<String>, String) {
    match label {
        "5h" => (Some("session".into()), "Session".into()),
        "Weekly" => (Some("week".into()), "Week".into()),
        _ => match label
            .strip_prefix("Weekly (")
            .and_then(|scoped| scoped.strip_suffix(')'))
        {
            Some(model) => (
                Some(format!("week-{}", model.to_lowercase().replace(' ', "-"))),
                format!("Week · {model}"),
            ),
            None => (None, label.replace('_', " ")),
        },
    }
}

fn usage_page(kind: &str) -> Option<&'static str> {
    USAGE_PAGES
        .iter()
        .find_map(|(of, page)| (*of == kind).then_some(*page))
}

fn tone(severity: Severity) -> Tone {
    match severity {
        Severity::Normal => Tone::Ok,
        Severity::Warning => Tone::Warn,
        Severity::Critical => Tone::Fail,
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use acp_adapter::usage::{Amount, Window};
    use adroit_extension::Manifest;
    use adroit_protocol::extension::{Gauge, Section};
    use serde_json::json;

    use super::*;

    const HOUR: u64 = 3_600_000;

    fn limit(label: &str, percent: f64, severity: Severity) -> UsageLimit {
        UsageLimit {
            label: label.into(),
            window: Window::Rolling { minutes: 300 },
            percent,
            amount: None,
            resets_at: Some(HOUR),
            severity,
        }
    }

    fn profile(id: &str, label: &str) -> Profile {
        Profile {
            id: id.into(),
            label: label.into(),
        }
    }

    fn by_itself(kind: &str) -> Account {
        Account {
            agent: kind.into(),
            program: Some(kind.into()),
            ..Account::default()
        }
    }

    fn settings(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    fn planned(agents: Value, settings: Map<String, Value>) -> Plan {
        plan(
            agents.as_array().unwrap(),
            &settings,
            Some(Path::new("/home/me")),
        )
    }

    fn reading() -> Reading {
        Reading {
            accounts: vec![
                (
                    by_itself("claude"),
                    vec![profile("claude", "Claude Code"), profile("opus", "Opus")],
                    Ok(AccountUsage {
                        agent: "claude".into(),
                        account: Some("/home/me/.claude".into()),
                        limits: vec![
                            limit("5h", 42.4, Severity::Normal),
                            limit("Weekly", 85.0, Severity::Warning),
                            limit("Weekly (Opus)", 20.0, Severity::Normal),
                        ],
                    }),
                ),
                (
                    by_itself("codex"),
                    vec![profile("codex", "Codex")],
                    Err(UsageError::Failed("codex is not signed in".into())),
                ),
            ],
            known: ["claude", "opus", "codex", "gemini"]
                .map(String::from)
                .into(),
            failed: None,
        }
    }

    fn limits_view(contributions: &[Contribution]) -> &View {
        contributions
            .iter()
            .find_map(|contribution| match contribution {
                Contribution::Details { id, view, .. } if id == "limits" => Some(view),
                _ => None,
            })
            .expect("the limits are there")
    }

    fn account(agent: &str) -> Subject {
        Subject::Account {
            agent: agent.into(),
        }
    }

    #[test]
    fn its_manifest_is_one_a_host_runs_as_adroit_s_own_and_asks_for_the_machine_s_agents() {
        let manifest = Manifest::parse(MANIFEST, true).unwrap();

        assert!(
            manifest
                .permissions
                .contains(adroit_extension::agents::PERMISSION)
        );
    }

    #[test]
    fn the_kinds_a_machine_runs_by_themselves_are_read_from_their_own_accounts() {
        let plan = planned(
            json!([{"id": "claude", "kind": "claude"}, {"id": "codex", "kind": "codex"}]),
            Map::new(),
        );

        assert_eq!(
            plan.accounts,
            [
                (by_itself("claude"), vec![profile("claude", "Claude Code")]),
                (by_itself("codex"), vec![profile("codex", "Codex")]),
            ]
        );
    }

    #[test]
    fn a_profile_is_read_from_the_folder_program_and_environment_it_runs_with() {
        let plan = planned(
            json!([
                {"id": "claude-work", "name": "Work", "kind": "claude",
                 "configDir": "/accounts/work"},
                {"id": "claude", "kind": "claude", "configDir": "~/.claude-home",
                 "program": "~/bin/claude", "env": {"HTTPS_PROXY": "http://proxy"}},
                {"id": "codex-team", "kind": "codex", "home": "/accounts/team"},
            ]),
            Map::new(),
        );

        assert_eq!(
            plan.accounts,
            [
                (
                    Account {
                        home: Some("/accounts/work".into()),
                        ..by_itself("claude")
                    },
                    vec![profile("claude-work", "Work")]
                ),
                (
                    Account {
                        agent: "claude".into(),
                        home: Some("/home/me/.claude-home".into()),
                        program: Some(PathBuf::from("/home/me/bin/claude")),
                        env: acp_adapter::command::env([("HTTPS_PROXY", "http://proxy")]),
                    },
                    vec![profile("claude", "Claude Code")]
                ),
                (
                    Account {
                        home: Some("/accounts/team".into()),
                        ..by_itself("codex")
                    },
                    vec![profile("codex-team", "Codex")]
                ),
            ]
        );
    }

    #[test]
    fn profiles_that_name_the_same_account_have_it_read_once() {
        let plan = planned(
            json!([
                {"id": "claude", "kind": "claude"},
                {"id": "opus", "name": "Opus", "kind": "claude", "defaults": {"model": "opus"}},
            ]),
            Map::new(),
        );

        assert_eq!(
            plan.accounts,
            [(
                by_itself("claude"),
                vec![profile("claude", "Claude Code"), profile("opus", "Opus")]
            )]
        );
    }

    #[test]
    fn a_profile_of_a_kind_it_cannot_read_or_that_is_turned_off_is_known_but_not_read() {
        let plan = planned(
            json!([
                {"id": "gemini", "kind": "gemini"},
                {"id": "codex", "kind": "codex"},
                {"id": "claude", "kind": "claude"},
                {"kind": "not one adroit-chat describes"},
            ]),
            settings(json!({"codex": false})),
        );

        assert_eq!(
            plan.accounts,
            [(by_itself("claude"), vec![profile("claude", "Claude Code")])]
        );
        assert_eq!(
            plan.known,
            ["claude", "codex", "gemini"].map(String::from).into()
        );
    }

    #[test]
    fn an_account_shows_a_gauge_for_each_limit_and_its_usage_page() {
        let shown = contributions(&reading(), &account("claude"));

        assert_eq!(
            limits_view(&shown),
            &View::Gauges {
                gauges: vec![
                    Gauge {
                        id: Some("session".into()),
                        label: "Session".into(),
                        percent: 42,
                        tone: Some(Tone::Ok),
                        note: None,
                        resets_at: Some(HOUR),
                    },
                    Gauge {
                        id: Some("week".into()),
                        label: "Week".into(),
                        percent: 85,
                        tone: Some(Tone::Warn),
                        note: None,
                        resets_at: Some(HOUR),
                    },
                    Gauge {
                        id: Some("week-opus".into()),
                        label: "Week · Opus".into(),
                        percent: 20,
                        tone: Some(Tone::Ok),
                        note: None,
                        resets_at: Some(HOUR),
                    },
                ],
                link: Some("https://claude.ai/settings/usage".into()),
            }
        );
    }

    #[test]
    fn every_profile_that_uses_an_account_shows_its_limits() {
        assert_eq!(
            contributions(&reading(), &account("opus")),
            contributions(&reading(), &account("claude"))
        );
    }

    #[test]
    fn a_limit_the_agent_names_otherwise_keeps_its_name_with_spaces_for_underscores() {
        assert_eq!(
            limit_name("monthly_credits"),
            (None, "monthly credits".into())
        );
    }

    #[test]
    fn a_limit_counted_in_a_unit_says_how_much_of_it_is_used() {
        let mut counted = limit("requests", 120.0, Severity::Critical);
        counted.amount = Some(Amount {
            used: 60.0,
            limit: 50.0,
            unit: "requests".into(),
        });

        let shown = gauge(&counted);

        assert_eq!(shown.percent, 120);
        assert_eq!(shown.tone, Some(Tone::Fail));
        assert_eq!(shown.note.as_deref(), Some("60 / 50 requests"));
    }

    #[test]
    fn an_account_not_read_says_why() {
        let shown = contributions(&reading(), &account("codex"));

        assert_eq!(
            limits_view(&shown),
            &View::Tree {
                items: vec![TreeItem {
                    label: "Could not read its limits".into(),
                    text: None,
                    command: None,
                    items: Vec::new(),
                    icon: None,
                    badges: Vec::new(),
                    mark: Some(Mark {
                        icon: "warning".into(),
                        tone: Some(Tone::Warn),
                        title: Some("codex is not signed in".into()),
                    }),
                    muted: true,
                    link: None,
                }]
            }
        );
    }

    #[test]
    fn a_profile_it_does_not_read_or_does_not_know_has_nothing_added_about_its_account() {
        let read = reading();

        assert!(contributions(&read, &account("gemini")).is_empty());
        assert!(contributions(&read, &account("someone")).is_empty());
        assert!(knows(&read, &account("gemini")));
        assert!(!knows(&read, &account("someone")));
    }

    #[test]
    fn the_machine_shows_each_account_s_limits_under_its_profiles_and_offers_to_read_again() {
        let shown = contributions(&reading(), &Subject::Machine);

        let View::Sections { sections } = limits_view(&shown) else {
            panic!("{shown:?}");
        };
        let titled: Vec<_> = sections
            .iter()
            .map(|Section { title, text, .. }| (title.as_str(), text.as_deref()))
            .collect();
        assert_eq!(
            titled,
            [
                ("Claude Code, Opus", Some("/home/me/.claude")),
                ("Codex", None)
            ]
        );
        assert!(matches!(sections[0].view, View::Gauges { .. }));
        assert!(shown.contains(&Contribution::Command {
            id: "refresh".into(),
            title: None,
            icon: Some("refresh".into()),
        }));
    }

    #[test]
    fn a_machine_whose_agents_cannot_be_read_says_why_and_still_offers_to_read_again() {
        let failed = Reading {
            failed: Some("adroit.usage-limits is not permitted agents".into()),
            ..Reading::default()
        };

        let shown = contributions(&failed, &Subject::Machine);

        let View::Tree { items } = limits_view(&shown) else {
            panic!("{shown:?}");
        };
        assert_eq!(items[0].label, "Could not read the machine's agents");
        assert_eq!(
            items[0]
                .mark
                .as_ref()
                .and_then(|mark| mark.title.as_deref()),
            Some("adroit.usage-limits is not permitted agents")
        );
        assert!(
            shown
                .iter()
                .any(|one| matches!(one, Contribution::Command { .. }))
        );
    }

    #[test]
    fn an_account_with_no_limits_says_so() {
        let unlimited = Reading {
            accounts: vec![(
                by_itself("claude"),
                vec![profile("claude", "Claude Code")],
                Ok(AccountUsage {
                    agent: "claude".into(),
                    account: None,
                    limits: vec![],
                }),
            )],
            ..Reading::default()
        };

        let shown = contributions(&unlimited, &account("claude"));

        assert_eq!(
            limits_view(&shown),
            &View::Text {
                text: "No limits".into()
            }
        );
    }
}
