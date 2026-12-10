use super::*;
use adroit_protocol::delegation::imported::Content;
use serde_json::json;

fn source(path: &Path) {
    let db = Connection::open(path).unwrap();
    db.execute_batch("PRAGMA user_version=12;
        CREATE TABLE sessions(id TEXT PRIMARY KEY,parent TEXT,agent TEXT,name TEXT,cwd TEXT,code TEXT,started_ms INTEGER,token TEXT,launch TEXT);
        CREATE TABLE messages(seq INTEGER PRIMARY KEY,id TEXT,sender TEXT,outside TEXT,recipient TEXT,kind TEXT,body TEXT,sent_ms INTEGER,delivered INTEGER,delivered_ms INTEGER);
        CREATE TABLE relays(id TEXT PRIMARY KEY,proposer TEXT,recipients TEXT,body TEXT,proposed_ms INTEGER,decision TEXT,decided_ms INTEGER);
        CREATE TABLE timeline(seq INTEGER PRIMARY KEY,code TEXT,at_ms INTEGER,ops TEXT);
        CREATE TABLE requesters(sender TEXT,recipient TEXT,taken_up INTEGER);
        INSERT INTO sessions VALUES('old-a',NULL,'claude','Old sender','/old/a','ab23',10,'SECRET-LEGACY-TOKEN','SECRET-LEGACY-LAUNCH');
        INSERT INTO sessions VALUES('old-b','old-a','codex','Old recipient','/old/b','cd45',11,'SECRET-LEGACY-TOKEN','SECRET-LEGACY-LAUNCH');
        INSERT INTO messages VALUES(1,'message-1','old-a',NULL,'old-b','request','Investigate 日本語',12,0,NULL);
        INSERT INTO messages VALUES(2,'message-2',NULL,'outside-reader','old-b','message','Recorded reply',13,1,14);
        INSERT INTO relays VALUES('relay-1','old-a','[\"cd45\"]','User words',15,NULL,NULL);
        INSERT INTO requesters VALUES('ab23','cd45',1);").unwrap();
    db.execute("INSERT INTO timeline VALUES(1,'cd45',16,?1)",[json!([{"op":"add","id":"old-task","title":"Investigate","weight":2.5,"description":"Retained plan","note":"Past result"}]).to_string()]).unwrap();
}

fn plan() -> Plan {
    Plan {
        source: "old-adroit".into(),
        conversations: BTreeMap::from([
            ("ab23".into(), "pq67".into()),
            ("cd45".into(), "rs89".into()),
        ]),
    }
}

#[test]
fn a_source_with_a_live_wal_is_refused_without_changing_its_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.sqlite3");
    source(&path);
    let live = Connection::open(&path).unwrap();
    live.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE sessions SET name='Updated sender' WHERE id='old-a';").unwrap();
    let wal = dir.path().join("old.sqlite3-wal");
    let shm = dir.path().join("old.sqlite3-shm");
    let before = [
        std::fs::read(&path).unwrap(),
        std::fs::read(&wal).unwrap(),
        std::fs::read(&shm).unwrap(),
    ];
    let store = Store::open(&dir.path().join("new")).unwrap();
    let error = store.import_legacy(&path, &plan()).unwrap_err();
    assert!(error.to_string().contains("checkpointed"), "{error}");
    assert!(!store.has_imported("rs89").unwrap());
    assert_eq!(
        before,
        [
            std::fs::read(&path).unwrap(),
            std::fs::read(&wal).unwrap(),
            std::fs::read(&shm).unwrap()
        ]
    );
}

#[test]
fn imported_history_never_becomes_active_work_or_authorization() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old #?% 日本語.sqlite3");
    source(&path);
    let before = std::fs::read(&path).unwrap();
    let store = Store::open(&dir.path().join("new")).unwrap();
    let report = store.import_legacy(&path, &plan()).unwrap();
    assert_eq!(
        report,
        Report {
            inserted: 6,
            existing: 0,
            skipped: 0
        }
    );
    let entries = store.imported_page("rs89", 0, 100).unwrap();
    assert_eq!(entries.len(), 6);
    assert_eq!(store.imported_page("pq67", 0, 100).unwrap().len(), 4);
    let recorded = serde_json::to_string(&entries).unwrap();
    assert!(recorded.contains("Investigate 日本語"));
    assert!(recorded.contains("outside-reader"));
    assert!(recorded.contains("Retained plan"));
    assert!(!recorded.contains("SECRET-LEGACY"));
    assert!(entries.iter().any(|entry| matches!(
        &entry.content,
        Content::Message {
            delivered: false,
            ..
        }
    )));
    assert!(
        entries
            .iter()
            .any(|entry| matches!(&entry.content, Content::Relay { decision: None, .. }))
    );
    assert!(entries.iter().any(|entry| matches!(
        &entry.content,
        Content::Grant { allowed: true, .. }
    ) && entry.at.is_none()));
    assert!(store.messages_of("rs89").unwrap().is_empty());
    assert!(store.pending("rs89").unwrap().is_empty());
    assert_eq!(store.pending_relay_count().unwrap(), 0);
    assert!(!store.takes_requests("pq67", "rs89").unwrap());
    assert!(store.opened_by("rs89").unwrap().is_none());
    assert!(store.timeline("rs89").unwrap().trees().is_empty());
    assert!(store.timeline_entries("rs89").unwrap().is_empty());
    assert_eq!(std::fs::read(path).unwrap(), before);
}

#[test]
fn unchanged_imports_are_idempotent_and_conflicts_roll_back_every_new_record() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.sqlite3");
    source(&path);
    let store = Store::open(&dir.path().join("new")).unwrap();
    store.import_legacy(&path, &plan()).unwrap();
    let before = store.imported_page("rs89", 0, 100).unwrap();
    assert_eq!(
        store.import_legacy(&path, &plan()).unwrap(),
        Report {
            inserted: 0,
            existing: 6,
            skipped: 0
        }
    );
    assert_eq!(store.imported_page("rs89", 0, 100).unwrap(), before);
    let mut changed = plan();
    changed.conversations.insert("cd45".into(), "zz99".into());
    assert!(store.import_legacy(&path, &changed).is_err());
    assert!(store.imported_page("zz99", 0, 100).unwrap().is_empty());
    let db = Connection::open(&path).unwrap();
    db.execute_batch("INSERT INTO messages VALUES(0,'new-message','old-a',NULL,'old-b','message','Must roll back',5,0,NULL); UPDATE messages SET body='Changed old words' WHERE id='message-2';").unwrap();
    drop(db);
    assert!(store.import_legacy(&path, &plan()).is_err());
    assert_eq!(store.imported_page("rs89", 0, 100).unwrap(), before);
}

#[test]
fn unknown_sources_and_mappings_are_refused_without_partial_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.sqlite3");
    source(&path);
    let store = Store::open(&dir.path().join("new")).unwrap();
    let mut unknown = plan();
    unknown
        .conversations
        .insert("unknown-code".into(), "zz99".into());
    assert!(store.import_legacy(&path, &unknown).is_err());
    let db = Connection::open(&path).unwrap();
    db.pragma_update(None, "user_version", 13).unwrap();
    drop(db);
    assert!(store.import_legacy(&path, &plan()).is_err());
    assert!(store.imported_page("rs89", 0, 100).unwrap().is_empty());
}
