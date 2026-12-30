use adroit_delegation::{Draft, Handling, Kind, Party, Store};

fn party(code: &str) -> Party {
    Party {
        code: code.into(),
        session: format!("host-{code}"),
        name: Some(format!("Work {code}")),
        cwd: format!("/work/{code}"),
    }
}

fn draft(id: &str, kind: Kind, sender: &str, recipient: &str, body: &str) -> Draft {
    Draft {
        relay: None,
        kind,
        id: id.into(),
        sender: party(sender),
        recipient: party(recipient),
        body: body.into(),
        at: 10,
    }
}

fn store() -> (Store, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    (Store::open(dir.path()).unwrap(), dir)
}

fn handling(store: &Store, id: &str, enabled: bool) -> Option<Handling> {
    let handling = store
        .begin_with_policy(id, "host", 20, enabled)
        .unwrap()
        .handling;
    store.accept(id, "host", 30, Some("native")).unwrap();
    handling
}

#[test]
fn a_parent_is_kept_across_restarts_until_the_child_is_let_go() {
    let (store, dir) = store();
    store.adopt("child", &party("parent")).unwrap();
    store.adopt("other", &party("parent")).unwrap();
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.parent_of("child").unwrap(), Some(party("parent")));
    assert_eq!(store.children_of("parent").unwrap(), ["child", "other"]);
    store.let_go("child").unwrap();
    assert_eq!(store.parent_of("child").unwrap(), None);
    assert_eq!(store.children_of("parent").unwrap(), ["other"]);
}

#[test]
fn a_child_has_one_parent_the_last_given() {
    let (store, _dir) = store();
    store.adopt("child", &party("first")).unwrap();
    store.adopt("child", &party("second")).unwrap();
    assert_eq!(store.parent_of("child").unwrap(), Some(party("second")));
    assert!(store.children_of("first").unwrap().is_empty());
}

#[test]
fn a_session_cannot_become_its_own_ancestor() {
    let (store, _dir) = store();
    store.adopt("child", &party("parent")).unwrap();
    store.adopt("grandchild", &party("child")).unwrap();
    assert!(store.adopt("parent", &party("parent")).is_err());
    assert!(store.adopt("parent", &party("grandchild")).is_err());
    assert_eq!(store.parent_of("parent").unwrap(), None);
}

#[test]
fn a_parents_messages_and_requests_carry_its_authority_and_no_one_elses_do() {
    let (store, _dir) = store();
    store.adopt("child", &party("parent")).unwrap();
    store.adopt("sibling", &party("parent")).unwrap();
    store.adopt("grandchild", &party("child")).unwrap();
    for (id, kind, sender, recipient, expected) in [
        ("1", Kind::Message, "parent", "child", Handling::Parent),
        ("2", Kind::Request, "parent", "child", Handling::Parent),
        ("3", Kind::Message, "child", "parent", Handling::Message),
        ("4", Kind::Request, "child", "parent", Handling::Information),
        (
            "5",
            Kind::Request,
            "child",
            "sibling",
            Handling::Information,
        ),
        (
            "6",
            Kind::Message,
            "parent",
            "grandchild",
            Handling::Message,
        ),
    ] {
        store
            .append(draft(id, kind, sender, recipient, "words"))
            .unwrap();
        assert_eq!(handling(&store, id, true), Some(expected), "{id}");
    }
}

#[test]
fn a_parent_the_user_gave_may_request_work_without_having_opened_the_child() {
    let (store, _dir) = store();
    assert!(!store.takes_requests("parent", "child").unwrap());
    store.adopt("child", &party("parent")).unwrap();
    assert!(store.takes_requests("parent", "child").unwrap());
}

#[test]
fn the_users_refusal_the_machine_setting_and_letting_go_each_end_a_parents_authority() {
    let (store, _dir) = store();
    store.adopt("child", &party("parent")).unwrap();
    store
        .append(draft("off", Kind::Request, "parent", "child", "words"))
        .unwrap();
    assert_eq!(handling(&store, "off", false), Some(Handling::Information));

    store.grant(&party("parent"), "child", Some(false)).unwrap();
    store
        .append(draft("refused", Kind::Request, "parent", "child", "words"))
        .unwrap();
    assert_eq!(
        handling(&store, "refused", true),
        Some(Handling::Information)
    );
    assert!(!store.minds("parent", "child").unwrap());

    store.grant(&party("parent"), "child", None).unwrap();
    assert!(store.minds("parent", "child").unwrap());
    store
        .append(draft("queued", Kind::Message, "parent", "child", "words"))
        .unwrap();
    store.let_go("child").unwrap();
    assert_eq!(handling(&store, "queued", true), Some(Handling::Message));
}

#[test]
fn a_parent_is_told_once_of_how_its_child_stands() {
    let (store, dir) = store();
    store.adopt("child", &party("parent")).unwrap();
    let ended = || draft("n1", Kind::Notice, "child", "parent", "ended");
    assert!(store.notify(ended(), "turn 4").unwrap().is_some());
    assert!(!store.heard("parent", "child").unwrap());
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    let kin = store.family().unwrap();
    assert_eq!(kin[0].told.as_deref(), Some("turn 4"));
    assert_eq!(handling(&store, "n1", true), Some(Handling::Notice));
    assert!(store.heard("parent", "child").unwrap());
    let again = draft("n2", Kind::Notice, "child", "parent", "ended");
    assert!(store.notify(again, "turn 4").unwrap().is_none());
    assert_eq!(store.messages_of("parent").unwrap().len(), 1);
}

#[test]
fn news_not_yet_taken_in_is_replaced_by_the_latest_of_the_same_child() {
    let (store, _dir) = store();
    store.adopt("child", &party("parent")).unwrap();
    store.adopt("other", &party("parent")).unwrap();
    for (id, child, body) in [
        ("n1", "child", "asks"),
        ("n2", "other", "ended"),
        ("n3", "child", "ended"),
    ] {
        store
            .notify(draft(id, Kind::Notice, child, "parent", body), body)
            .unwrap();
    }
    let told: Vec<_> = store
        .pending("parent")
        .unwrap()
        .into_iter()
        .map(|message| (message.draft.sender.code, message.draft.body))
        .collect();
    assert_eq!(
        told,
        [
            ("child".to_string(), "ended".to_string()),
            ("other".to_string(), "ended".to_string())
        ]
    );
}

#[test]
fn only_the_machine_tells_a_parent_and_only_of_its_own_child() {
    let (store, _dir) = store();
    assert!(
        store
            .append(draft("n1", Kind::Notice, "child", "parent", "ended"))
            .is_err()
    );
    store.adopt("child", &party("parent")).unwrap();
    store.adopt("child", &party("second")).unwrap();
    assert!(
        store
            .notify(
                draft("n2", Kind::Notice, "child", "parent", "ended"),
                "turn"
            )
            .unwrap()
            .is_none()
    );
    assert!(store.messages_of("parent").unwrap().is_empty());
}

#[test]
fn a_new_parent_is_told_how_the_child_stands_though_the_last_one_was() {
    let (store, _dir) = store();
    store.adopt("child", &party("first")).unwrap();
    store
        .notify(
            draft("n1", Kind::Notice, "child", "first", "ended"),
            "turn 4",
        )
        .unwrap();
    store.adopt("child", &party("first")).unwrap();
    assert_eq!(
        store.family().unwrap()[0].told.as_deref(),
        Some("turn 4"),
        "the same parent again changes nothing"
    );
    store.adopt("child", &party("second")).unwrap();
    assert_eq!(store.family().unwrap()[0].told, None);
}

#[test]
fn a_conversation_that_leaves_for_another_store_leaves_its_family() {
    let (store, _dir) = store();
    store.adopt("child", &party("parent")).unwrap();
    store.adopt("grandchild", &party("child")).unwrap();
    assert!(store.knows("child").unwrap());
    store.settle_departed("child", 40, "it left").unwrap();
    assert!(store.family().unwrap().is_empty());
}

#[test]
fn a_store_from_before_families_is_taken_over_with_its_openers() {
    let (store, dir) = store();
    store.remember_opener("child", &party("opener")).unwrap();
    drop(store);
    let path = dir.path().join("correspondence.sqlite3");
    let connection = rusqlite::Connection::open(&path).unwrap();
    connection
        .execute_batch("DROP TABLE parents; PRAGMA user_version=6;")
        .unwrap();
    drop(connection);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(store.opened_by("child").unwrap(), Some(party("opener")));
    assert_eq!(store.parent_of("child").unwrap(), None);
    assert!(store.takes_requests("opener", "child").unwrap());
}

#[test]
fn a_conversation_is_told_once_what_became_of_what_it_asked_for() {
    let (store, _dir) = store();
    let told = draft("move-1", Kind::Notice, "child", "child", "You moved.");
    let first = store.tell_own(told.clone()).unwrap();
    let again = store.tell_own(told).unwrap();
    assert_eq!(first.sequence, again.sequence);
    assert_eq!(handling(&store, "move-1", true), Some(Handling::Notice));
}

#[test]
fn only_a_notice_to_itself_is_told_a_conversation_as_its_own() {
    let (store, _dir) = store();
    for refused in [
        draft("1", Kind::Notice, "parent", "child", "You moved."),
        draft("2", Kind::Request, "child", "child", "Move."),
        draft("3", Kind::Notice, "child", "child", " "),
    ] {
        assert!(store.tell_own(refused).is_err());
    }
}
