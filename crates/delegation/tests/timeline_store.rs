use adroit_delegation::Store;
use adroit_protocol::timeline::Entry;
use serde_json::json;

fn entry(at: u64, ops: serde_json::Value) -> Entry {
    serde_json::from_value(json!({"at_ms":at,"ops":ops})).unwrap()
}

#[test]
fn a_conversation_keeps_its_task_history_when_its_host_and_store_connection_are_replaced() {
    let dir = tempfile::tempdir().unwrap();
    {
        let store = Store::open(dir.path()).unwrap();
        store
            .record_timeline(
                "abcd",
                &entry(
                    10,
                    json!([
                        {"op":"add","id":"goal","title":"Retain this plan"},
                        {"op":"add","id":"step","parent":"goal","title":"Implement"}
                    ]),
                ),
            )
            .unwrap();
        store
            .record_timeline(
                "abcd",
                &entry(
                    20,
                    json!([{"op":"update","id":"step","status":"completed","note":"Verified"}]),
                ),
            )
            .unwrap();
        store
            .record_timeline(
                "abcd",
                &entry(
                    50,
                    json!([{"op":"update","id":"goal","note":"Result recorded later"}]),
                ),
            )
            .unwrap();
    }
    let store = Store::open(dir.path()).unwrap();
    let trees = store.timeline("abcd").unwrap().trees();
    assert_eq!(trees[0].progress.completed, 1.0);
    assert_eq!(trees[0].ended_ms, Some(20));
    assert_eq!(
        trees[0].children[0].history.last().unwrap().note.as_deref(),
        Some("Verified")
    );
    assert!(store.timeline("efgh").unwrap().trees().is_empty());
}

#[test]
fn an_entirely_refused_call_leaves_both_the_plan_and_its_journal_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let report = store
        .record_timeline(
            "abcd",
            &entry(
                10,
                json!([
                    {"op":"add","id":"orphan","parent":"absent","title":"No parent"},
                    {"op":"add","id":"goal","title":"Goal"}
                ]),
            ),
        )
        .unwrap();
    assert_eq!(report.refused.len(), 1);
    let before = store.timeline("abcd").unwrap().trees();
    assert!(
        store
            .record_timeline("abcd", &entry(20, json!([{"op":"remove","id":"absent"}])))
            .is_err()
    );
    assert!(
        store
            .record_timeline("abcd", &entry(30, json!([])))
            .is_err()
    );
    assert_eq!(store.timeline("abcd").unwrap().trees(), before);
    assert_eq!(store.timeline_entries("abcd").unwrap().len(), 1);
}

#[test]
fn independent_connections_serialize_timeline_changes_instead_of_losing_a_valid_neighbor() {
    let dir = tempfile::tempdir().unwrap();
    let start = std::sync::Arc::new(std::sync::Barrier::new(8));
    let threads: Vec<_> = (0..8).map(|number| {
        let store = Store::open(dir.path()).unwrap();
        let start = start.clone();
        std::thread::spawn(move || {
            start.wait();
            store.record_timeline("abcd", &entry(number, json!([{"op":"add","id":format!("task-{number}"),"title":"An independent task"}]))).unwrap();
        })
    }).collect();
    for thread in threads {
        thread.join().unwrap();
    }
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.timeline("abcd").unwrap().trees().len(), 8);
    assert_eq!(store.timeline_entries("abcd").unwrap().len(), 8);
}

#[test]
fn migrating_a_message_only_database_keeps_existing_rows_and_starts_with_an_empty_timeline() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("correspondence.sqlite3");
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection.execute_batch("PRAGMA application_id=0x41444c47; PRAGMA user_version=1;
            CREATE TABLE messages(sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,sender TEXT NOT NULL,recipient TEXT NOT NULL,message TEXT NOT NULL,delivery TEXT NOT NULL,state TEXT GENERATED ALWAYS AS(json_extract(delivery,'$.state')) STORED);").unwrap();
        let draft = json!({"id":"retained","sender":{"code":"abcd","session":"old","name":null,"cwd":"/work"},"recipient":{"code":"efgh","session":"peer","name":null,"cwd":"/peer"},"body":"Keep this message","at":1});
        connection.execute("INSERT INTO messages(id,sender,recipient,message,delivery) VALUES ('retained','abcd','efgh',?1,'{\"state\":\"pending\"}')", [draft.to_string()]).unwrap();
    }
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(
        store.messages_of("abcd").unwrap()[0].draft.body,
        "Keep this message"
    );
    assert!(store.timeline("abcd").unwrap().trees().is_empty());
    store
        .record_timeline(
            "abcd",
            &entry(10, json!([{"op":"add","id":"goal","title":"A new plan"}])),
        )
        .unwrap();
    assert_eq!(store.timeline("abcd").unwrap().trees().len(), 1);
}
