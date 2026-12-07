//! adroit.resources: how busy the machine's processor is and how much of its
//! memory is used, as meters about the machine.

use std::io;
use std::time::Duration;

use adroit_extension::{Event, Link, RpcError};
use adroit_protocol::extension::{Contribution, Subject, Tone};
use sysinfo::System;

/// Its manifest. The host replaces the program it names with the one it
/// runs from.
pub const MANIFEST: &str = r#"
id = "adroit.resources"
version = "0.1.0"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "resources"]

[[contributes.status]]
id = "cpu"
title = "Processor"
subjects = ["machine"]

[[contributes.status]]
id = "memory"
title = "Memory"
subjects = ["machine"]

[[contributes.settings]]
key = "every"
title = "Seconds between readings"
type = "number"
default = 5
"#;

/// The fewest seconds between readings: a processor's use is measured
/// between two of them.
const SHORTEST: f64 = 1.0;
/// The most seconds between readings.
const LONGEST: f64 = 3600.0;

/// Serves its host on standard input and output until the host is done.
pub async fn run() -> io::Result<()> {
    let (mut link, settings) = Link::stdio().await?;
    let every = settings
        .get("every")
        .and_then(serde_json::Value::as_f64)
        .filter(|every| every.is_finite())
        .map_or(5.0, |every| every.clamp(SHORTEST, LONGEST));
    let mut readings = tokio::time::interval(Duration::from_secs_f64(every));
    let mut system = System::new().map_err(io::Error::other)?;
    let mut watched = false;
    loop {
        tokio::select! {
            event = link.next() => match event {
                Event::Watch(Subject::Machine) => {
                    watched = true;
                    // The first reading measures the processor from here.
                    system.refresh_cpu_usage();
                    readings.reset_at(
                        tokio::time::Instant::now() + Duration::from_secs_f64(SHORTEST),
                    );
                }
                Event::Unwatch(Subject::Machine) => watched = false,
                Event::Shutdown { request } => link.let_go(&request).await?,
                Event::Provide { request, provider, .. } => {
                    let refused = RpcError {
                        code: RpcError::METHOD_NOT_FOUND,
                        message: format!("it provides no {provider}"),
                    };
                    link.provided(&request, Err(refused)).await?;
                }
                Event::End => return Ok(()),
                Event::Watch(_) | Event::Unwatch(_) | Event::Command { .. } => {}
            },
            _ = readings.tick(), if watched => {
                system.refresh_cpu_usage();
                system.refresh_memory();
                let meters = meters(
                    system.global_cpu_usage(),
                    system.used_memory(),
                    system.total_memory(),
                );
                link.update(Subject::Machine, meters).await?;
            }
        }
    }
}

/// The meters for a processor `busy` percent busy and `used` bytes of
/// `total` memory used.
fn meters(busy: f32, used: u64, total: u64) -> Vec<Contribution> {
    let cpu = f64::from(busy.clamp(0.0, 100.0)) / 100.0;
    let mut meters = vec![Contribution::Status {
        id: "cpu".into(),
        title: None,
        text: format!("{:.0}%", cpu * 100.0),
        level: Some(cpu),
        tone: Some(tone(cpu)),
        note: None,
        icon: Some("processor".into()),
    }];
    if total > 0 {
        let memory = (used.min(total) as f64) / (total as f64);
        meters.push(Contribution::Status {
            id: "memory".into(),
            title: None,
            text: format!("{:.0}%", memory * 100.0),
            level: Some(memory),
            tone: Some(tone(memory)),
            note: Some(format!(
                "{} of {}",
                gigabytes(used.min(total)),
                gigabytes(total)
            )),
            icon: Some("memory".into()),
        });
    }
    meters
}

fn tone(level: f64) -> Tone {
    if level >= 0.9 {
        Tone::Fail
    } else if level >= 0.75 {
        Tone::Warn
    } else {
        Tone::Ok
    }
}

fn gigabytes(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1e9)
}

#[cfg(test)]
mod tests {
    use adroit_extension::Manifest;

    use super::*;

    fn meter(contributions: &[Contribution], id: &str) -> Reading {
        said(contributions, id).0
    }

    type Reading = (String, Option<f64>, Option<Tone>);

    fn said(contributions: &[Contribution], id: &str) -> (Reading, Option<String>, Option<String>) {
        contributions
            .iter()
            .find_map(|contribution| match contribution {
                Contribution::Status {
                    id: of,
                    text,
                    level,
                    tone,
                    note,
                    icon,
                    ..
                } if of == id => Some(((text.clone(), *level, *tone), note.clone(), icon.clone())),
                _ => None,
            })
            .expect("the meter is there")
    }

    #[test]
    fn its_manifest_is_one_a_host_runs_as_adroit_s_own() {
        assert!(Manifest::parse(MANIFEST, true).is_ok());
    }

    #[test]
    fn the_processor_says_how_busy_it_is() {
        let meters = meters(42.4, 0, 1);

        assert_eq!(
            meter(&meters, "cpu"),
            (
                "42%".into(),
                Some(f64::from(42.4f32) / 100.0),
                Some(Tone::Ok)
            )
        );
    }

    #[test]
    fn memory_says_how_much_is_used_of_how_much() {
        let meters = meters(0.0, 12_300_000_000, 32_000_000_000);

        let ((text, level, tone), note, icon) = said(&meters, "memory");
        assert_eq!(text, "38%");
        assert_eq!(note.as_deref(), Some("12.3 GB of 32.0 GB"));
        assert_eq!(icon.as_deref(), Some("memory"));
        assert!((level.unwrap() - 0.384375).abs() < 1e-9);
        assert_eq!(tone, Some(Tone::Ok));
    }

    #[test]
    fn a_meter_warns_from_three_quarters_and_fails_from_nine_tenths() {
        assert_eq!(meter(&meters(74.0, 0, 1), "cpu").2, Some(Tone::Ok));
        assert_eq!(meter(&meters(75.0, 0, 1), "cpu").2, Some(Tone::Warn));
        assert_eq!(meter(&meters(90.0, 0, 1), "cpu").2, Some(Tone::Fail));
    }

    #[test]
    fn a_reading_out_of_bounds_stays_within_the_meter() {
        assert_eq!(meter(&meters(140.0, 0, 1), "cpu").1, Some(1.0));
        assert_eq!(meter(&meters(0.0, 9, 4), "memory").1, Some(1.0));
    }

    #[test]
    fn memory_whose_size_is_unknown_is_not_shown() {
        assert_eq!(meters(1.0, 0, 0).len(), 1);
    }
}
