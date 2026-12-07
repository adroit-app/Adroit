//! adroit.usage-limits: how much of the usage limits of the agents' accounts
//! on the machine is used, as acp-adapter reads them, about the machine.

use std::io;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use acp_adapter::usage::{self, Account, AccountUsage, Severity, UsageError, UsageLimit};
use adroit_extension::{Commanded, Event, Link, RpcError};
use adroit_protocol::extension::{Contribution, Mark, Subject, Tone, TreeItem, View};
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

[[contributes.status]]
id = "usage"
title = "Usage limits"
subjects = ["machine"]

[[contributes.details]]
id = "limits"
title = "Usage limits"
subjects = ["machine"]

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
/// shown by.
const AGENTS: &[(&str, &str)] = &[("claude", "Claude Code"), ("codex", "Codex")];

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
    let mut watched = false;
    let mut reading = false;
    loop {
        tokio::select! {
            event = link.next() => match event {
                Event::Watch(Subject::Machine) => {
                    watched = true;
                    readings.reset_immediately();
                }
                Event::Unwatch(Subject::Machine) => watched = false,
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
                Event::Watch(_) | Event::Unwatch(_) => {}
            },
            _ = readings.tick(), if watched && !reading && !agents.is_empty() => {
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
            Some(reading_done) = heard.recv() => {
                reading = false;
                if watched {
                    link.update(Subject::Machine, contributions(&reading_done, now())).await?;
                }
            }
        }
    }
}

/// The agents `settings` leave on, of those whose limits can be read.
fn agents(settings: &Map<String, Value>) -> Vec<String> {
    AGENTS
        .iter()
        .map(|(agent, _)| *agent)
        .filter(|agent| usage::supported(agent))
        .filter(|agent| settings.get(*agent).and_then(Value::as_bool) != Some(false))
        .map(String::from)
        .collect()
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

/// What `reading`, made at `now` in milliseconds since the epoch, shows: the
/// limit nearest to being reached as a meter, every limit of every agent in
/// a tree, and the command to read them again.
fn contributions(
    reading: &[(String, Result<AccountUsage, UsageError>)],
    now: u64,
) -> Vec<Contribution> {
    let tightest = reading
        .iter()
        .filter_map(|(agent, read)| read.as_ref().ok().map(|usage| (agent, usage)))
        .flat_map(|(agent, usage)| usage.limits.iter().map(move |limit| (agent, limit)))
        .max_by(|(_, a), (_, b)| a.percent.total_cmp(&b.percent));
    let mut contributions = Vec::new();
    if let Some((agent, limit)) = tightest {
        let level = (limit.percent / 100.0).clamp(0.0, 1.0);
        contributions.push(Contribution::Status {
            id: "usage".into(),
            title: None,
            text: format!("{:.0}% left", (100.0 - limit.percent).max(0.0)),
            level: Some(level),
            tone: Some(tone(limit.severity)),
            note: Some(used(agent, limit, now)),
            icon: Some("usage".into()),
        });
    }
    contributions.push(Contribution::Details {
        id: "limits".into(),
        title: "Usage limits".into(),
        view: View::Tree {
            items: reading
                .iter()
                .map(|(agent, read)| account(agent, read, now))
                .collect(),
        },
    });
    contributions.push(Contribution::Command {
        id: "refresh".into(),
        title: None,
        icon: Some("refresh".into()),
    });
    contributions
}

fn account(agent: &str, read: &Result<AccountUsage, UsageError>, now: u64) -> TreeItem {
    match read {
        Ok(usage) if usage.limits.is_empty() => TreeItem {
            label: named(agent).into(),
            text: Some("no limits".into()),
            ..TreeItem::default()
        },
        Ok(usage) => TreeItem {
            label: named(agent).into(),
            text: usage.account.clone(),
            items: usage
                .limits
                .iter()
                .map(|limit| limited(limit, now))
                .collect(),
            ..TreeItem::default()
        },
        Err(error) => TreeItem {
            label: named(agent).into(),
            text: Some(error.to_string()),
            mark: Some(Mark {
                icon: "warning".into(),
                tone: Some(Tone::Warn),
                title: Some("not read".into()),
            }),
            ..TreeItem::default()
        },
    }
}

fn limited(limit: &UsageLimit, now: u64) -> TreeItem {
    let mut said = vec![format!("{:.0}%", limit.percent)];
    if let Some(amount) = &limit.amount {
        said.push(format!(
            "{} of {} {}",
            amount.used, amount.limit, amount.unit
        ));
    }
    if let Some(resets_at) = limit.resets_at {
        said.push(format!("resets in {}", left(resets_at.saturating_sub(now))));
    }
    let mark = match limit.severity {
        Severity::Normal => None,
        Severity::Warning => Some(("warning", Tone::Warn, "near its limit")),
        Severity::Critical => Some(("x", Tone::Fail, "at its limit")),
    };
    TreeItem {
        label: limit.label.clone(),
        text: Some(said.join(" · ")),
        mark: mark.map(|(icon, tone, title)| Mark {
            icon: icon.into(),
            tone: Some(tone),
            title: Some(title.into()),
        }),
        ..TreeItem::default()
    }
}

fn named(agent: &str) -> &str {
    AGENTS
        .iter()
        .find_map(|(of, name)| (*of == agent).then_some(*name))
        .unwrap_or(agent)
}

fn tone(severity: Severity) -> Tone {
    match severity {
        Severity::Normal => Tone::Ok,
        Severity::Warning => Tone::Warn,
        Severity::Critical => Tone::Fail,
    }
}

/// `milliseconds` read as the two largest units it spans.
/// What the meter says under it about `limit` of `agent`: whose it is, how
/// much is used and when it resets.
fn used(agent: &str, limit: &UsageLimit, now: u64) -> String {
    let mut said = vec![
        format!("{}'s {}", named(agent), limit.label),
        format!("{:.0}% used", limit.percent),
    ];
    if let Some(resets_at) = limit.resets_at {
        said.push(format!("resets in {}", left(resets_at.saturating_sub(now))));
    }
    said.join(" · ")
}

fn left(milliseconds: u64) -> String {
    let minutes = milliseconds.div_ceil(60_000);
    let (days, hours, minutes) = (minutes / 1440, minutes / 60 % 24, minutes % 60);
    match (days, hours) {
        (0, 0) => format!("{minutes}m"),
        (0, _) => format!("{hours}h {minutes}m"),
        _ => format!("{days}d {hours}h"),
    }
}

#[cfg(test)]
mod tests {
    use acp_adapter::usage::Window;
    use adroit_extension::Manifest;
    use serde_json::json;

    use super::*;

    fn limit(label: &str, percent: f64, severity: Severity) -> UsageLimit {
        UsageLimit {
            label: label.into(),
            window: Window::Rolling { minutes: 300 },
            percent,
            amount: None,
            resets_at: Some(10 * 60_000 + 3_600_000),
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
                        limit("5h", 42.0, Severity::Normal),
                        limit("Weekly", 85.0, Severity::Warning),
                    ],
                }),
            ),
            (
                "codex".into(),
                Err(UsageError::Failed("codex is not signed in".into())),
            ),
        ]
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
    fn the_meter_is_the_limit_nearest_to_being_reached() {
        let shown = contributions(&reading(), 10 * 60_000);

        assert_eq!(
            shown[0],
            Contribution::Status {
                id: "usage".into(),
                title: None,
                text: "15% left".into(),
                level: Some(0.85),
                tone: Some(Tone::Warn),
                note: Some("Claude Code's Weekly · 85% used · resets in 1h 0m".into()),
                icon: Some("usage".into()),
            }
        );
    }

    #[test]
    fn each_agent_lists_its_limits_or_why_they_were_not_read() {
        let shown = contributions(&reading(), 10 * 60_000);

        let Contribution::Details {
            view: View::Tree { items },
            ..
        } = &shown[1]
        else {
            panic!("{shown:?}");
        };
        assert_eq!(items[0].label, "Claude Code");
        assert_eq!(items[0].text.as_deref(), Some("/home/me/.claude"));
        assert_eq!(
            items[0].items[0].text.as_deref(),
            Some("42% · resets in 1h 0m")
        );
        assert_eq!(items[0].items[0].mark, None);
        assert_eq!(
            items[0].items[1].mark.as_ref().map(|mark| mark.tone),
            Some(Some(Tone::Warn))
        );
        assert_eq!(items[1].label, "Codex");
        assert_eq!(items[1].text.as_deref(), Some("codex is not signed in"));
        assert_eq!(
            shown[2],
            Contribution::Command {
                id: "refresh".into(),
                title: None,
                icon: Some("refresh".into()),
            }
        );
    }

    #[test]
    fn with_no_limit_read_there_is_no_meter() {
        let failed: Reading = vec![("codex".into(), Err(UsageError::Failed("no".into())))];

        let shown = contributions(&failed, 0);

        assert!(matches!(shown[0], Contribution::Details { .. }));
    }

    #[test]
    fn a_meter_stays_within_its_bounds_past_a_limit() {
        let past: Reading = vec![(
            "claude".into(),
            Ok(AccountUsage {
                agent: "claude".into(),
                account: None,
                limits: vec![limit("5h", 120.0, Severity::Critical)],
            }),
        )];

        let Contribution::Status { level, tone, .. } = &contributions(&past, 0)[0] else {
            panic!();
        };
        assert_eq!((*level, *tone), (Some(1.0), Some(Tone::Fail)));
    }

    #[test]
    fn the_time_left_reads_in_its_two_largest_units() {
        assert_eq!(left(0), "0m");
        assert_eq!(left(1), "1m");
        assert_eq!(left(59 * 60_000), "59m");
        assert_eq!(left(61 * 60_000), "1h 1m");
        assert_eq!(left((3 * 1440 + 125) * 60_000), "3d 2h");
    }
}
