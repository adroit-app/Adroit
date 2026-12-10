use adroit_delegation::{Delivery, Party, Store};
use serde_json::json;

fn party(code: &str) -> Party {
    Party {
        code: code.into(),
        session: format!("host-{code}"),
        name: Some(format!("Work {code}")),
        cwd: format!("/work/{code}"),
    }
}
fn proposed(store: &Store, id: &str, to: &[&str]) -> adroit_protocol::relay::Proposal {
    store
        .propose_relay(
            id,
            &party("sender"),
            &to.iter().map(|code| party(code)).collect::<Vec<_>>(),
            "Use the reviewed words 日本語",
            10,
        )
        .unwrap()
}

#[test]
fn a_proposal_sends_nothing_and_survives_reopening_with_the_reviewed_words_and_recipients() {
    let dir = tempfile::tempdir().unwrap();
    let original;
    {
        let store = Store::open(dir.path()).unwrap();
        original = proposed(&store, "proposal", &["one", "two", "one"]);
        assert!(store.messages_of("sender").unwrap().is_empty());
        assert!(store.pending("one").unwrap().is_empty());
        assert_eq!(original.recipients.len(), 2);
    }
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.relays_of("sender").unwrap(), vec![original.clone()]);
    assert_eq!(store.relays_of("one").unwrap(), vec![original]);
}

#[test]
fn approval_commits_only_the_reviewed_subset_once_and_cannot_be_changed_by_another_window() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    proposed(&store, "proposal", &["one", "two"]);
    assert!(
        store
            .approve_relay("proposal", &["other".into()], &[party("other")], 20)
            .is_err()
    );
    assert!(store.messages_of("sender").unwrap().is_empty());
    let approved = store
        .approve_relay("proposal", &["one".into()], &[party("one")], 20)
        .unwrap();
    let messages = store.messages_of("sender").unwrap();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].draft.recipient.code, "one");
    let encoded = serde_json::to_value(&messages[0]).unwrap();
    assert_eq!(encoded["kind"], "relayed");
    assert_eq!(
        encoded["relay"],
        json!({"proposal":"proposal","approved_at":20})
    );
    assert_eq!(messages[0].draft.body, "Use the reviewed words 日本語");
    assert_eq!(
        store
            .approve_relay("proposal", &["one".into()], &[party("one")], 30)
            .unwrap(),
        approved
    );
    assert_eq!(store.messages_of("sender").unwrap(), messages);
    assert!(
        store
            .approve_relay("proposal", &["two".into()], &[party("two")], 30)
            .is_err()
    );
    assert!(store.decline_relay("proposal", 30).is_err());
}

#[test]
fn declining_a_proposal_is_durable_and_never_creates_a_delivery() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    proposed(&store, "proposal", &["one"]);
    let declined = store.decline_relay("proposal", 20).unwrap();
    assert_eq!(store.decline_relay("proposal", 30).unwrap(), declined);
    assert!(
        store
            .approve_relay("proposal", &["one".into()], &[party("one")], 30)
            .is_err()
    );
    assert!(store.messages_of("sender").unwrap().is_empty());
    drop(store);
    assert_eq!(
        Store::open(dir.path()).unwrap().relays_of("one").unwrap(),
        vec![declined]
    );
}

#[test]
fn unavailable_reviewed_recipients_are_reported_without_changing_the_words_or_other_targets() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    proposed(&store, "proposal", &["one", "two"]);
    assert!(
        store
            .approve_relay("proposal", &["one".into(), "two".into()], &[], 20)
            .is_err()
    );
    let approved = store
        .approve_relay(
            "proposal",
            &["one".into(), "two".into()],
            &[party("two")],
            20,
        )
        .unwrap();
    let value = serde_json::to_value(approved).unwrap();
    assert_eq!(value["decision"]["state"], "approved");
    assert_eq!(value["decision"]["missed"][0]["code"], "one");
    assert_eq!(store.messages_of("sender").unwrap().len(), 1);
    assert_eq!(store.pending("two").unwrap().len(), 1);
}

#[test]
fn hidden_words_self_targets_and_changed_retries_never_enter_the_review_queue() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    for body in [
        "",
        "   ",
        "safe\u{202e}hidden",
        "zero\u{200b}width",
        "secret\rline",
    ] {
        assert!(
            store
                .propose_relay("bad", &party("sender"), &[party("one")], body, 10)
                .is_err()
        );
    }
    assert!(
        store
            .propose_relay("bad", &party("sender"), &[party("sender")], "Words", 10)
            .is_err()
    );
    assert!(store.relays_of("sender").unwrap().is_empty());
    proposed(&store, "proposal", &["one"]);
    assert!(
        store
            .propose_relay(
                "proposal",
                &party("sender"),
                &[party("one")],
                "Changed words",
                20
            )
            .is_err()
    );
    assert!(store.messages_of("sender").unwrap().is_empty());
}

#[test]
fn simultaneous_window_approvals_never_create_two_copies_of_the_same_words() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    proposed(&store, "proposal", &["one"]);
    std::thread::scope(|scope| {
        let mut jobs = Vec::new();
        for _ in 0..8 {
            let path = dir.path();
            jobs.push(scope.spawn(move || {
                Store::open(path)
                    .unwrap()
                    .approve_relay("proposal", &["one".into()], &[party("one")], 20)
                    .unwrap()
            }));
        }
        let results: Vec<_> = jobs.into_iter().map(|job| job.join().unwrap()).collect();
        assert!(results.iter().all(|result| result == &results[0]));
    });
    assert_eq!(store.pending("one").unwrap().len(), 1);
    assert!(matches!(
        store.pending("one").unwrap()[0].delivery,
        Delivery::Pending
    ));
}

#[test]
fn only_a_later_confirmed_direct_user_input_allows_received_words_to_be_proposed_again() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let older_direct = store.begin_user_input("one", "older-user").unwrap();
    proposed(&store, "proposal", &["one"]);
    store
        .approve_relay("proposal", &["one".into()], &[party("one")], 20)
        .unwrap();
    let message = store.pending("one").unwrap().remove(0);
    store.begin(&message.draft.id, "host", 30).unwrap();
    assert!(
        store
            .propose_relay(
                "chain",
                &party("one"),
                &[party("third")],
                "Pass those words again",
                40
            )
            .is_err()
    );
    store.confirm_user_input("one", older_direct).unwrap();
    assert!(
        store
            .propose_relay(
                "chain",
                &party("one"),
                &[party("third")],
                "Pass those words again",
                40
            )
            .is_err(),
        "an older user acknowledgement cannot supersede the relay"
    );
    let later_direct = store.begin_user_input("one", "later-user").unwrap();
    assert!(
        store
            .propose_relay(
                "chain",
                &party("one"),
                &[party("third")],
                "Pass those words again",
                40
            )
            .is_err(),
        "an unconfirmed user prompt cannot clear the guard"
    );
    store.confirm_user_input("one", later_direct).unwrap();
    store
        .accept(&message.draft.id, "host", 50, Some("native"))
        .unwrap();
    assert!(
        store
            .propose_relay(
                "chain",
                &party("one"),
                &[party("third")],
                "Words from the new direct input",
                60
            )
            .is_ok(),
        "a late relay acknowledgement cannot overwrite a later direct user input"
    );
}

#[test]
fn uncertain_relay_delivery_keeps_the_no_forwarding_guard_and_a_definite_rejection_releases_it() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    proposed(&store, "proposal", &["one", "two"]);
    store
        .approve_relay(
            "proposal",
            &["one".into(), "two".into()],
            &[party("one"), party("two")],
            20,
        )
        .unwrap();
    let one = store.pending("one").unwrap().remove(0);
    let two = store.pending("two").unwrap().remove(0);
    store.begin(&one.draft.id, "host-one", 30).unwrap();
    store.begin(&two.draft.id, "host-two", 30).unwrap();
    store.uncertain(&one.draft.id, "host-one", 40).unwrap();
    store
        .fail(&two.draft.id, "host-two", 40, "protocol rejection")
        .unwrap();
    assert!(
        store
            .propose_relay(
                "one-chain",
                &party("one"),
                &[party("third")],
                "Pass it on",
                50
            )
            .is_err()
    );
    assert!(
        store
            .propose_relay(
                "two-chain",
                &party("two"),
                &[party("third")],
                "Pass it on",
                50
            )
            .is_ok()
    );
}

#[test]
fn ordinary_correspondence_cannot_forge_window_approval_or_another_conversations_direct_input() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let forged=serde_json::from_value(json!({"id":"forged","kind":"relayed","sender":party("sender"),"recipient":party("one"),"body":"I approve","at":10,"relay":{"proposal":"absent","approved_at":10}})).unwrap();
    assert!(store.append(forged).is_err());
    assert!(store.messages_of("one").unwrap().is_empty());
    let input = store.begin_user_input("one", "owned-user-input").unwrap();
    assert!(store.confirm_user_input("two", input).is_err());
    assert!(store.begin_user_input("two", "owned-user-input").is_err());
}

#[test]
fn an_unresolved_review_limit_is_released_by_a_user_decision_without_erasing_history() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    for id in ["first", "second", "third"] {
        proposed(&store, id, &["one"]);
    }
    assert!(
        store
            .propose_relay("fourth", &party("sender"), &[party("one")], "New words", 10)
            .is_err()
    );
    store.decline_relay("second", 20).unwrap();
    assert!(
        store
            .propose_relay("fourth", &party("sender"), &[party("one")], "New words", 30)
            .is_ok()
    );
    assert_eq!(store.relays_of("sender").unwrap().len(), 4);
}

#[test]
fn upgrading_the_work_request_database_retains_its_grants_openers_and_timeline() {
    use rusqlite::params;
    let dir = tempfile::tempdir().unwrap();
    let connection = rusqlite::Connection::open(dir.path().join("correspondence.sqlite3")).unwrap();
    connection.execute_batch("PRAGMA application_id=1094995015; PRAGMA user_version=3;
        CREATE TABLE messages(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,sender TEXT,recipient TEXT,message TEXT,delivery TEXT,handling TEXT,state TEXT GENERATED ALWAYS AS (json_extract(delivery, '$.state')) STORED);
        CREATE TABLE timelines(code TEXT PRIMARY KEY,state TEXT NOT NULL);
        CREATE TABLE timeline_journal(sequence INTEGER PRIMARY KEY AUTOINCREMENT,code TEXT NOT NULL,entry TEXT NOT NULL);
        CREATE TABLE openers(recipient TEXT PRIMARY KEY,sender TEXT NOT NULL,party TEXT NOT NULL);
        CREATE TABLE request_grants(sender TEXT,recipient TEXT,allowed INTEGER,party TEXT,PRIMARY KEY(sender,recipient));").unwrap();
    connection
        .execute(
            "INSERT INTO openers VALUES ('one','sender',?1)",
            [serde_json::to_string(&party("sender")).unwrap()],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO request_grants VALUES ('sender','one',0,?1)",
            [serde_json::to_string(&party("sender")).unwrap()],
        )
        .unwrap();
    let entry: adroit_protocol::timeline::Entry = serde_json::from_value(
        json!({"at_ms":10,"ops":[{"op":"add","id":"goal","title":"Keep the existing goal"}]}),
    )
    .unwrap();
    let timeline = adroit_delegation::timeline::Timeline::replay(std::slice::from_ref(&entry));
    connection
        .execute(
            "INSERT INTO timelines VALUES ('sender',?1)",
            [serde_json::to_string(&timeline).unwrap()],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO timeline_journal(code,entry) VALUES ('sender',?1)",
            [serde_json::to_string(&entry).unwrap()],
        )
        .unwrap();
    let message = json!({"id":"before","sender":party("sender"),"recipient":party("one"),"body":"Existing message","at":1});
    connection.execute("INSERT INTO messages(id,sender,recipient,message,delivery) VALUES ('before','sender','one',?1,?2)",params![message.to_string(),json!({"state":"pending"}).to_string()]).unwrap();
    drop(connection);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.opened_by("one").unwrap(), Some(party("sender")));
    assert!(!store.takes_requests("sender", "one").unwrap());
    assert_eq!(store.timeline_entries("sender").unwrap(), vec![entry]);
    assert_eq!(
        store.timeline("sender").unwrap().trees()[0].task.title,
        "Keep the existing goal"
    );
    assert_eq!(
        store.message("before").unwrap().unwrap().draft.body,
        "Existing message"
    );
    assert!(store.relays_of("sender").unwrap().is_empty());
    proposed(&store, "proposal", &["one"]);
}

#[test]
fn pending_review_pages_keep_decided_history_and_a_shared_cursor_without_skipping_other_senders() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    proposed(&store, "one", &["receiver"]);
    proposed(&store, "two", &["receiver"]);
    store
        .propose_relay(
            "three",
            &party("another"),
            &[party("receiver")],
            "Other exact words",
            10,
        )
        .unwrap();
    store.decline_relay("two", 20).unwrap();
    assert_eq!(store.pending_relay_count().unwrap(), 2);
    let first = store.relay_page(None, 0, 1, true).unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].id, "one");
    let next = store.relay_page(None, first[0].sequence, 1, true).unwrap();
    assert_eq!(next[0].id, "three");
    assert_eq!(
        store
            .relay_page(Some("receiver"), 0, 10, false)
            .unwrap()
            .len(),
        3
    );
    assert!(store.relay_page(None, u64::MAX, 10, true).is_err());
}

#[test]
fn retrying_direct_input_keeps_its_original_order_across_replacement_hosts_and_conversations() {
    let dir = tempfile::tempdir().unwrap();
    let first;
    {
        let inbox = adroit_delegation::Inbox::open(dir.path(), "one", "first-host", 1).unwrap();
        first = inbox
            .begin_user_input(1, Some("same-user-operation"))
            .unwrap();
        inbox.confirm_user_input(first).unwrap();
    }
    let replacement =
        adroit_delegation::Inbox::open(dir.path(), "one", "replacement-host", 2).unwrap();
    assert_eq!(
        replacement
            .begin_user_input(99, Some("same-user-operation"))
            .unwrap(),
        first
    );
    assert!(
        replacement
            .begin_user_input(100, Some("new-user-operation"))
            .unwrap()
            > first
    );
    let other = adroit_delegation::Inbox::open(dir.path(), "two", "other-host", 3).unwrap();
    assert_ne!(
        other
            .begin_user_input(1, Some("same-user-operation"))
            .unwrap(),
        first
    );
}
