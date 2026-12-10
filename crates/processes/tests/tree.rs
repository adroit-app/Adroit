use adroit_processes::{Entry, may_stop, started_by};

fn entry(pid: u32, parent: Option<u32>, name: &str) -> Entry {
    Entry {
        pid,
        parent,
        started: u64::from(pid) * 10,
        name: name.to_owned(),
        command: format!("{name} --flag"),
        memory: 1024,
    }
}

fn table() -> Vec<Entry> {
    vec![
        entry(1, None, "launchd"),
        entry(100, Some(1), "adroit-next"),
        entry(101, Some(100), "claude"),
        entry(102, Some(101), "zsh"),
        entry(103, Some(102), "npm"),
        entry(104, Some(103), "node"),
        entry(105, Some(101), "adroit-next-mcp"),
        entry(200, Some(1), "other"),
        entry(201, Some(200), "zsh"),
    ]
}

#[test]
fn lists_what_the_agent_started_but_not_the_host_or_the_agent_itself() {
    let pids: Vec<u32> = started_by(&table(), 100)
        .iter()
        .map(|one| one.pid)
        .collect();
    assert_eq!(pids, [102, 103, 104, 105]);
}

#[test]
fn lists_nothing_for_a_host_that_is_gone_or_started_nothing() {
    assert!(started_by(&table(), 999).is_empty());
    assert!(started_by(&[entry(100, Some(1), "adroit-next")], 100).is_empty());
}

#[test]
fn survives_a_table_whose_parents_loop() {
    let looped = vec![
        entry(100, Some(1), "adroit-next"),
        entry(101, Some(100), "claude"),
        entry(102, Some(103), "a"),
        entry(103, Some(102), "b"),
    ];
    assert!(started_by(&looped, 100).is_empty());
}

#[test]
fn stops_only_a_process_the_agent_started_that_is_still_the_same_one() {
    let table = table();
    assert!(may_stop(&table, 100, 104, 1040));
    assert!(
        !may_stop(&table, 100, 104, 1),
        "the pid was reused by another process"
    );
    assert!(
        !may_stop(&table, 100, 101, 1010),
        "the agent is stopped with its session"
    );
    assert!(
        !may_stop(&table, 100, 100, 1000),
        "the host is stopped with its session"
    );
    assert!(
        !may_stop(&table, 100, 201, 2010),
        "another session's process"
    );
    assert!(!may_stop(&table, 100, 999, 9990), "a process that is gone");
}

#[test]
fn leaves_out_what_the_host_runs_to_keep_the_machine_awake() {
    let mut table = table();
    table.extend([
        entry(106, Some(100), "systemd-inhibit"),
        entry(107, Some(106), "cat"),
        entry(108, Some(100), "gnome-session-inhibit"),
        entry(109, Some(108), "cat"),
    ]);
    let pids: Vec<u32> = started_by(&table, 100).iter().map(|one| one.pid).collect();
    assert_eq!(pids, [102, 103, 104, 105]);
    assert!(!may_stop(&table, 100, 107, 1070));
}

#[test]
fn knows_a_keep_awake_helper_whose_name_linux_cut_short() {
    let mut table = table();
    let mut helper = entry(106, Some(100), "gnome-session-i");
    helper.command = "gnome-session-inhibit --app-id adroit-next --inhibit suspend cat".into();
    table.extend([helper, entry(107, Some(106), "cat")]);
    let pids: Vec<u32> = started_by(&table, 100).iter().map(|one| one.pid).collect();
    assert_eq!(pids, [102, 103, 104, 105]);
}
