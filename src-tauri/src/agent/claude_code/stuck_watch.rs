//! Notices a command of Claude Code that already failed and only waits (see `shell::StuckWatch`).
//! The CLI runs its commands itself and tells how they went at the end, but it writes what they
//! print to a file as they print it, and that file is read here meanwhile. The page then has the
//! CLI move the command to the background, which gives the model its turn back.

use super::runs::run_pid;
use crate::agent::*;
use std::sync::atomic::AtomicBool;

const EVENT: &str = "claude-command-stuck";
const LOOK_EVERY: Duration = Duration::from_millis(500);
/// How long the CLI may take to have the file after it announced the command.
const FILE_WAIT: Duration = Duration::from_secs(5);

/// A command about to run, or running, by the tool call that asked for it.
struct Watched {
    root: u32,
    /// The CLI's processes from before it: its servers and what other commands started.
    before: Vec<u32>,
    done: Arc<AtomicBool>,
}

fn watched() -> &'static Mutex<HashMap<String, Watched>> {
    static WATCHED: OnceLock<Mutex<HashMap<String, Watched>>> = OnceLock::new();
    WATCHED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Before a command runs: which processes aren't its own. Nothing for a CLI on another machine.
#[tauri::command(async)]
pub fn claude_code_stuck_prepare(run_id: String, tool_use_id: String) {
    let Some(root) = run_pid(&run_id) else { return };
    let entry = Watched {
        root,
        before: shell::processes_under(root),
        done: Arc::new(AtomicBool::new(false)),
    };
    watched()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(tool_use_id, entry);
}

/// The command ended, or never ran.
#[tauri::command(async)]
pub fn claude_code_stuck_forget(tool_use_id: String) {
    let entry = watched()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&tool_use_id);
    if let Some(entry) = entry {
        entry.done.store(true, Ordering::Release);
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stuck {
    run_id: String,
    tool_use_id: String,
    task_id: String,
    error: String,
    /// The end of what it printed, for its row in the chat.
    output: String,
    /// What it prints goes on there.
    output_file: String,
}

/// Follows a running command, announced by the CLI as the task `task_id`.
#[tauri::command(async)]
pub fn claude_code_stuck_watch(
    app: AppHandle,
    run_id: String,
    session_id: String,
    tool_use_id: String,
    task_id: String,
) {
    let (root, before, done) = {
        let map = watched().lock().unwrap_or_else(|e| e.into_inner());
        let Some(w) = map.get(&tool_use_id) else {
            return;
        };
        (w.root, w.before.clone(), w.done.clone())
    };
    std::thread::spawn(move || {
        let start = Instant::now();
        let file = loop {
            if let Some(file) = output_file(&std::env::temp_dir(), &session_id, &task_id) {
                break file;
            }
            if done.load(Ordering::Acquire) || start.elapsed() > FILE_WAIT {
                return;
            }
            std::thread::sleep(LOOK_EVERY);
        };
        if let Some((error, output)) = follow(&file, root, &before, &done, shell::QUIET) {
            log::info!("a command of Claude Code is stuck after an error");
            let _ = app.emit(
                EVENT,
                Stuck {
                    run_id,
                    tool_use_id,
                    task_id,
                    error,
                    output,
                    output_file: file.to_string_lossy().into_owned(),
                },
            );
        }
    });
}

/// Where the CLI writes what a task prints: `<temp>/claude…/<project>/<session>/tasks/<task>.output`.
fn output_file(temp: &Path, session_id: &str, task_id: &str) -> Option<PathBuf> {
    let plain = |id: &str| {
        !id.is_empty()
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    if !plain(session_id) || !plain(task_id) {
        return None;
    }
    let folders = |dir: &Path| {
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
    };
    // On Linux and macOS each user has a folder of their own ("claude-1000").
    let own = |p: &PathBuf| {
        p.file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("claude"))
    };
    let unix = (cfg!(unix) && temp != Path::new("/tmp")).then(|| PathBuf::from("/tmp"));
    std::iter::once(temp.to_path_buf())
        .chain(unix)
        .flat_map(|t| folders(&t).filter(own).collect::<Vec<_>>())
        .flat_map(|root| folders(&root).collect::<Vec<_>>())
        .map(|project| {
            project
                .join(session_id)
                .join("tasks")
                .join(format!("{task_id}.output"))
        })
        .find(|file| file.is_file())
}

/// Reads the file as it grows, until the command is stuck (its error and the end of what it
/// printed) or ends.
fn follow(
    file: &Path,
    root: u32,
    before: &[u32],
    done: &AtomicBool,
    quiet: Duration,
) -> Option<(String, String)> {
    use std::io::Read;
    let mut input = std::fs::File::open(file).ok()?;
    let mut watch = shell::StuckWatch::new(quiet);
    let mut chunk = vec![0u8; 64 * 1024];
    while !done.load(Ordering::Acquire) {
        loop {
            match input.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => watch.feed(shell::Stream::Out, &chunk[..n]),
                Err(_) => return None,
            }
        }
        if let Some(error) = watch.check(root, before) {
            return (!done.load(Ordering::Acquire)).then(|| (error, watch.tail()));
        }
        std::thread::sleep(LOOK_EVERY.min(quiet / 4));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_tasks_output_by_its_session() {
        let temp = std::env::temp_dir().join(format!("nyxs-stuck-{}", std::process::id()));
        let tasks = temp
            .join("claude-501")
            .join("proj")
            .join("s-1")
            .join("tasks");
        std::fs::create_dir_all(&tasks).unwrap();
        std::fs::write(tasks.join("b1.output"), "").unwrap();
        assert_eq!(
            output_file(&temp, "s-1", "b1"),
            Some(tasks.join("b1.output"))
        );
        assert_eq!(output_file(&temp, "s-2", "b1"), None);
        assert_eq!(output_file(&temp, "../s-1", "b1"), None);
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn a_file_that_ends_in_an_error_and_stops_growing_is_a_stuck_command() {
        let file = std::env::temp_dir().join(format!("nyxs-stuck-{}.output", std::process::id()));
        std::fs::write(
            &file,
            "starting\nbash: line 1: dockerd: command not found\n",
        )
        .unwrap();
        let me = std::process::id();
        let before = shell::processes_under(me);
        let done = AtomicBool::new(false);
        let quiet = Duration::from_millis(600);
        let (error, output) = follow(&file, me, &before, &done, quiet).unwrap();
        assert_eq!(error, "bash: line 1: dockerd: command not found");
        assert!(output.starts_with("starting\n"));
        // Ended meanwhile: nothing to tell.
        done.store(true, Ordering::Release);
        assert_eq!(follow(&file, me, &before, &done, quiet), None);
        let _ = std::fs::remove_file(&file);
    }
}
