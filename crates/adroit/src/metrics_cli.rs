//! How fast the machine's windows reacted, from the command line.

use std::path::Path;

use adroit_protocol::metrics::{MetricsReply, MetricsRequest, Reaction, Times, Window};
use serde_json::{Value, json};

/// Prints how long each kind of reaction took in the last `days` days.
pub(crate) async fn run(state: &Path, days: u32, json: bool) -> Result<(), String> {
    let connection = crate::operator::link(state).await?;
    let mut stream = connection.open("metrics").map_err(|e| e.to_string())?;
    let request = serde_json::to_vec(&MetricsRequest::Read { days }).map_err(|e| e.to_string())?;
    stream.send(request).await.map_err(|e| e.to_string())?;
    let reply = stream
        .recv()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("the server ended the stream with no answer")?;
    let mut reactions = match serde_json::from_slice(&reply).map_err(|e| e.to_string())? {
        MetricsReply::Kept { reactions } => reactions,
        MetricsReply::Refused { reason } => return Err(reason),
        MetricsReply::Added => return Err("the server answered something else".into()),
    };
    sort(&mut reactions);
    if json {
        let all: Vec<Value> = reactions.iter().map(as_json).collect();
        println!("{}", Value::from(all));
    } else if reactions.is_empty() {
        println!("No window has measured anything in the last {days} days.");
    } else {
        print!("{}", table(&reactions));
    }
    Ok(())
}

/// Puts the versions of one reaction under each other, the oldest first.
fn sort(reactions: &mut [Reaction]) {
    let parts = |version: &str| -> Vec<u64> {
        version
            .split(['.', '-', '+'])
            .map(|part| part.parse().unwrap_or(0))
            .collect()
    };
    reactions.sort_by_cached_key(|one| {
        (
            one.what.clone(),
            one.window,
            one.busy,
            parts(&one.version),
            one.version.clone(),
        )
    });
}

fn window(one: Window) -> &'static str {
    match one {
        Window::Desktop => "desktop",
        Window::Browser => "browser",
    }
}

fn as_json(one: &Reaction) -> Value {
    let times = |times: &Times| {
        json!({
            "p50": times.percentile(50),
            "p95": times.percentile(95),
            "max": times.percentile(100),
            "times": times,
        })
    };
    json!({
        "what": one.what,
        "version": one.version,
        "window": window(one.window),
        "busy": one.busy,
        "count": one.shown.count(),
        "shown": times(&one.shown),
        "work": times(&one.work),
    })
}

fn table(reactions: &[Reaction]) -> String {
    let mut rows = vec![
        [
            "REACTION",
            "WINDOW",
            "AGENTS",
            "VERSION",
            "COUNT",
            "SHOWN p50",
            "p95",
            "max",
            "WORK p50",
            "p95",
        ]
        .map(String::from),
    ];
    rows.extend(reactions.iter().map(|one| {
        let ms = |times: &Times, percent| {
            times
                .percentile(percent)
                .map_or("-".into(), |ms| ms.to_string())
        };
        [
            one.what.clone(),
            window(one.window).into(),
            if one.busy { "working" } else { "idle" }.into(),
            one.version.clone(),
            one.shown.count().to_string(),
            ms(&one.shown, 50),
            ms(&one.shown, 95),
            ms(&one.shown, 100),
            ms(&one.work, 50),
            ms(&one.work, 95),
        ]
    }));
    let widths: [usize; 10] =
        std::array::from_fn(|at| rows.iter().map(|row| row[at].len()).max().unwrap_or(0));
    let mut drawn = String::new();
    for row in &rows {
        let cells: Vec<String> = row
            .iter()
            .zip(widths)
            .enumerate()
            .map(|(at, (cell, width))| match at {
                0..4 => format!("{cell:<width$}"),
                _ => format!("{cell:>width$}"),
            })
            .collect();
        drawn.push_str(cells.join("  ").trim_end());
        drawn.push('\n');
    }
    drawn
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reaction(what: &str, version: &str, busy: bool, shown: &[u32]) -> Reaction {
        let mut one = Reaction {
            what: what.into(),
            version: version.into(),
            window: Window::Desktop,
            busy,
            shown: Times::default(),
            work: Times::default(),
        };
        shown.iter().for_each(|&ms| one.shown.add(ms));
        one
    }

    #[test]
    fn versions_of_one_reaction_stand_under_each_other_the_oldest_first() {
        let mut all = [
            reaction("type", "0.9.0", false, &[4]),
            reaction("tab.next", "0.10.0", false, &[9, 9, 30]),
            reaction("tab.next", "0.9.0", false, &[16]),
        ];
        sort(&mut all);
        assert_eq!(
            table(&all),
            "\
REACTION  WINDOW   AGENTS  VERSION  COUNT  SHOWN p50  p95  max  WORK p50  p95
tab.next  desktop  idle    0.9.0        1         16   16   16         -    -
tab.next  desktop  idle    0.10.0       3          9   30   30         -    -
type      desktop  idle    0.9.0        1          4    4    4         -    -
"
        );
    }

    #[test]
    fn json_tells_the_percentiles_and_every_time() {
        let told = as_json(&reaction("frame", "0.9.0", true, &[17, 17, 40]));
        assert_eq!(told["count"], 3);
        assert_eq!(told["busy"], true);
        assert_eq!(told["shown"]["p50"], 17);
        assert_eq!(told["shown"]["times"], json!([[17, 2], [40, 1]]));
        assert_eq!(told["work"]["p50"], Value::Null);
    }
}
