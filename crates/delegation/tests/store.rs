use adroit_delegation::{Delivery, Draft, Party, Store};

fn party(code: &str, host: &str) -> Party {
    Party {
        code: code.into(),
        session: host.into(),
        name: Some(format!("Work {code}")),
        cwd: format!("/work/{code}"),
    }
}

fn draft(id: &str, sender: &str, recipient: &str) -> Draft {
    Draft {
        relay: None,
        kind: adroit_protocol::delegation::Kind::Message,
        id: id.into(),
        sender: party(sender, "old-sender"),
        recipient: party(recipient, "old-recipient"),
        body: format!("Message {id} 日本語"),
        at: 10,
    }
}

#[test]
fn both_conversations_read_the_same_durable_message_after_their_hosts_are_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let expected = {
        let store = Store::open(dir.path()).unwrap();
        let one = store.append(draft("one", "abcd", "efgh")).unwrap();
        let two = store.append(draft("two", "efgh", "abcd")).unwrap();
        assert!(one.sequence < two.sequence);
        vec![one, two]
    };
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.messages_of("abcd").unwrap(), expected);
    assert_eq!(store.messages_of("efgh").unwrap(), expected);
    assert!(store.messages_of("other").unwrap().is_empty());
    assert_eq!(store.pending("efgh").unwrap(), vec![expected[0].clone()]);
}

#[test]
fn retrying_a_message_preserves_its_first_sender_snapshot_and_never_changes_its_body() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let first = store.append(draft("one", "abcd", "efgh")).unwrap();
    let mut retry = draft("one", "abcd", "efgh");
    retry.sender.session = "replacement-host".into();
    retry.sender.name = Some("Renamed since sending".into());
    retry.at = 100;
    assert_eq!(store.append(retry.clone()).unwrap(), first);
    retry.body = "Another instruction".into();
    assert!(store.append(retry).is_err());
    assert_eq!(store.messages_of("abcd").unwrap(), vec![first]);
}

#[test]
fn unresolved_delivery_survives_reopening_and_cannot_be_completed_by_another_host() {
    let dir = tempfile::tempdir().unwrap();
    {
        let store = Store::open(dir.path()).unwrap();
        store.append(draft("one", "abcd", "efgh")).unwrap();
        store.begin("one", "host-one", 20).unwrap();
    }
    let store = Store::open(dir.path()).unwrap();
    assert!(
        store.pending("efgh").unwrap().is_empty(),
        "never automatically resend unresolved work"
    );
    assert!(
        store
            .accept("one", "other-host", 30, Some("native-one"))
            .is_err()
    );
    store.uncertain("one", "host-one", 30).unwrap();
    assert_eq!(
        store.messages_of("efgh").unwrap()[0].delivery,
        Delivery::Uncertain {
            host: "host-one".into(),
            at: 30
        }
    );
    assert!(
        store
            .accept("one", "host-one", 40, Some("native-one"))
            .is_err()
    );
}

#[test]
fn insertion_receipt_is_retained_and_an_old_failure_cannot_overwrite_it() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.append(draft("one", "abcd", "efgh")).unwrap();
    assert!(
        store
            .accept("one", "host-one", 10, Some("native-one"))
            .is_err()
    );
    store.begin("one", "host-one", 20).unwrap();
    let accepted = store
        .accept("one", "host-one", 30, Some("native-one"))
        .unwrap();
    assert_eq!(
        store
            .accept("one", "host-one", 40, Some("native-one"))
            .unwrap(),
        accepted
    );
    assert!(store.fail("one", "host-one", 50, "old failure").is_err());
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.messages_of("abcd").unwrap(), vec![accepted]);
}

#[test]
fn invalid_or_self_addressed_messages_leave_existing_correspondence_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let valid = store.append(draft("one", "abcd", "efgh")).unwrap();
    for invalid in [
        draft("same", "abcd", "abcd"),
        Draft {
            relay: None,
            kind: adroit_protocol::delegation::Kind::Message,
            body: " ".into(),
            ..draft("empty", "abcd", "efgh")
        },
        Draft {
            relay: None,
            kind: adroit_protocol::delegation::Kind::Message,
            id: "".into(),
            ..draft("id", "abcd", "efgh")
        },
    ] {
        assert!(store.append(invalid).is_err());
    }
    assert_eq!(store.messages_of("abcd").unwrap(), vec![valid]);
}

#[test]
fn an_empty_host_cannot_claim_work_that_no_process_could_resolve() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let message = store.append(draft("one", "abcd", "efgh")).unwrap();
    assert!(store.begin("one", "", 20).is_err());
    assert_eq!(store.pending("efgh").unwrap(), vec![message]);
}

#[test]
fn independent_connections_can_initialize_together_but_only_one_host_claims_a_message() {
    let dir = tempfile::tempdir().unwrap();
    let start = std::sync::Arc::new(std::sync::Barrier::new(8));
    let opened: Vec<_> = (0..8)
        .map(|_| {
            let start = start.clone();
            let path = dir.path().to_path_buf();
            std::thread::spawn(move || {
                start.wait();
                Store::open(&path)
            })
        })
        .collect();
    let stores: Vec<_> = opened
        .into_iter()
        .map(|thread| thread.join().unwrap().unwrap())
        .collect();
    stores[0].append(draft("one", "abcd", "efgh")).unwrap();
    let start = std::sync::Arc::new(std::sync::Barrier::new(8));
    let claims: Vec<_> = stores
        .into_iter()
        .enumerate()
        .map(|(n, store)| {
            let start = start.clone();
            std::thread::spawn(move || {
                start.wait();
                store.begin("one", &format!("host-{n}"), 20)
            })
        })
        .collect();
    assert_eq!(
        claims
            .into_iter()
            .map(|thread| thread.join().unwrap())
            .filter(Result::is_ok)
            .count(),
        1
    );
}

#[test]
fn simultaneous_first_openers_finish_initialization_in_wal_mode() {
    for attempt in 0..16 {
        let dir = tempfile::tempdir().unwrap();
        let start = std::sync::Arc::new(std::sync::Barrier::new(8));
        let opened: Vec<_> = (0..8)
            .map(|_| {
                let start = start.clone();
                let path = dir.path().to_path_buf();
                std::thread::spawn(move || {
                    start.wait();
                    Store::open(&path)
                })
            })
            .collect();
        let stores: Vec<_> = opened
            .into_iter()
            .map(|thread| {
                thread
                    .join()
                    .unwrap()
                    .unwrap_or_else(|error| panic!("initialization batch {attempt}: {error}"))
            })
            .collect();
        let connection =
            rusqlite::Connection::open(dir.path().join("correspondence.sqlite3")).unwrap();
        let mode: String = connection
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        drop(stores);
    }
}

#[test]
fn a_newer_database_is_refused_without_rewriting_its_contents() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("correspondence.sqlite3");
    let connection = rusqlite::Connection::open(&path).unwrap();
    connection.execute_batch("PRAGMA application_id=0x41444c47; PRAGMA user_version=999; CREATE TABLE future(data TEXT); INSERT INTO future VALUES ('keep this');").unwrap();
    drop(connection);
    let before = std::fs::read(&path).unwrap();
    assert!(Store::open(dir.path()).is_err());
    assert_eq!(std::fs::read(path).unwrap(), before);
}

#[test]
fn unresolved_messages_cannot_be_overtaken_but_other_inboxes_can_progress() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.append(draft("one", "abcd", "efgh")).unwrap();
    store.append(draft("two", "abcd", "efgh")).unwrap();
    store.append(draft("other", "abcd", "ijkl")).unwrap();
    assert!(store.begin("two", "host", 20).is_err());
    store.begin("other", "other-host", 20).unwrap();
    store.begin("one", "host", 20).unwrap();
    assert!(store.begin("two", "host", 21).is_err());
    store.uncertain("one", "host", 22).unwrap();
    assert!(store.begin("two", "host", 23).is_err());
}

#[test]
fn replacing_an_inbox_preserves_unproven_work_instead_of_delivering_it_twice() {
    use adroit_delegation::Inbox;
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.append(draft("one", "abcd", "efgh")).unwrap();
    store.append(draft("two", "abcd", "efgh")).unwrap();
    {
        let inbox = Inbox::open(dir.path(), "efgh", "host-one", 20).unwrap();
        assert!(Inbox::open(dir.path(), "efgh", "host-two", 21).is_err());
        assert_eq!(inbox.next().unwrap().unwrap().draft.id, "one");
        inbox.begin("one", 22).unwrap();
    }
    let inbox = Inbox::open(dir.path(), "efgh", "host-two", 30).unwrap();
    let one = inbox.next().unwrap().unwrap();
    assert_eq!(one.draft.id, "one");
    assert_eq!(
        one.delivery,
        Delivery::Uncertain {
            host: "host-one".into(),
            at: 30
        }
    );
    assert!(inbox.begin("one", 31).is_err());
    assert!(inbox.begin("two", 31).is_err());
    assert_eq!(store.pending("efgh").unwrap().len(), 1);
}

#[test]
fn an_inbox_can_only_claim_its_own_messages_and_releases_terminal_work_in_order() {
    use adroit_delegation::Inbox;
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.append(draft("one", "abcd", "efgh")).unwrap();
    store.append(draft("two", "abcd", "efgh")).unwrap();
    store.append(draft("foreign", "abcd", "ijkl")).unwrap();
    let inbox = Inbox::open(dir.path(), "efgh", "host", 20).unwrap();
    assert!(inbox.begin("foreign", 21).is_err());
    inbox.begin("one", 22).unwrap();
    inbox.accept("one", 23, Some("native-one")).unwrap();
    assert_eq!(inbox.next().unwrap().unwrap().draft.id, "two");
    inbox.begin("two", 24).unwrap();
    inbox.fail("two", 25, "agent refused").unwrap();
    assert!(inbox.next().unwrap().is_none());
    assert!(matches!(
        store.message("foreign").unwrap().unwrap().delivery,
        Delivery::Pending
    ));
    assert!(Inbox::open(dir.path(), "../elsewhere", "host", 30).is_err());
}

#[test]
fn correspondence_pages_use_the_shared_sequence_without_skipping_reverse_messages() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let one = store.append(draft("one", "abcd", "efgh")).unwrap();
    let two = store.append(draft("two", "efgh", "abcd")).unwrap();
    store.append(draft("unrelated", "ijkl", "mnop")).unwrap();
    assert_eq!(store.page("abcd", 0, 1).unwrap(), vec![one.clone()]);
    assert_eq!(
        store.page("abcd", one.sequence, 1).unwrap(),
        vec![two.clone()]
    );
    assert!(store.page("abcd", two.sequence, 1).unwrap().is_empty());
}
