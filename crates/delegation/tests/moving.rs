//! A conversation that moves to another environment's store.

use adroit_delegation::{Delivery, Draft, Party, Store};
use adroit_protocol::relay::Decision;
use adroit_protocol::timeline::Entry;
use serde_json::json;

fn entry(at: u64, ops: serde_json::Value) -> Entry {
    serde_json::from_value(json!({"at_ms":at,"ops":ops})).unwrap()
}

fn party(code: &str) -> Party {
    Party {
        code: code.into(),
        session: format!("host-{code}"),
        name: Some(format!("Work {code}")),
        cwd: format!("/work/{code}"),
    }
}

fn draft(id: &str, sender: &str, recipient: &str) -> Draft {
    Draft {
        relay: None,
        kind: adroit_protocol::delegation::Kind::Message,
        id: id.into(),
        sender: party(sender),
        recipient: party(recipient),
        body: format!("Message {id}"),
        at: 10,
    }
}

fn stores() -> (Store, Store, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let from = Store::open(&dir.path().join("from")).unwrap();
    let to = Store::open(&dir.path().join("to")).unwrap();
    (from, to, dir)
}

#[test]
fn a_timeline_moves_to_another_store_under_the_code_it_is_given_there() {
    let (from, to, _dir) = stores();
    from.record_timeline(
        "abcd",
        &entry(
            10,
            json!([{"op":"add","id":"goal","title":"Move along"},{"op":"add","id":"step","parent":"goal","title":"Carry"}]),
        ),
    )
    .unwrap();
    from.record_timeline(
        "abcd",
        &entry(
            20,
            json!([{"op":"update","id":"step","status":"completed"}]),
        ),
    )
    .unwrap();
    from.record_timeline(
        "efgh",
        &entry(30, json!([{"op":"add","id":"other","title":"Stays"}])),
    )
    .unwrap();
    let trees = from.timeline("abcd").unwrap().trees();
    let entries = from.timeline_entries("abcd").unwrap();

    from.move_timeline(&to, "abcd", "wxyz", true).unwrap();

    assert_eq!(to.timeline("wxyz").unwrap().trees(), trees);
    assert_eq!(to.timeline_entries("wxyz").unwrap(), entries);
    assert!(from.timeline("abcd").unwrap().trees().is_empty());
    assert!(from.timeline_entries("abcd").unwrap().is_empty());
    assert_eq!(from.timeline("efgh").unwrap().trees().len(), 1);
    assert!(to.knows("wxyz").unwrap());
}

#[test]
fn moving_a_timeline_again_after_it_was_carried_changes_nothing() {
    let (from, to, _dir) = stores();
    from.record_timeline(
        "abcd",
        &entry(10, json!([{"op":"add","id":"goal","title":"Once"}])),
    )
    .unwrap();
    from.move_timeline(&to, "abcd", "abcd", true).unwrap();

    from.move_timeline(&to, "abcd", "abcd", true).unwrap();

    assert_eq!(to.timeline_entries("abcd").unwrap().len(), 1);
    assert_eq!(to.timeline("abcd").unwrap().trees().len(), 1);
}

#[test]
fn a_timeline_moved_where_an_older_one_of_its_conversation_is_kept_takes_its_place() {
    let (from, to, _dir) = stores();
    to.record_timeline(
        "abcd",
        &entry(5, json!([{"op":"add","id":"old","title":"Before it left"}])),
    )
    .unwrap();
    from.record_timeline(
        "abcd",
        &entry(
            10,
            json!([{"op":"add","id":"new","title":"Since it came back"}]),
        ),
    )
    .unwrap();
    let trees = from.timeline("abcd").unwrap().trees();

    from.move_timeline(&to, "abcd", "abcd", true).unwrap();

    assert_eq!(to.timeline("abcd").unwrap().trees(), trees);
    assert_eq!(to.timeline_entries("abcd").unwrap().len(), 2);
    assert!(from.timeline_entries("abcd").unwrap().is_empty());
}

#[test]
fn a_timeline_carried_before_its_copy_was_taken_away_is_not_carried_twice() {
    let (from, to, _dir) = stores();
    from.record_timeline(
        "abcd",
        &entry(10, json!([{"op":"add","id":"goal","title":"Once"}])),
    )
    .unwrap();
    let kept = from.timeline_entries("abcd").unwrap();
    for one in &kept {
        to.record_timeline("abcd", one).unwrap();
    }

    from.move_timeline(&to, "abcd", "abcd", true).unwrap();

    assert_eq!(to.timeline_entries("abcd").unwrap().len(), 1);
}

#[test]
fn a_store_knows_a_code_that_any_of_its_correspondence_or_timelines_names() {
    let (from, to, _dir) = stores();
    assert!(!from.knows("abcd").unwrap());
    from.append(draft("one", "abcd", "efgh")).unwrap();
    to.record_timeline(
        "wxyz",
        &entry(10, json!([{"op":"add","id":"goal","title":"Here"}])),
    )
    .unwrap();

    assert!(from.knows("abcd").unwrap());
    assert!(from.knows("efgh").unwrap());
    assert!(to.knows("wxyz").unwrap());
    assert!(!to.knows("abcd").unwrap());
}

#[test]
fn what_waits_for_a_departed_conversation_fails_or_is_declined_with_why() {
    let (from, _to, _dir) = stores();
    let waiting = from.append(draft("waiting", "efgh", "abcd")).unwrap();
    let elsewhere = from.append(draft("elsewhere", "abcd", "efgh")).unwrap();
    from.propose_relay("alone", &party("efgh"), &[party("abcd")], "Only to it", 10)
        .unwrap();
    from.propose_relay(
        "shared",
        &party("efgh"),
        &[party("abcd"), party("ijkm")],
        "To it and another",
        10,
    )
    .unwrap();

    from.settle_departed("abcd", 50, "it moved to the environment Work")
        .unwrap();

    assert_eq!(
        from.message(&waiting.draft.id).unwrap().unwrap().delivery,
        Delivery::Failed {
            host: "adroit".into(),
            at: 50,
            reason: "it moved to the environment Work".into()
        }
    );
    assert_eq!(
        from.message(&elsewhere.draft.id).unwrap().unwrap().delivery,
        Delivery::Pending
    );
    assert_eq!(
        from.relay("alone").unwrap().unwrap().decision,
        Decision::Declined { at: 50 }
    );
    assert_eq!(
        from.relay("shared").unwrap().unwrap().decision,
        Decision::Pending
    );
}

#[test]
fn a_message_being_handed_over_is_told_apart_from_one_that_waits() {
    let (from, _to, _dir) = stores();
    from.append(draft("one", "efgh", "abcd")).unwrap();
    assert!(!from.delivering_to("abcd").unwrap());

    from.begin("one", "host-abcd", 20).unwrap();

    assert!(from.delivering_to("abcd").unwrap());
    assert!(!from.delivering_to("efgh").unwrap());
}

#[test]
fn a_timeline_moved_where_its_conversation_went_on_later_leaves_the_later_one() {
    let (from, to, _dir) = stores();
    from.record_timeline(
        "abcd",
        &entry(
            5,
            json!([{"op":"add","id":"old","title":"Before it went on"}]),
        ),
    )
    .unwrap();
    to.record_timeline(
        "abcd",
        &entry(
            10,
            json!([{"op":"add","id":"new","title":"Where it went on"}]),
        ),
    )
    .unwrap();
    let trees = to.timeline("abcd").unwrap().trees();

    from.move_timeline(&to, "abcd", "abcd", false).unwrap();

    assert_eq!(to.timeline("abcd").unwrap().trees(), trees);
    assert_eq!(to.timeline_entries("abcd").unwrap().len(), 1);
    assert!(from.timeline_entries("abcd").unwrap().is_empty());
}
