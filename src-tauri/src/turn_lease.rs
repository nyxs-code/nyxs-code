//! Which sessions have a turn running, told between the Nyxs open on the same data: the installed
//! app next to a development one. Each sees only its own turns, so a message sent from one to a
//! session at work in the other would start a second turn on it. A turn holds a lock on a file of
//! its session: the system lets it go when the app ends, however it ends.

use crate::project_paths::project_feature_dir;
use std::collections::HashMap;
use std::fs::{self, File, TryLockError};
use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard};

/// The turns of this app, with how many hold each: a message waiting for the running turn to end
/// holds its session too.
#[derive(Default)]
struct Leases(HashMap<String, (Option<File>, usize)>);

static LEASES: LazyLock<Mutex<Leases>> = LazyLock::new(Mutex::default);

fn leases() -> MutexGuard<'static, Leases> {
    LEASES.lock().unwrap_or_else(|e| e.into_inner())
}

impl Leases {
    /// False only when another app holds it. Where a lock can't be had (a disk without them) the
    /// turn goes on as it always did.
    fn hold(&mut self, dir: Option<&Path>, session: &str) -> bool {
        if let Some((_, holders)) = self.0.get_mut(session) {
            *holders += 1;
            return true;
        }
        let file = match dir.map(|d| lock(d, session)) {
            Some(Ok(file)) => Some(file),
            Some(Err(TryLockError::WouldBlock)) => return false,
            Some(Err(TryLockError::Error(e))) => {
                log::warn!("[turns] no lock for {session}: {e}");
                None
            }
            None => None,
        };
        self.0.insert(session.to_string(), (file, 1));
        true
    }

    fn release(&mut self, session: &str) {
        if let Some((_, holders)) = self.0.get_mut(session) {
            *holders -= 1;
            if *holders == 0 {
                self.0.remove(session);
            }
        }
    }
}

fn lock(dir: &Path, session: &str) -> Result<File, TryLockError> {
    let open = || {
        fs::create_dir_all(dir)?;
        fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join(format!("{session}.lock")))
    };
    let file = open().map_err(TryLockError::Error)?;
    file.try_lock()?;
    Ok(file)
}

/// Holds the session for a turn; false when one runs on it in another Nyxs.
#[tauri::command(async)]
pub fn session_turn_hold(workspace: String, session_id: String) -> Result<bool, String> {
    // The id becomes a file name.
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
    if session_id.is_empty() || !session_id.chars().all(plain) {
        return Err(format!("Not a session id: {session_id}"));
    }
    // A project on another machine has no data folder here.
    let dir = (!crate::remote::is_remote(&workspace))
        .then(|| project_feature_dir(&workspace, "turns"))
        .flatten();
    Ok(leases().hold(dir.as_deref(), &session_id))
}

#[tauri::command(async)]
pub fn session_turn_release(session_id: String) {
    leases().release(&session_id);
}

/// A page that just loaded has no turns: the ones of the page before it, gone with a reload, would
/// hold their sessions until the app closed.
#[tauri::command(async)]
pub fn session_turns_forget() {
    leases().0.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_is_held_by_one_app_until_its_last_turn_ends() {
        let dir = std::env::temp_dir().join(format!("nyxs-turns-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        // Each app has its own leases, and the files are the same.
        let (mut installed, mut dev) = (Leases::default(), Leases::default());
        assert!(installed.hold(Some(&dir), "a"));
        assert!(!dev.hold(Some(&dir), "a"));
        assert!(dev.hold(Some(&dir), "b"));
        // A message waiting there for the turn to end.
        assert!(installed.hold(Some(&dir), "a"));
        installed.release("a");
        assert!(!dev.hold(Some(&dir), "a"));
        installed.release("a");
        assert!(dev.hold(Some(&dir), "a"));
        // The app ends without letting go.
        drop(dev);
        assert!(installed.hold(Some(&dir), "a"));
        drop(installed);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn goes_on_without_a_lock_where_there_is_none() {
        let mut app = Leases::default();
        assert!(app.hold(None, "a"));
        app.release("a");
        app.release("a");
        assert!(session_turn_hold("/x".into(), "../a".into()).is_err());
    }
}
