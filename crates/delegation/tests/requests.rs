use adroit_delegation::{Draft, Party, Store};
use serde_json::json;

fn party(code: &str) -> Party {
    Party {
        code: code.into(),
        session: format!("host-{code}"),
        name: Some(format!("Work {code}")),
        cwd: format!("/work/{code}"),
    }
}
fn request(id: &str, sender: &str, recipient: &str) -> Draft {
    serde_json::from_value(json!({"id":id,"sender":party(sender),"recipient":party(recipient),"body":"Please verify the change","at":10,"kind":"request"})).unwrap()
}

#[test]
fn only_the_opener_may_request_work_by_default_and_permissions_do_not_propagate() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.remember_opener("child", &party("parent")).unwrap();
    store.remember_opener("sibling", &party("parent")).unwrap();
    assert!(store.takes_requests("parent", "child").unwrap());
    assert!(!store.takes_requests("child", "parent").unwrap());
    assert!(!store.takes_requests("child", "sibling").unwrap());
    store.grant(&party("child"), "parent", Some(true)).unwrap();
    assert!(store.takes_requests("child", "parent").unwrap());
    assert!(!store.takes_requests("child", "sibling").unwrap());
    assert!(store.remember_opener("child", &party("pretender")).is_err());
    assert_eq!(store.opened_by("child").unwrap(), Some(party("parent")));
}

#[test]
fn explicit_pair_choices_override_the_opener_and_survive_replaced_hosts() {
    let dir = tempfile::tempdir().unwrap();
    {
        let store = Store::open(dir.path()).unwrap();
        store.remember_opener("child", &party("parent")).unwrap();
        store.grant(&party("parent"), "child", Some(false)).unwrap();
        store.grant(&party("sibling"), "child", Some(true)).unwrap();
    }
    let store = Store::open(dir.path()).unwrap();
    assert!(!store.takes_requests("parent", "child").unwrap());
    assert!(store.takes_requests("sibling", "child").unwrap());
    let mut resumed = party("parent");
    resumed.session = "replacement-host".into();
    resumed.name = Some("Renamed parent".into());
    store.remember_opener("child", &resumed).unwrap();
    assert_eq!(store.opened_by("child").unwrap(), Some(party("parent")));
    store.grant(&resumed, "child", None).unwrap();
    assert!(store.takes_requests("parent", "child").unwrap());
}

#[test]
fn revocation_before_handover_changes_the_request_but_later_choices_do_not_rewrite_its_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store
        .grant(&party("sender"), "recipient", Some(true))
        .unwrap();
    store.append(request("one", "sender", "recipient")).unwrap();
    store
        .grant(&party("sender"), "recipient", Some(false))
        .unwrap();
    let sending = store.begin_with_policy("one", "host", 20, true).unwrap();
    assert_eq!(
        serde_json::to_value(sending).unwrap()["handling"],
        "information"
    );
    store
        .grant(&party("sender"), "recipient", Some(true))
        .unwrap();
    let accepted = store.accept("one", "host", 30, Some("native-one")).unwrap();
    assert_eq!(
        serde_json::to_value(accepted).unwrap()["handling"],
        "information"
    );
    store.append(request("two", "sender", "recipient")).unwrap();
    let sending = store.begin_with_policy("two", "host", 40, true).unwrap();
    assert_eq!(serde_json::to_value(sending).unwrap()["handling"], "work");
}

#[test]
fn disabled_requests_are_information_even_when_the_sender_has_a_work_grant() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.remember_opener("child", &party("parent")).unwrap();
    store.append(request("one", "parent", "child")).unwrap();
    let sending = store.begin_with_policy("one", "host", 20, false).unwrap();
    assert_eq!(
        serde_json::to_value(sending).unwrap()["handling"],
        "information"
    );
    store.accept("one", "host", 30, Some("native")).unwrap();
    let mut different = request("one", "parent", "child");
    let mut value = serde_json::to_value(&different).unwrap();
    value["kind"] = json!("message");
    different = serde_json::from_value(value).unwrap();
    assert!(
        store.append(different).is_err(),
        "a retry cannot change information into an instruction"
    );
}

#[test]
fn requesters_include_the_opener_prior_requests_and_explicit_choices_without_duplicate_senders() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.remember_opener("child", &party("parent")).unwrap();
    store.append(request("one", "sibling", "child")).unwrap();
    store.append(request("two", "sibling", "child")).unwrap();
    store.grant(&party("another"), "child", Some(true)).unwrap();
    let requesters = store.requesters("child").unwrap();
    assert_eq!(requesters.len(), 3);
    assert_eq!(requesters[0].sender.code, "parent");
    assert!(requesters[0].allowed);
    assert!(
        requesters
            .iter()
            .any(|requester| requester.sender.code == "sibling" && !requester.allowed)
    );
    assert!(
        requesters
            .iter()
            .any(|requester| requester.sender.code == "another" && requester.allowed)
    );
}

#[test]
fn upgrading_a_timeline_database_preserves_messages_and_their_legacy_kind() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("correspondence.sqlite3");
    let connection = rusqlite::Connection::open(&path).unwrap();
    connection.execute_batch("PRAGMA application_id=1094995015; PRAGMA user_version=2;
        CREATE TABLE messages(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE,sender TEXT,recipient TEXT,message TEXT,delivery TEXT,state TEXT GENERATED ALWAYS AS (json_extract(delivery, '$.state')) STORED);
        CREATE TABLE timelines(code TEXT PRIMARY KEY,state TEXT NOT NULL);
        CREATE TABLE timeline_journal(sequence INTEGER PRIMARY KEY AUTOINCREMENT,code TEXT NOT NULL,entry TEXT NOT NULL);").unwrap();
    let mut legacy = serde_json::to_value(request("legacy", "a", "b")).unwrap();
    legacy.as_object_mut().unwrap().remove("kind");
    connection.execute("INSERT INTO messages(id,sender,recipient,message,delivery) VALUES ('legacy','a','b',?1,'{\"state\":\"pending\"}')", [legacy.to_string()]).unwrap();
    drop(connection);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(
        store.message("legacy").unwrap().unwrap().draft.kind,
        adroit_delegation::Kind::Message
    );
    assert!(store.timeline("a").unwrap().trees().is_empty());
    assert_eq!(
        store.begin("legacy", "host", 20).unwrap().handling,
        Some(adroit_delegation::Handling::Message)
    );
}
