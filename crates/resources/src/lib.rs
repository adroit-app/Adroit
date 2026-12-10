//! adroit.resources: how busy the machine's processor is and how much of its
//! memory and startup volume are used, as meters about the machine.

use std::io;
use std::time::Duration;

use adroit_extension::{Event, Link, RpcError};
use adroit_protocol::extension::{Contribution, Subject, Tone};
use sysinfo::{Gpus, System};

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

[[contributes.status]]
id = "storage"
title = "Storage"
subjects = ["machine"]

[[contributes.status]]
id = "gpu"
title = "Graphics"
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
                let mut meters = meters(
                    system.global_cpu_usage(),
                    system.used_memory(),
                    system.total_memory(),
                );
                meters.push(storage_meter(storage_capacity()));
                meters.push(graphics());
                link.update(Subject::Machine, meters).await?;
            }
        }
    }
}

#[cfg(unix)]
fn storage_capacity() -> Option<(u64, u64)> {
    capacity_at(c"/")
}

#[cfg(not(unix))]
fn storage_capacity() -> Option<(u64, u64)> {
    None
}

#[cfg(unix)]
// statvfs counts are 32-bit on macOS and 64-bit on Linux.
#[allow(clippy::unnecessary_cast)]
fn capacity_at(path: &std::ffi::CStr) -> Option<(u64, u64)> {
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: path is NUL-terminated and stats points to writable storage.
    if unsafe { libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: statvfs initialized stats on success.
    let stats = unsafe { stats.assume_init() };
    let size = if stats.f_frsize > 0 {
        stats.f_frsize
    } else {
        stats.f_bsize
    };
    block_capacity(stats.f_blocks as u64, stats.f_bavail as u64, size as u64)
}

fn block_capacity(blocks: u64, available: u64, size: u64) -> Option<(u64, u64)> {
    let total = blocks.checked_mul(size)?;
    let used = blocks.saturating_sub(available).checked_mul(size)?;
    (total > 0).then_some((used, total))
}

fn storage_meter(capacity: Option<(u64, u64)>) -> Contribution {
    let level = capacity.map(|(used, total)| used as f64 / total as f64);
    Contribution::Status {
        id: "storage".into(),
        title: None,
        text: level.map_or_else(
            || "Unavailable".into(),
            |level| format!("{:.0}%", level * 100.0),
        ),
        level,
        tone: level.map(tone),
        note: Some(capacity.map_or_else(
            || "The startup volume's capacity could not be read".into(),
            |(used, total)| format!("{} of {}", gigabytes(used), gigabytes(total)),
        )),
        icon: Some("storage".into()),
    }
}

fn graphics() -> Contribution {
    // A fresh reading cannot retain a previous macOS usage value when the
    // device's performance statistics stop answering.
    let gpus = Gpus::new_with_refreshed_list().ok();
    gpu_meter(
        gpus.iter()
            .flat_map(|gpus| gpus.iter())
            .map(|gpu| (gpu.usage(), gpu.model())),
    )
}

fn gpu_meter<'a>(
    samples: impl IntoIterator<Item = (Option<f32>, Option<&'a str>)>,
) -> Contribution {
    let busiest = samples
        .into_iter()
        .filter_map(|(usage, model)| {
            usage
                .filter(|usage| usage.is_finite() && (0.0..=100.0).contains(usage))
                .map(|usage| (usage, model))
        })
        .max_by(|a, b| a.0.total_cmp(&b.0));
    let level = busiest.map(|(usage, _)| f64::from(usage) / 100.0);
    Contribution::Status {
        id: "gpu".into(),
        title: None,
        text: level.map_or_else(
            || "Unavailable".into(),
            |level| format!("{:.0}%", level * 100.0),
        ),
        level,
        tone: level.map(tone),
        note: match busiest {
            Some((_, model)) => model
                .map(str::trim)
                .filter(|model| !model.is_empty())
                .map(str::to_owned),
            None => Some("Graphics processor usage could not be read".into()),
        },
        icon: Some("graphics".into()),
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

    #[test]
    fn storage_includes_used_and_total_capacity() {
        let reading = block_capacity(100_000_000, 20_000_000, 1_000);
        let ((text, level, tone), note, icon) = said(&[storage_meter(reading)], "storage");
        assert_eq!(text, "80%");
        assert_eq!(level, Some(0.8));
        assert_eq!(tone, Some(Tone::Warn));
        assert_eq!(note.as_deref(), Some("80.0 GB of 100.0 GB"));
        assert_eq!(icon.as_deref(), Some("storage"));
    }

    #[test]
    fn unavailable_storage_never_looks_like_an_empty_volume() {
        for reading in [
            None,
            block_capacity(0, 0, 4096),
            block_capacity(4, 1, 0),
            block_capacity(u64::MAX, 0, 2),
        ] {
            let ((text, level, tone), note, _) = said(&[storage_meter(reading)], "storage");
            assert_eq!(text, "Unavailable");
            assert_eq!(level, None);
            assert_eq!(tone, None);
            assert!(note.is_some());
        }
    }

    #[test]
    fn available_space_above_capacity_cannot_underflow_storage_usage() {
        assert_eq!(
            meter(&[storage_meter(block_capacity(4, 9, 1))], "storage").1,
            Some(0.0)
        );
    }

    #[test]
    fn a_full_volume_is_distinct_from_an_unavailable_one() {
        assert_eq!(
            meter(&[storage_meter(block_capacity(4, 0, 1024))], "storage"),
            ("100%".into(), Some(1.0), Some(Tone::Fail))
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_os_capacity_error_is_unavailable() {
        assert_eq!(capacity_at(c""), None);
    }

    #[test]
    fn graphics_reports_the_busiest_readable_device_and_its_model() {
        let reading = gpu_meter([
            (Some(20.0), Some("Integrated")),
            (Some(91.0), Some("Discrete")),
            (None, Some("Unreadable")),
        ]);
        let ((text, level, tone), note, icon) = said(&[reading], "gpu");
        assert_eq!(text, "91%");
        assert_eq!(level, Some(0.91));
        assert_eq!(tone, Some(Tone::Fail));
        assert_eq!(note.as_deref(), Some("Discrete"));
        assert_eq!(icon.as_deref(), Some("graphics"));
    }

    #[test]
    fn absent_or_invalid_graphics_usage_is_unavailable_instead_of_idle() {
        for samples in [
            vec![],
            vec![(None, None)],
            vec![
                (Some(f32::NAN), None),
                (Some(-1.0), None),
                (Some(101.0), None),
            ],
        ] {
            let ((text, level, tone), note, _) = said(&[gpu_meter(samples)], "gpu");
            assert_eq!(text, "Unavailable");
            assert_eq!(level, None);
            assert_eq!(tone, None);
            assert!(note.is_some());
        }
    }

    #[test]
    fn idle_graphics_is_a_real_reading_even_without_a_model_name() {
        let ((text, level, tone), note, _) = said(&[gpu_meter([(Some(0.0), None)])], "gpu");
        assert_eq!(text, "0%");
        assert_eq!(level, Some(0.0));
        assert_eq!(tone, Some(Tone::Ok));
        assert_eq!(note, None);
    }
}
