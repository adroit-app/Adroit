use adroit_processes::{Entry, Process, started_by};

fn entry(pid: u32, parent: Option<u32>, name: &str) -> Entry {
    Entry {
        pid,
        parent,
        started: u64::from(pid) * 10,
        name: name.to_owned(),
        command: format!("{name} --flag"),
        memory: 1024,
        cpu_time: 0,
    }
}

fn to_stop(table: &[Entry], host: u32, pid: u32, started: u64, with_children: bool) -> Vec<u32> {
    let process = Process { pid, started };
    adroit_processes::to_stop(table, host, &[], process, with_children)
        .iter()
        .map(|one| one.pid)
        .collect()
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
    let pids: Vec<u32> = started_by(&table(), 100, &[])
        .iter()
        .map(|one| one.pid)
        .collect();
    assert_eq!(pids, [102, 103, 104, 105]);
}

#[test]
fn lists_nothing_for_a_host_that_is_gone_or_started_nothing() {
    assert!(started_by(&table(), 999, &[]).is_empty());
    assert!(started_by(&[entry(100, Some(1), "adroit-next")], 100, &[]).is_empty());
}

#[test]
fn survives_a_table_whose_parents_loop() {
    let looped = vec![
        entry(100, Some(1), "adroit-next"),
        entry(101, Some(100), "claude"),
        entry(102, Some(103), "a"),
        entry(103, Some(102), "b"),
    ];
    assert!(started_by(&looped, 100, &[]).is_empty());
}

#[test]
fn stops_only_a_process_the_agent_started_that_is_still_the_same_one() {
    let table = table();
    let stopped = |pid, started| to_stop(&table, 100, pid, started, false);
    assert_eq!(stopped(104, 1040), [104]);
    let none: [u32; 0] = [];
    assert_eq!(
        stopped(104, 1),
        none,
        "the pid was reused by another process"
    );
    assert_eq!(
        stopped(101, 1010),
        none,
        "the agent is stopped with its session"
    );
    assert_eq!(
        stopped(100, 1000),
        none,
        "the host is stopped with its session"
    );
    assert_eq!(stopped(201, 2010), none, "another session's process");
    assert_eq!(stopped(999, 9990), none, "a process that is gone");
}

#[test]
fn stops_what_a_process_started_after_the_process_itself_when_asked_to() {
    let table = table();
    assert_eq!(to_stop(&table, 100, 102, 1020, true), [102, 103, 104]);
    assert_eq!(to_stop(&table, 100, 102, 1020, false), [102]);
    let none: [u32; 0] = [];
    assert_eq!(to_stop(&table, 100, 102, 1, true), none);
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
    let pids: Vec<u32> = started_by(&table, 100, &[])
        .iter()
        .map(|one| one.pid)
        .collect();
    assert_eq!(pids, [102, 103, 104, 105]);
    assert!(to_stop(&table, 100, 107, 1070, false).is_empty());
}

#[test]
fn knows_a_keep_awake_helper_whose_name_linux_cut_short() {
    let mut table = table();
    let mut helper = entry(106, Some(100), "gnome-session-i");
    helper.command = "gnome-session-inhibit --app-id adroit-next --inhibit suspend cat".into();
    table.extend([helper, entry(107, Some(106), "cat")]);
    let pids: Vec<u32> = started_by(&table, 100, &[])
        .iter()
        .map(|one| one.pid)
        .collect();
    assert_eq!(pids, [102, 103, 104, 105]);
}

#[test]
fn still_tells_what_was_asked_to_end_and_outlived_the_process_that_started_it() {
    let mut table = table();
    table.retain(|one| one.pid != 102);
    for one in &mut table {
        if one.pid == 103 {
            one.parent = Some(1);
        }
    }
    let asked = [102, 103].map(|pid| Process {
        pid,
        started: u64::from(pid) * 10,
    });
    let pids = |asked: &[Process]| -> Vec<u32> {
        let told = started_by(&table, 100, asked);
        told.iter().map(|one| one.pid).collect()
    };
    assert_eq!(pids(&asked), [105, 103, 104]);
    assert_eq!(pids(&[]), [105]);
    let reused = Process {
        pid: 103,
        started: 1,
    };
    assert_eq!(pids(&[reused]), [105], "the pid was reused");
    let stopped = adroit_processes::to_stop(&table, 100, &asked, asked[1], true);
    let stopped: Vec<u32> = stopped.iter().map(|one| one.pid).collect();
    assert_eq!(stopped, [103, 104]);
}
