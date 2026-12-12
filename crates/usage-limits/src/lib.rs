//! adroit.usage-limits: how much of the usage limits of the agents' accounts
//! on the machine is used, as acp-adapter reads them, about each agent's
//! account and about the machine.

use std::collections::HashSet;
use std::io;
use std::time::Duration;

use acp_adapter::usage::{self, Account, AccountUsage, Severity, UsageError, UsageLimit};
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
runs = "machine"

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

/// The agents whose limits acp-adapter reads, each with the name it is
/// shown by and the page where its account shows its usage.
const AGENTS: &[(&str, &str, &str)] = &[
    ("claude", "Claude Code", "https://claude.ai/settings/usage"),
    ("codex", "Codex", "https://chatgpt.com/settings/usage"),
];

/// The fewest and the most minutes between readings: each one runs the
/// agents, which ask their services.
const SHORTEST: f64 = 1.0;
const LONGEST: f64 = 1440.0;

/// What one reading found: each agent read, and what it said.
type Reading = Vec<(String, Result<AccountUsage, UsageError>)>;

/// Serves its host on standard input and output until the host is done.
pub async fn run() -> io::Result<()> {
    let (mut link, settings) = Link::stdio().await?;
    let agents = agents(&settings);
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
    loop {
        tokio::select! {
            event = link.next() => match event {
                Event::Watch(subject @ (Subject::Machine | Subject::Account { .. })) => {
                    // A window that comes to look is told what was last read
                    // rather than made to wait for the agents to answer again.
                    match &latest {
                        Some(read) => link.update(subject.clone(), contributions(read, &subject)).await?,
                        None => readings.reset_immediately(),
                    }
                    watched.insert(subject);
                }
                Event::Unwatch(subject) => {
                    watched.remove(&subject);
                }
                Event::Command { request, id, subject, .. } => {
                    let outcome = if id == "refresh" && subject == Subject::Machine {
                        readings.reset_immediately();
                        Ok(Commanded {
                            message: Some("Reading the limits again".into()),
                            ..Commanded::default()
                        })
                    } else {
                        Err(RpcError {
                            code: RpcError::METHOD_NOT_FOUND,
                            message: format!("no command {id} about that"),
                        })
                    };
                    link.answer(&request, outcome).await?;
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
            _ = readings.tick(), if !watched.is_empty() && !reading && !agents.is_empty() => {
                reading = true;
                let (agents, told) = (agents.clone(), told.clone());
                tokio::spawn(async move {
                    let mut reading = Reading::new();
                    for agent in agents {
                        let read = usage::read(&Account::new(agent.as_str())).await;
                        reading.push((agent, read));
                    }
                    let _ = told.send(reading).await;
                });
            }
            Some(read) = heard.recv() => {
                reading = false;
                for subject in &watched {
                    link.update(subject.clone(), contributions(&read, subject)).await?;
                }
                latest = Some(read);
            }
        }
    }
}

/// The agents `settings` leave on, of those whose limits can be read.
fn agents(settings: &Map<String, Value>) -> Vec<String> {
    AGENTS
        .iter()
        .map(|(agent, ..)| *agent)
        .filter(|agent| usage::supported(agent))
        .filter(|agent| settings.get(*agent).and_then(Value::as_bool) != Some(false))
        .map(String::from)
        .collect()
}

/// What `reading` shows about `subject`: an account's limits as gauges, or
/// every agent's on the machine, each in a section, with the command to read
/// them again.
fn contributions(
    reading: &[(String, Result<AccountUsage, UsageError>)],
    subject: &Subject,
) -> Vec<Contribution> {
    let limits = |view| Contribution::Details {
        id: "limits".into(),
        title: "Usage limits".into(),
        view,
    };
    match subject {
        Subject::Machine => vec![
            limits(View::Sections {
                sections: reading
                    .iter()
                    .map(|(agent, read)| Section {
                        title: named(agent).into(),
                        text: read.as_ref().ok().and_then(|usage| usage.account.clone()),
                        view: account(agent, read),
                        folded: false,
                    })
                    .collect(),
            }),
            Contribution::Command {
                id: "refresh".into(),
                title: None,
                icon: Some("refresh".into()),
            },
        ],
        Subject::Account { agent } => reading
            .iter()
            .filter(|(of, _)| of == agent)
            .map(|(agent, read)| limits(account(agent, read)))
            .collect(),
        _ => Vec::new(),
    }
}

/// What the account of `agent` shows of what was `read` of it.
fn account(agent: &str, read: &Result<AccountUsage, UsageError>) -> View {
    match read {
        Ok(usage) if usage.limits.is_empty() => View::Text {
            text: "No limits".into(),
        },
        Ok(usage) => View::Gauges {
            gauges: usage.limits.iter().map(gauge).collect(),
            link: usage_page(agent).map(String::from),
        },
        // Said in words; the agent's own reason is kept for who looks closer.
        Err(error) => View::Tree {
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
                    title: Some(error.to_string()),
                }),
                muted: true,
                link: None,
            }],
        },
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

fn named(agent: &str) -> &str {
    AGENTS
        .iter()
        .find_map(|(of, name, _)| (*of == agent).then_some(*name))
        .unwrap_or(agent)
}

fn usage_page(agent: &str) -> Option<&'static str> {
    AGENTS
        .iter()
        .find_map(|(of, _, page)| (*of == agent).then_some(*page))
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

    fn reading() -> Reading {
        vec![
            (
                "claude".into(),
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
                "codex".into(),
                Err(UsageError::Failed("codex is not signed in".into())),
            ),
        ]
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

    #[test]
    fn its_manifest_is_one_a_host_runs_as_adroit_s_own() {
        assert!(Manifest::parse(MANIFEST, true).is_ok());
    }

    #[test]
    fn every_agent_whose_limits_can_be_read_is_shown_unless_turned_off() {
        let all = agents(&Map::new());
        let Value::Object(no_codex) = json!({"codex": false}) else {
            unreachable!()
        };

        assert_eq!(all, ["claude", "codex"]);
        assert_eq!(agents(&no_codex), ["claude"]);
    }

    #[test]
    fn an_account_shows_a_gauge_for_each_limit_and_its_usage_page() {
        let shown = contributions(
            &reading(),
            &Subject::Account {
                agent: "claude".into(),
            },
        );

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
        let shown = contributions(
            &reading(),
            &Subject::Account {
                agent: "codex".into(),
            },
        );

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
    fn an_agent_it_does_not_read_has_nothing_added_about_its_account() {
        let shown = contributions(
            &reading(),
            &Subject::Account {
                agent: "gemini".into(),
            },
        );

        assert!(shown.is_empty());
    }

    #[test]
    fn the_machine_shows_each_agent_s_limits_in_a_section_of_its_own_and_offers_to_read_again() {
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
            [("Claude Code", Some("/home/me/.claude")), ("Codex", None)]
        );
        assert!(matches!(sections[0].view, View::Gauges { .. }));
        assert!(shown.contains(&Contribution::Command {
            id: "refresh".into(),
            title: None,
            icon: Some("refresh".into()),
        }));
    }

    #[test]
    fn an_account_with_no_limits_says_so() {
        let unlimited: Reading = vec![(
            "claude".into(),
            Ok(AccountUsage {
                agent: "claude".into(),
                account: None,
                limits: vec![],
            }),
        )];

        let shown = contributions(
            &unlimited,
            &Subject::Account {
                agent: "claude".into(),
            },
        );

        assert_eq!(
            limits_view(&shown),
            &View::Text {
                text: "No limits".into()
            }
        );
    }
}
