use adroit_delegation::{Delivery, Draft, Handling, Kind, Message, Party};
use adroit_protocol::relay::Relayed;

use super::*;

/// A client tells a message from a prompt by its heading alone
/// (packages/chat/src/peer-messages.ts), and is tested on the same file.
#[test]
fn a_heading_is_worded_as_clients_know_it() {
    let known: Value =
        serde_json::from_str(include_str!("../../tests/peer-headings.json")).unwrap();
    let headed = |handling: Option<Handling>, quoted: Option<bool>| {
        heading(&message(handling, quoted)).unwrap()
    };
    let mut own = message(Some(Handling::Notice), None);
    own.draft.recipient = own.draft.sender.clone();
    let written = json!({
        "message": headed(Some(Handling::Message), None),
        "unhandled": headed(None, None),
        "work": headed(Some(Handling::Work), None),
        "information": headed(Some(Handling::Information), None),
        "parent": headed(Some(Handling::Parent), None),
        "notice": headed(Some(Handling::Notice), None),
        "own notice": heading(&own).unwrap(),
        "approved words": headed(Some(Handling::UserWords), Some(false)),
        "repeated words": headed(Some(Handling::UserWords), Some(true)),
    });
    assert_eq!(
        written,
        known,
        "clients must learn a new wording: write it into tests/peer-headings.json\n{}",
        serde_json::to_string_pretty(&written).unwrap()
    );
}

fn message(handling: Option<Handling>, quoted: Option<bool>) -> Message {
    Message {
        sequence: 1,
        draft: Draft {
            relay: quoted.map(|quoted| Relayed {
                proposal: "p1".into(),
                approved_at: 1_767_000_000_000,
                quoted,
            }),
            kind: Kind::Message,
            id: "letter".into(),
            sender: Party {
                code: "k2m4".into(),
                session: "runtime-k2m4".into(),
                name: Some("Fix \"it\". Context: {x} 日本語".into()),
                cwd: "/work".into(),
            },
            recipient: Party {
                code: "efgh".into(),
                session: "runtime-efgh".into(),
                name: None,
                cwd: "/work".into(),
            },
            body: String::new(),
            at: 1,
        },
        delivery: Delivery::Pending,
        handling,
    }
}
