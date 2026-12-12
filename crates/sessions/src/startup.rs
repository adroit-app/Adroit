//! Read the native model category without defining an ACP conversation type.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The private one-shot setup payload is bounded before starting a host.
pub const MAX_META_BYTES: usize = 64 << 10;

/// The most bytes a host's private startup may hold: its metadata, and the
/// agent it runs with that agent's environment.
pub const MAX_STARTUP_BYTES: usize = 4 * MAX_META_BYTES;

/// What a session host is told privately, on its standard input, as it
/// starts: the agent it runs and the launch's opaque ACP metadata.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct HostStartup {
    pub agent: adroit_chat::Agent,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<Value>,
}

impl HostStartup {
    pub fn bytes(&self) -> Result<Vec<u8>, String> {
        if let Some(meta) = &self.meta {
            metadata_bytes(meta)?;
        }
        let bytes =
            serde_json::to_vec(self).map_err(|_| "the host startup could not be encoded")?;
        if bytes.len() > MAX_STARTUP_BYTES {
            return Err("the host startup is too large".into());
        }
        Ok(bytes)
    }

    pub fn read(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > MAX_STARTUP_BYTES {
            return Err("the host startup is too large".into());
        }
        let startup: Self =
            serde_json::from_slice(bytes).map_err(|e| format!("invalid host startup: {e}"))?;
        if let Some(meta) = &startup.meta {
            metadata_bytes(meta)?;
        }
        Ok(startup)
    }
}

pub(crate) fn metadata_bytes(meta: &Value) -> Result<Vec<u8>, String> {
    if !meta.is_object() {
        return Err("initial ACP metadata must be an object".into());
    }
    let bytes =
        serde_json::to_vec(meta).map_err(|_| "initial ACP metadata could not be encoded")?;
    if bytes.len() > MAX_META_BYTES {
        return Err("initial ACP metadata is too large".into());
    }
    Ok(bytes)
}

/// An initial value for the one native model control, preserving its identity.
pub fn model(snapshot: &Value, wanted: &str) -> Result<Value, String> {
    let controls = snapshot["configOptions"]
        .as_array()
        .ok_or("the profile does not list native models")?;
    let mut models = controls
        .iter()
        .filter(|option| option["category"] == "model");
    let control = models
        .next()
        .ok_or("the profile does not list native models")?;
    if models.next().is_some() || control["type"] != "select" {
        return Err("the native model control is ambiguous or unsupported".into());
    }
    let id = control["configId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or("the native model control has no identity")?;
    let rows = control["options"]
        .as_array()
        .ok_or("the native model control has no choices")?;
    let offered: Vec<&str> = rows
        .iter()
        .flat_map(|row| {
            row.get("options")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(std::slice::from_ref(row))
        })
        .filter_map(|choice| choice["value"].as_str())
        .collect();
    if !offered.contains(&wanted) {
        return Err(format!(
            "the model is not offered by this profile; available models: {}",
            offered.join(", ")
        ));
    }
    Ok(json!({"configId":id,"type":"id","value":wanted}))
}

/// Whether the latest setup snapshot confirms the requested actual model.
pub fn applied(log: &[Value], wanted: &str) -> bool {
    let Some(update) = log.iter().rev().find(|entry| {
        entry["method"] == "session/update"
            && entry["params"]["update"]["sessionUpdate"] == "config_option_update"
    }) else {
        return false;
    };
    let Some(options) = update["params"]["update"]["configOptions"].as_array() else {
        return false;
    };
    let mut matching = options
        .iter()
        .filter(|option| option["category"] == "model");
    matching.next().is_some_and(|option| {
        option["type"] == "select"
            && option["configId"].as_str().is_some_and(|id| !id.is_empty())
            && option["currentValue"].as_str() == Some(wanted)
    }) && matching.next().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snapshot() -> Value {
        json!({"configOptions":[{"configId":"other","category":"mode","type":"select","options":[{"value":"small"}]},{"configId":"opaque-model-id","category":"model","type":"select","currentValue":"large","options":[{"value":"large","name":"Large"},{"name":"Native","options":[{"value":"provider/small","name":"Small"}]}],"_meta":{"unknown":17}}],"_meta":{"unchanged":true}})
    }

    #[test]
    fn model_selection_uses_native_grouped_ids_without_mutating_the_snapshot() {
        let snapshot = snapshot();
        let before = snapshot.clone();
        assert_eq!(
            model(&snapshot, "provider/small").unwrap(),
            json!({"configId":"opaque-model-id","type":"id","value":"provider/small"})
        );
        assert_eq!(model(&snapshot, "large").unwrap()["value"], "large");
        assert_eq!(snapshot, before);
        assert!(model(&snapshot, "small").is_err());
        assert!(model(&Value::Null, "large").is_err());
    }

    #[test]
    fn ambiguous_or_unusable_model_controls_are_not_guessed() {
        let mut snapshot = snapshot();
        let duplicate = snapshot["configOptions"][1].clone();
        snapshot["configOptions"]
            .as_array_mut()
            .unwrap()
            .push(duplicate);
        assert!(model(&snapshot, "large").is_err());
        for field in ["configId", "type", "options"] {
            let mut snapshot = self::snapshot();
            snapshot["configOptions"][1][field] = Value::Null;
            assert!(model(&snapshot, "large").is_err(), "{field}");
        }
    }

    fn work() -> adroit_chat::Agent {
        serde_json::from_value(json!({
            "id": "work", "kind": "claude", "configDir": "~/.claude-work",
            "env": { "ANTHROPIC_API_KEY": "secret" }, "defaults": { "model": "opus" }
        }))
        .unwrap()
    }

    #[test]
    fn a_host_reads_back_the_agent_and_metadata_it_was_started_with() {
        let sent = HostStartup {
            agent: work(),
            meta: Some(json!({"acpAdapter": {"permissions": "ask"}})),
        };
        assert_eq!(HostStartup::read(&sent.bytes().unwrap()).unwrap(), sent);
        let bare = HostStartup {
            agent: work(),
            meta: None,
        };
        assert_eq!(HostStartup::read(&bare.bytes().unwrap()).unwrap(), bare);
    }

    #[test]
    fn a_startup_whose_metadata_is_not_an_object_or_is_too_large_is_refused() {
        let not_object = HostStartup {
            agent: work(),
            meta: Some(json!("text")),
        };
        assert!(not_object.bytes().is_err());
        assert!(HostStartup::read(br#"{"agent":{"id":"a","kind":"goose"},"meta":[]}"#).is_err());
        let large = HostStartup {
            agent: work(),
            meta: Some(json!({ "pad": "x".repeat(MAX_META_BYTES) })),
        };
        assert!(large.bytes().is_err());
        assert!(HostStartup::read(&vec![b' '; MAX_STARTUP_BYTES + 1]).is_err());
        assert!(HostStartup::read(b"{}").is_err());
    }

    fn update(options: Value) -> Value {
        json!({"method":"session/update","params":{"update":{"sessionUpdate":"config_option_update","configOptions":options}}})
    }

    #[test]
    fn a_reused_config_id_cannot_confirm_a_different_native_model() {
        let wanted = "provider/small";
        let log = [update(json!([
            {"configId":"opaque-model-id","type":"select","category":"mode","currentValue":"provider/small"},
            {"configId":"new-model-id","type":"select","category":"model","currentValue":"large"}
        ]))];
        assert!(!applied(&log, wanted));
    }

    #[test]
    fn only_the_last_setup_snapshot_can_confirm_the_requested_model() {
        let wanted = "provider/small";
        let accepted = json!({"configId":"opaque-model-id","category":"model","type":"select","currentValue":"provider/small"});
        let right = update(json!([accepted]));
        assert!(applied(std::slice::from_ref(&right), wanted));
        assert!(!applied(
            &[
                right.clone(),
                update(json!([{"configId":"opaque-model-id","currentValue":"large"}]))
            ],
            wanted
        ));
        assert!(!applied(&[right.clone(), update(json!([]))], wanted));
        assert!(!applied(&[update(json!([accepted, accepted]))], wanted));
        assert!(!applied(&[], wanted));
        assert!(applied(
            &[right, json!({"method":"some/future-update"})],
            wanted
        ));
    }
}
