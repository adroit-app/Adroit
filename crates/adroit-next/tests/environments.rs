//! Environments as the adroit-next program holds them: with a real server,
//! terminal host and session hosts, from the command line.

mod common;

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output};
use std::time::Duration;

use serde_json::Value;

/// A machine whose server, and the terminal host that outlives it, stop when
/// the test ends.
struct Machine {
    dir: tempfile::TempDir,
    state: PathBuf,
    server: Child,
}

impl Drop for Machine {
    fn drop(&mut self) {
        let _ = self.server.kill();
        let _ = self.server.wait();
        let host = adroit_term::Host::new(self.state.join("terminals/host.sock"));
        // Dropped inside the test's runtime, which cannot be blocked on.
        std::thread::spawn(move || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                if host.answers().await {
                    let _ = host.stop().await;
                }
            });
        })
        .join()
        .unwrap();
    }
}

fn settings(account: &str) -> String {
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    format!(
        "[[agents]]\nid = \"{account}-agent\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}]\n\
         [env]\nACCOUNT = \"{account}\"\n",
        agent.display().to_string()
    )
}

impl Machine {
    /// One with an environment `work`, whose agents and variables differ.
    fn start() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = common::seeded(dir.path());
        std::fs::write(dir.path().join("settings.toml"), settings("home")).unwrap();
        let own = dir.path().join("environments/work");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(own.join("settings.toml"), settings("work")).unwrap();
        let server = Command::new(env!("CARGO_BIN_EXE_adroit-next"))
            .args(["serve", "--no-listen", "--no-listen-web", "--state"])
            .arg(&state)
            .arg("--settings")
            .arg(dir.path().join("settings.toml"))
            .env_remove("ADROIT_ENVIRONMENT")
            .spawn()
            .unwrap();
        let machine = Self { dir, state, server };
        eventually(|| machine.run(&["environment", "list"]).status.success());
        told(&machine.run(&["environment", "add", "work", "--name", "Work"]));
        machine
    }

    /// Runs `args`, whose command and verb are followed by the state folder.
    fn run(&self, args: &[&str]) -> Output {
        let verb = args
            .iter()
            .position(|arg| matches!(*arg, "session" | "terminal" | "environment"))
            .unwrap()
            + 2;
        Command::new(env!("CARGO_BIN_EXE_adroit-next"))
            .args(&args[..verb])
            .arg("--state")
            .arg(&self.state)
            .args(&args[verb..])
            .current_dir(self.dir.path())
            .env_remove("ADROIT_ENVIRONMENT")
            .stdin(std::process::Stdio::null())
            .output()
            .unwrap()
    }
}

fn eventually(done: impl Fn() -> bool) {
    for _ in 0..500 {
        if done() {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("it never came to be");
}

fn told(output: &Output) -> String {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout.clone()).unwrap()
}

fn json(output: &Output) -> Value {
    serde_json::from_str(&told(output)).unwrap()
}

fn kept(path: &Path) -> String {
    eventually(|| std::fs::read_to_string(path).is_ok_and(|text| text.ends_with("done\n")));
    std::fs::read_to_string(path).unwrap()
}

#[test]
fn a_terminal_is_its_environment_s_and_so_is_what_is_typed_in_it() {
    let machine = Machine::start();
    let told_in = machine.dir.path().join("told");
    let script = format!(
        "(echo \"$ACCOUNT\"; '{}' terminal list --state '{}'; echo done) > '{}' 2>&1; sleep 60",
        env!("CARGO_BIN_EXE_adroit-next"),
        machine.state.display(),
        told_in.display()
    );
    let start = |environment: &str, script: &str| {
        told(&machine.run(&[
            "--environment",
            environment,
            "terminal",
            "start",
            "--",
            "/bin/sh",
            "-c",
            script,
        ]))
        .trim()
        .to_string()
    };

    let home = start("default", "sleep 60");
    let work = start("work", &script);

    let typed = kept(&told_in);
    assert!(typed.starts_with("work\n"), "{typed}");
    assert!(typed.contains(&work) && !typed.contains(&home), "{typed}");
    let at_home = told(&machine.run(&["terminal", "list"]));
    assert!(
        at_home.contains(&home) && !at_home.contains(&work),
        "{at_home}"
    );
    for across in [
        &["terminal", "stop", &work][..],
        &["terminal", "screen", &work],
        &["terminal", "input", &work, "--text", "x"],
        &["terminal", "wait", &work, "--text", "x", "--timeout", "1"],
    ] {
        let refused = machine.run(across);
        let why = String::from_utf8_lossy(&refused.stderr);
        assert!(
            !refused.status.success() && why.contains("no terminal"),
            "{across:?}: {why}"
        );
    }
    told(&machine.run(&["terminal", "screen", &home]));
}

#[test]
fn a_session_runs_with_its_environment_s_agents_and_goes_with_it() {
    let machine = Machine::start();
    let work = |args: &[&str]| machine.run(&[&["--environment", "work", "session"], args].concat());

    let started = json(&work(&["start", "--agent", "work-agent", "--json"]));
    let id = started["id"].as_str().unwrap().to_string();

    assert!(!work(&["start", "--agent", "home-agent"]).status.success());
    assert_eq!(json(&work(&["list", "--json"]))[0]["id"], id.as_str());
    let at_home = json(&machine.run(&["session", "list", "--json"]));
    assert_eq!(at_home, serde_json::json!([]));

    let refused = machine.run(&["environment", "delete", "work"]);
    assert!(!refused.status.success());
    told(&work(&["end", &id]));
    told(&machine.run(&["environment", "delete", "work"]));

    let left = json(&machine.run(&["environment", "list", "--json"]));
    assert_eq!(
        left,
        serde_json::json!([{"id": "default", "name": "Default"}])
    );
    assert!(!machine.dir.path().join("environments/work").exists());
    assert!(!work(&["list"]).status.success());
}
