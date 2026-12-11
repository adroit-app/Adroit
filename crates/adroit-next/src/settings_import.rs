//! The old Adroit's `settings.toml`, as the new settings read it: what both
//! have carried over, each profile made an agent, and what has no place here
//! named, to be told rather than lost without a word.

use std::collections::BTreeSet;
use std::io::Write;
use std::path::Path;

use toml::{Table, Value};

/// The new settings, and the old keys they could not hold.
pub struct Imported {
    pub settings: String,
    pub dropped: Vec<String>,
}

/// Keys the new settings read as the old ones wrote them.
const CARRIED: &[&str] = &["keep_awake", "delegation"];

pub fn translate(old: &str) -> Result<Imported, String> {
    let old: Table =
        toml::from_str(old).map_err(|error| format!("the old settings are not TOML: {error}"))?;
    let mut new = Table::new();
    let mut agents = Table::new();
    let mut dropped = BTreeSet::new();
    let mut first = None;
    for (key, value) in old {
        match key.as_str() {
            "profile" => {
                if said(&value) {
                    new.insert("default_profile".into(), value);
                }
            }
            "profiles" => {
                for profile in value.as_array().into_iter().flatten() {
                    let profile = profile
                        .as_table()
                        .ok_or("a profile is not a table")?
                        .clone();
                    let (id, agent) = agent_of(profile, &mut dropped)?;
                    first.get_or_insert_with(|| id.clone());
                    agents.insert(id, Value::Table(agent));
                }
            }
            "scratch_dir" => {
                new.insert(key, from_home(value));
            }
            "picker" => {
                let mut picker = value.as_table().cloned().unwrap_or_default();
                if let Some(Value::Array(roots)) = picker.remove("roots") {
                    let roots = roots.into_iter().map(from_home).collect();
                    picker.insert("roots".into(), Value::Array(roots));
                }
                new.insert(key, Value::Table(picker));
            }
            carried if CARRIED.contains(&carried) => {
                new.insert(key, value);
            }
            _ => {
                if said(&value) {
                    dropped.insert(key);
                }
            }
        }
    }
    // The old Adroit started the first profile when none was named; the new
    // one would take whichever its own order puts first.
    if let Some(first) = first
        && !new.contains_key("default_profile")
    {
        new.insert("default_profile".into(), Value::String(first));
    }
    if !agents.is_empty() {
        new.insert("agents".into(), Value::Table(agents));
    }
    let settings = toml::to_string(&new).map_err(|error| error.to_string())?;
    Ok(Imported {
        settings,
        dropped: dropped.into_iter().collect(),
    })
}

/// A profile as an agent of the same id: its adapter, the folder of its
/// account, how it is launched, and the settings of its own agent the new
/// agents have.
fn agent_of(profile: Table, dropped: &mut BTreeSet<String>) -> Result<(String, Table), String> {
    let id = profile
        .get("id")
        .and_then(Value::as_str)
        .ok_or("a profile has no id")?
        .to_string();
    let adapter = profile
        .get("agent")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("the profile {id} names no agent"))?
        .to_string();
    let at = |key: &str| format!("profiles.{id}.{key}");
    let mut agent = Table::new();
    agent.insert("adapter".into(), Value::String(adapter.clone()));
    for (key, value) in profile {
        match key.as_str() {
            "id" | "agent" => {}
            "home" if said(&value) => {
                if takes(&adapter, &key) {
                    agent.insert(key, from_home(value));
                } else {
                    dropped.insert(at(&key));
                }
            }
            "home" => {}
            "launch" => {
                for (part, value) in value.as_table().cloned().unwrap_or_default() {
                    let command = value
                        .as_array()
                        .filter(|_| part == "command")
                        .map(|words| words_of(words));
                    match command.as_deref().and_then(<[Value]>::split_first) {
                        Some((program, args)) => {
                            agent.insert("program".into(), program.clone());
                            if !args.is_empty() {
                                agent.insert("args".into(), Value::Array(args.to_vec()));
                            }
                        }
                        None if part == "command" => {}
                        // The new Adroit runs the program itself, as this did.
                        None if part == "via_shell" && value.as_bool() == Some(false) => {}
                        None => {
                            if said(&value) {
                                dropped.insert(at(&format!("launch.{part}")));
                            }
                        }
                    }
                }
            }
            own if own == adapter => {
                for (setting, value) in value.as_table().cloned().unwrap_or_default() {
                    if !said(&value) {
                        continue;
                    }
                    match setting.as_str() {
                        "model" | "permission_mode" if takes(&adapter, &setting) => {
                            agent.insert(setting, value);
                        }
                        _ => {
                            dropped.insert(at(&format!("{adapter}.{setting}")));
                        }
                    }
                }
            }
            _ => {
                if said(&value) {
                    dropped.insert(at(&key));
                }
            }
        }
    }
    Ok((id, agent))
}

/// Whether the new settings give `adapter`'s agents `key`, as their loader
/// accepts it.
fn takes(adapter: &str, key: &str) -> bool {
    match key {
        "home" => matches!(adapter, "claude" | "codex"),
        "model" => adapter != "opencode",
        "permission_mode" => adapter == "claude",
        _ => false,
    }
}

/// Writes the old settings at `old`, translated, to `new`, which must not be
/// there yet: settings already written for the new Adroit are the user's,
/// and an import never replaces them. Returns the keys left behind.
pub fn import(old: &Path, new: &Path) -> Result<Vec<String>, String> {
    let text = std::fs::read_to_string(old)
        .map_err(|error| format!("cannot read {}: {error}", old.display()))?;
    let imported = translate(&text)?;
    if let Some(folder) = new.parent() {
        std::fs::create_dir_all(folder)
            .map_err(|error| format!("cannot make {}: {error}", folder.display()))?;
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(new)
        .map_err(|error| format!("cannot write {}: {error}", new.display()))?;
    file.write_all(imported.settings.as_bytes())
        .map_err(|error| format!("cannot write {}: {error}", new.display()))?;
    Ok(imported.dropped)
}

/// A command's words as the old Adroit ran them: each trimmed, the blank ones
/// left out.
fn words_of(words: &[Value]) -> Vec<Value> {
    words
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|word| !word.is_empty())
        .map(Value::from)
        .collect()
}

/// A path the old Adroit read from the home folder, `~name` as well as
/// `~/name`, in the one form the new settings read so.
fn from_home(value: Value) -> Value {
    match value.as_str().and_then(|path| path.strip_prefix('~')) {
        Some(rest) if !rest.is_empty() && !rest.starts_with('/') => {
            Value::from(format!("~/{rest}"))
        }
        _ => value,
    }
}

/// Whether `value` says anything: the old settings wrote an empty string, an
/// empty list or an empty table for what they left unset.
fn said(value: &Value) -> bool {
    match value {
        Value::String(text) => !text.is_empty(),
        Value::Array(items) => !items.is_empty(),
        Value::Table(table) => !table.is_empty(),
        _ => true,
    }
}

#[cfg(test)]
mod tests;
