//! The daemon end to end, as SSH runs it: each `nyxs-remote serve` is one connection, and the
//! daemon behind them keeps a process started with `keep` after its connection closes.
#![cfg(unix)]

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const WAIT: Duration = Duration::from_secs(15);

struct Temp(PathBuf);

impl Temp {
    fn new(tag: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("nyxs-daemon-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        // The daemon reads its folder until it exits; whatever is left goes with it.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// One `serve`: requests out, answers and events back, read on a thread of its own.
struct Serve {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: mpsc::Receiver<Value>,
    seen: Vec<Value>,
    next: u64,
}

impl Serve {
    fn start(dir: &Path) -> Serve {
        let mut child = Command::new(env!("CARGO_BIN_EXE_nyxs-remote"))
            .arg("serve")
            .env("NYXS_REMOTE_DAEMON_DIR", dir)
            .env("NYXS_REMOTE_IDLE_SECS", "1")
            .env("NYXS_REMOTE_ORPHAN_SECS", "600")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        let mut serve = Serve {
            child,
            stdin,
            lines,
            seen: Vec::new(),
            next: 1,
        };
        serve.until("no `ready`", |v| v["ev"] == "ready");
        serve
    }

    /// Reads lines until one `pick` takes, keeping every line read in `seen`.
    fn until(&mut self, what: &str, pick: impl Fn(&Value) -> bool) -> Value {
        if let Some(v) = self.seen.iter().find(|v| pick(v)) {
            return v.clone();
        }
        let until = Instant::now() + WAIT;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let v = self
                .lines
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("{what}; got {:?}", self.seen));
            self.seen.push(v.clone());
            if pick(&v) {
                return v;
            }
        }
    }

    fn call(&mut self, op: &str, mut params: Value) -> Value {
        let id = self.next;
        self.next += 1;
        params["id"] = json!(id);
        params["op"] = json!(op);
        let stdin = self.stdin.as_mut().unwrap();
        writeln!(stdin, "{params}").unwrap();
        stdin.flush().unwrap();
        let answer = self.until(&format!("no answer to {op}"), |v| v["id"] == id);
        if let Some(err) = answer.get("err") {
            panic!("{op} failed: {err}");
        }
        answer["ok"].clone()
    }

    fn printed(&self, proc: &str) -> String {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD;
        let bytes: Vec<u8> = self
            .seen
            .iter()
            .filter(|v| v["ev"] == "out" && v["proc"] == proc)
            .flat_map(|v| b64.decode(v["data"].as_str().unwrap()).unwrap())
            .collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    /// Closes the connection as SSH dropping it would, and waits for `serve` to end.
    fn close(mut self) {
        drop(self.stdin.take());
        let until = Instant::now() + WAIT;
        while self.child.try_wait().unwrap().is_none() {
            assert!(
                Instant::now() < until,
                "serve didn't end with its connection"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let until = Instant::now() + WAIT;
    while !done() {
        assert!(Instant::now() < until, "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_kept_process_outlives_its_connection_and_the_daemon_rests_after() {
    let dir = Temp::new("keep");
    let script = json!(["sh", "-c", "echo one; read x; echo two"]);

    let mut first = Serve::start(&dir.0);
    let hello = first.call("hello", json!({}));
    assert_eq!(hello["daemon"], true, "{hello}");
    first.call(
        "spawn",
        json!({ "proc": "kept", "argv": script, "stdin": true, "keep": true }),
    );
    first.call("spawn", json!({ "proc": "plain", "argv": ["sleep", "60"] }));
    first.until("no `one`", |v| v["ev"] == "out" && v["proc"] == "kept");
    assert!(first.printed("kept").contains("one"));
    let seen = first
        .seen
        .iter()
        .filter(|v| v["ev"] == "out" && v["proc"] == "kept")
        .filter_map(|v| v["seq"].as_u64())
        .max()
        .unwrap();
    first.close();

    let mut second = Serve::start(&dir.0);
    // The process without `keep` ended with its connection; the kept one waits, unattached.
    let mut listed = Value::Null;
    wait_for("the plain process is still listed", || {
        listed = Serve::start(&dir.0).call("procsList", json!({}));
        listed
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["proc"] != "plain")
    });
    let kept = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["proc"] == "kept")
        .cloned()
        .unwrap_or_else(|| panic!("the kept process is gone: {listed}"));
    assert_eq!(kept["running"], true, "{kept}");
    assert_eq!(kept["attached"], false, "{kept}");

    let answer = second.call("procAttach", json!({ "proc": "kept", "after": seen }));
    assert_eq!(answer["missed"], false, "{answer}");
    second.call("stdin", json!({ "proc": "kept", "data": "Z28K" }));
    let exit = second.until("no exit", |v| v["ev"] == "exit" && v["proc"] == "kept");
    assert_eq!(exit["code"], 0, "{exit}");
    let out = second.printed("kept");
    assert!(out.contains("two") && !out.contains("one"), "{out}");
    second.close();

    // Nothing left to do: the daemon removes its socket and exits after its idle time.
    let sock = dir.0.join("daemon.sock");
    wait_for("the daemon never rested", || !sock.exists());
}

/// A terminal as the app uses it: keys sent without waiting for an answer, its window's size,
/// Ctrl+C, what runs in it, a dropped connection in the middle and its end.
#[test]
fn a_terminal_works_like_one_and_outlives_its_connection() {
    let dir = Temp::new("pty");
    let b64 = |text: &str| {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD.encode(text)
    };
    let mut app = Serve::start(&dir.0);
    assert_eq!(app.call("hello", json!({}))["pty"], true);
    app.call(
        "spawn",
        json!({
            "proc": "term", "argv": ["sh", "-i"], "cwd": "/nowhere/at/all", "keep": true,
            "interactive": true, "pty": { "rows": 30, "cols": 100 },
            "env": { "PS1": "$ ", "TERM": "xterm-256color" },
        }),
    );
    // One request per key and none with an id, as fast as they go out.
    let type_in = |app: &mut Serve, keys: &str| {
        let stdin = app.stdin.as_mut().unwrap();
        for key in keys.chars() {
            let data = b64(&key.to_string());
            writeln!(
                stdin,
                "{}",
                json!({ "op": "stdin", "proc": "term", "data": data })
            )
            .unwrap();
        }
        stdin.flush().unwrap();
    };
    // Reads on until the terminal shows `text`. Never the text of the command itself, which the
    // terminal shows too.
    let shows = |app: &mut Serve, text: &str| {
        let until = Instant::now() + WAIT;
        while !app.printed("term").contains(text) {
            let left = until.saturating_duration_since(Instant::now());
            match app.lines.recv_timeout(left) {
                Ok(v) => app.seen.push(v),
                Err(_) => panic!("no {text:?} in {:?}", app.printed("term")),
            }
        }
    };
    type_in(&mut app, "echo $((1+1))-$(tty)-$(stty size)\r");
    let tty = if cfg!(target_os = "macos") {
        "ttys"
    } else {
        "pts/"
    };
    shows(&mut app, &format!("2-/dev/{tty}"));
    shows(&mut app, "-30 100");
    let letters = "abcdefghijklmnopqrstuvwxyz0123456789".repeat(8);
    type_in(&mut app, &format!("echo \"[\"{letters}\"]\"\r"));
    shows(&mut app, &format!("[{letters}]"));
    app.call("resize", json!({ "proc": "term", "rows": 41, "cols": 121 }));
    type_in(&mut app, "echo size-$(stty size)\r");
    shows(&mut app, "size-41 121");

    let busy = |app: &mut Serve| app.call("procBusy", json!({ "proc": "term" }));
    wait_for("busy at its prompt", || busy(&mut app).is_null());
    type_in(&mut app, "sleep 300\r");
    wait_for("`sleep` isn't seen", || busy(&mut app) == "sleep");
    type_in(&mut app, "\u{3}");
    wait_for("Ctrl+C did nothing", || busy(&mut app).is_null());
    assert!(
        app.seen.iter().all(|v| v.get("id") != Some(&Value::Null)),
        "a key was answered"
    );

    // The connection drops; what it prints meanwhile is there on the next one.
    type_in(&mut app, "sleep 1; echo aw$((1))ay\r");
    let last = |app: &Serve| {
        let seqs = app.seen.iter().filter(|v| v["proc"] == "term");
        seqs.filter_map(|v| v["seq"].as_u64()).max().unwrap()
    };
    let seen = last(&app);
    app.close();
    let mut app = Serve::start(&dir.0);
    let answer = app.call("procAttach", json!({ "proc": "term", "after": seen }));
    assert_eq!(answer["running"], true, "{answer}");
    shows(&mut app, "aw1ay");

    // Closing it ends its jobs too, which have process groups of their own.
    // A space after `$!`: a Mac's sh takes `!.` for a command of its history.
    type_in(&mut app, "sleep 301 & echo j$((0))b=$! e$((0))d\r");
    shows(&mut app, "e0d");
    let printed = app.printed("term");
    let job = printed.rsplit("j0b=").next().unwrap();
    let job: i32 = job[..job.find(' ').unwrap()].parse().unwrap();
    let alive = || unsafe { libc::kill(job, 0) } == 0 && !zombie(job);
    assert!(alive());
    app.call("kill", json!({ "proc": "term" }));
    app.until("no exit", |v| v["ev"] == "exit" && v["proc"] == "term");
    wait_for("its job goes on", || !alive());
    app.close();
}

/// Ended, and waiting for a parent that a container may not have.
fn zombie(pid: i32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .is_ok_and(|s| s.rsplit(')').next().is_some_and(|s| s.starts_with(" Z")))
}
