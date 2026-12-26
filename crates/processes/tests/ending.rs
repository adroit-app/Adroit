//! Alone in its file: this test process plays the host, so whatever another
//! test ran beside it would be ended too.
#![cfg(unix)]

use std::os::unix::process::CommandExt;
use std::process::Command;
use std::time::{Duration, Instant};

/// A shell that keeps starting others, which a list read before it is ended
/// does not hold.
const STARTING: &str =
    "sh -c 'n=0; while [ $n -lt 400 ]; do sleep 5 & n=$((n+1)); done; wait' & wait";

#[test]
fn ends_what_a_process_starts_while_it_is_being_ended() {
    let host = std::process::id();
    for round in 0..10 {
        let mut agent = Command::new("sh")
            .args(["-c", STARTING])
            .process_group(0)
            .spawn()
            .unwrap();
        let group = libc::pid_t::try_from(agent.id()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut known = Vec::new();
        while known.len() < 5 {
            assert!(Instant::now() < deadline, "the shell started nothing");
            known = adroit_processes::running(host, &[]).unwrap();
        }

        while !known.is_empty() {
            known = adroit_processes::end(host, &known).unwrap();
        }

        agent.wait().unwrap();
        let mut left = true;
        for _ in 0..20 {
            // SAFETY: signal 0 only asks whether the group has a process.
            left = unsafe { libc::kill(-group, 0) } == 0;
            if !left {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if left {
            // SAFETY: the group is the one this test made.
            unsafe { libc::kill(-group, libc::SIGKILL) };
        }
        assert!(!left, "round {round}: a process was left running");
    }
}
