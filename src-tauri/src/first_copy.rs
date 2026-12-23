//! The first time Nyxs Video opens it takes a copy of what the user had in Nyxs Code: the settings,
//! what they added to their folder (instructions, skills, agents, commands, plugins), the page's
//! own storage and the chats about videos. From then on each app has its own and nothing of one
//! reaches the other. The secrets come one by one, the first time each is read (`agent::settings`).
//!
//! Nyxs Code may be open meanwhile and its files are only read: nothing of its is moved, changed or
//! deleted. Whatever can't be copied is left out, and Nyxs Video opens with what there is.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::app_kind::{self, AppKind};
use crate::identifier::copy_missing;

/// Left in Nyxs Video's folder once the copy is over. A copy cut short by a crash has none and goes
/// on at the next start: no page has run yet, so nothing the user did can be brought back.
const DONE: &str = ".copied-from-nyxs-code";

/// The file the browser that has the storage open holds. It can't be read, and says nothing: the
/// next browser makes its own.
const STORAGE_LOCK: &str = "LOCK";

/// What the copy did, logged from `setup` once the log plugin is running.
static NOTES: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn note(msg: String) {
    NOTES.lock().unwrap_or_else(|e| e.into_inner()).push(msg);
}

/// Logs what the copy did. Called from `setup`.
pub fn log_copy() {
    for msg in NOTES.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
        log::info!("{msg}");
    }
}

/// Copies it all, the first time only. Must run before the Tauri builder: the window's page opens
/// its storage while it builds. `code_identifier` is Nyxs Code's.
pub fn run(code_identifier: &str) {
    let (Some(code), Some(video)) = (
        app_kind::home_of(AppKind::Code),
        app_kind::home_of(AppKind::Video),
    ) else {
        return;
    };
    let done = video.join(DONE);
    if done.exists() {
        return;
    }
    let started = std::time::Instant::now();
    if let Err(e) = fs::create_dir_all(&video) {
        note(format!(
            "first copy: couldn't make {}: {e}",
            video.display()
        ));
        return;
    }
    if code.is_dir() {
        copy_config(&code, &video);
        let chats = copy_chats(&code, &video);
        note(format!("first copy: {chats} chats about videos"));
    }
    for (from, to) in storage_folders(code_identifier) {
        copy_storage(&from, &to);
    }
    if let Err(e) = fs::write(&done, b"") {
        note(format!("first copy: couldn't leave its mark: {e}"));
    }
    note(format!("first copy: took {:?}", started.elapsed()));
}

/// Copies a file with its date: the chats are listed and cleaned up by theirs. Windows keeps it by
/// itself, the rest don't.
fn copy_file(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::copy(from, to)?;
    if cfg!(not(windows)) {
        let date = fs::metadata(from).and_then(|m| m.modified());
        if let Ok(date) = date {
            let _ = fs::File::options()
                .write(true)
                .open(to)
                .and_then(|f| f.set_modified(date));
        }
    }
    Ok(())
}

/// Copies one file that may not be there, and never over one that is.
fn copy_one(from: &Path, to: &Path) {
    if !from.is_file() || to.exists() {
        return;
    }
    let copied = match to.parent() {
        Some(dir) => fs::create_dir_all(dir).and_then(|()| copy_file(from, to)),
        None => copy_file(from, to),
    };
    if let Err(e) = copied {
        note(format!("first copy: couldn't copy {}: {e}", from.display()));
    }
}

/// Copies a folder that may not be there.
fn copy_folder(from: &Path, to: &Path) {
    if !from.is_dir() {
        return;
    }
    let (_, missed) = copy_missing(from, to, &copy_file);
    if missed > 0 {
        note(format!(
            "first copy: {missed} files of {} couldn't be copied",
            from.display()
        ));
    }
}

/// The accounts that have a folder in `nyxs`.
fn accounts(nyxs: &Path) -> Vec<PathBuf> {
    fs::read_dir(nyxs.join("accounts"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect()
}

/// The user's settings and what they put in Nyxs' folder by hand or from Settings.
fn copy_config(code: &Path, video: &Path) {
    for file in ["settings.json", "NYXS.md", "nyxs.json"] {
        copy_one(&code.join(file), &video.join(file));
    }
    for folder in ["skills", "agents", "commands", "plugins"] {
        copy_folder(&code.join(folder), &video.join(folder));
    }
    for account in accounts(code) {
        if let Some(uid) = account.file_name() {
            let to = video.join("accounts").join(uid);
            copy_one(&account.join("nyxs.json"), &to.join("nyxs.json"));
        }
    }
    for list in ["installed_plugins.json", "known_marketplaces.json"] {
        point_to_own_plugins(&video.join("plugins").join(list));
    }
}

/// The lists of plugins name each one's folder whole: in the copy it's the copied one.
fn point_to_own_plugins(list: &Path) {
    let Ok(text) = fs::read_to_string(list) else {
        return;
    };
    let own = with_own_plugins(&text);
    if own != text {
        if let Err(e) = crate::agent::text_io::write_atomic(list, own.as_bytes()) {
            note(format!(
                "first copy: couldn't change {}: {e}",
                list.display()
            ));
        }
    }
}

fn with_own_plugins(json: &str) -> String {
    let (code, video) = (AppKind::Code.dir_name(), AppKind::Video.dir_name());
    let mut out = json.to_string();
    // As the list may have them: with either separator, a backslash written twice in JSON.
    for sep in ["/", "\\\\"] {
        out = out.replace(
            &format!("{sep}{code}{sep}plugins"),
            &format!("{sep}{video}{sep}plugins"),
        );
    }
    out
}

/// The chats with a video, of every project of every account. Returns how many.
fn copy_chats(code: &Path, video: &Path) -> usize {
    let mut chats = 0;
    let roots = std::iter::once((code.join("projects"), video.join("projects"))).chain(
        accounts(code).into_iter().filter_map(|account| {
            let to = video.join("accounts").join(account.file_name()?);
            Some((account.join("projects"), to.join("projects")))
        }),
    );
    for (from, to) in roots {
        for project in fs::read_dir(&from).into_iter().flatten().flatten() {
            let dir = project.path();
            // One kept as a backup after it took a new name: its chats are in the new one.
            if dir.is_dir() && !crate::project_paths::is_moved_data_dir(&dir) {
                chats += copy_project_chats(&dir, &to.join(project.file_name()));
            }
        }
    }
    chats
}

fn copy_project_chats(from: &Path, to: &Path) -> usize {
    let mut chats = 0;
    for entry in fs::read_dir(from).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(".meta.json") else {
            continue;
        };
        if !fs::read(entry.path()).is_ok_and(|meta| is_about_a_video(&meta)) {
            continue;
        }
        // The transcript first: a chat is listed by its files, and one without it would be empty.
        for file in [
            format!("{id}.jsonl"),
            format!("{id}.cleared.json"),
            name.clone(),
        ] {
            copy_one(&from.join(&file), &to.join(&file));
        }
        let backups = Path::new("file-history").join(id);
        copy_folder(&from.join(&backups), &to.join(&backups));
        chats += 1;
    }
    chats
}

/// Whether a chat's meta names a video project.
fn is_about_a_video(meta: &[u8]) -> bool {
    const FIELD: &str = "videoProject";
    // Most chats have none, and a meta can be megabytes: those aren't parsed.
    if !meta.windows(FIELD.len()).any(|w| w == FIELD.as_bytes()) {
        return false;
    }
    serde_json::from_slice::<serde_json::Value>(meta).is_ok_and(|meta| match &meta[FIELD] {
        serde_json::Value::Null | serde_json::Value::Bool(false) => false,
        serde_json::Value::String(s) => !s.is_empty(),
        _ => true,
    })
}

/// Where the page's storage (localStorage) is, in Nyxs Code and in Nyxs Video. The page has the
/// same address in both, so the second reads it as its own.
fn storage_folders(code_identifier: &str) -> Vec<(PathBuf, PathBuf)> {
    if cfg!(target_os = "macos") {
        // WKWebView keeps it by the bundle's identifier, one for both apps, and a page with a
        // profile of its own (`video_window::PROFILE`) in a folder named after it.
        let Some(home) = dirs::home_dir() else {
            return Vec::new();
        };
        let webkit = home.join("Library/WebKit").join(code_identifier);
        let own = webkit
            .join("WebsiteDataStore")
            .join(uuid(&crate::video_window::PROFILE));
        return vec![(webkit.join("WebsiteData/Default"), own.join("Origins"))];
    }
    let folder = |kind: AppKind| {
        crate::test_data_dir::webview_dir(kind).or_else(|| {
            let id = match kind {
                AppKind::Code => code_identifier.to_string(),
                AppKind::Video => app_kind::video_identifier(code_identifier),
            };
            dirs::data_local_dir().map(|d| d.join(id))
        })
    };
    let (Some(code), Some(video)) = (folder(AppKind::Code), folder(AppKind::Video)) else {
        return Vec::new();
    };
    // WebKitGTK has kept it in one or the other, by its version.
    let inside: &[&str] = if cfg!(windows) {
        &["EBWebView/Default/Local Storage"]
    } else {
        &["localstorage", "storage"]
    };
    inside
        .iter()
        .map(|p| (code.join(p), video.join(p)))
        .collect()
}

/// As macOS writes an identifier's bytes.
fn uuid(id: &[u8; 16]) -> String {
    let hex: String = id.iter().map(|b| format!("{b:02X}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

/// Copies the page's storage whole or not at all: its files refer to each other. Nyxs Code may be
/// writing it; what is read is as it was at some moment, and the browser drops a last entry cut
/// short as it does after a crash.
fn copy_storage(from: &Path, to: &Path) {
    if !from.is_dir() || to.exists() {
        return;
    }
    let aside = to.with_extension("copying");
    let _ = fs::remove_dir_all(&aside);
    let copied = copy_storage_files(from, &aside).and_then(|()| fs::rename(&aside, to));
    match copied {
        Ok(()) => note("first copy: the page's storage".into()),
        Err(e) => {
            let _ = fs::remove_dir_all(&aside);
            note(format!("first copy: couldn't copy {}: {e}", from.display()));
        }
    }
}

fn copy_storage_files(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        if entry.file_type()?.is_dir() {
            copy_storage_files(&src, &dst)?;
        } else if entry.file_name() != STORAGE_LOCK {
            match fs::copy(&src, &dst) {
                // Gone between the listing and the copy: the browser tidies its files as it writes.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                other => {
                    other?;
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);

    impl Temp {
        fn new(tag: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("nyxs-first-copy-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Temp(dir)
        }

        fn write(&self, path: &str, text: &str) {
            let file = self.0.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }

        fn read(&self, path: &str) -> Option<String> {
            fs::read_to_string(self.0.join(path)).ok()
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn only_the_chats_about_videos_come_with_all_their_files() {
        let t = Temp::new("chats");
        let project = "code/accounts/7/projects/c--w-1a2b3c4d5e";
        t.write(
            &format!("{project}/film.meta.json"),
            r#"{"title":"Film","videoProject":"intro"}"#,
        );
        t.write(&format!("{project}/film.jsonl"), "{}\n");
        t.write(&format!("{project}/film.cleared.json"), "[]");
        t.write(&format!("{project}/file-history/film/a@v1"), "old");
        t.write(
            &format!("{project}/plain.meta.json"),
            r#"{"title":"videoProject"}"#,
        );
        t.write(&format!("{project}/plain.jsonl"), "{}\n");
        t.write(
            &format!("{project}/none.meta.json"),
            r#"{"videoProject":null}"#,
        );
        t.write("code/projects/old/x.meta.json", r#"{"videoProject":"a"}"#);
        t.write("code/projects/old/.nyxs-moved-to", "new");
        t.write(
            "code/projects/early/y.meta.json",
            r#"{"videoProject":{"slug":"a"}}"#,
        );

        assert_eq!(copy_chats(&t.0.join("code"), &t.0.join("video")), 2);
        let to = project.replacen("code", "video", 1);
        for file in ["film.meta.json", "film.jsonl", "film.cleared.json"] {
            assert!(t.read(&format!("{to}/{file}")).is_some(), "{file}");
        }
        assert_eq!(
            t.read(&format!("{to}/file-history/film/a@v1")).as_deref(),
            Some("old")
        );
        assert!(t.read(&format!("{to}/plain.jsonl")).is_none());
        assert!(t.read(&format!("{to}/none.meta.json")).is_none());
        assert!(t.read("video/projects/early/y.meta.json").is_some());
        assert!(!t.0.join("video/projects/old").exists());
        // Nyxs Code keeps all of its own.
        assert!(t.read(&format!("{project}/film.jsonl")).is_some());
    }

    #[test]
    fn a_copied_file_keeps_its_date_and_one_already_there_stays() {
        let t = Temp::new("files");
        t.write("a", "code");
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(90 * 86_400);
        fs::File::options()
            .write(true)
            .open(t.0.join("a"))
            .and_then(|f| f.set_modified(old))
            .unwrap();
        copy_one(&t.0.join("a"), &t.0.join("sub/b"));
        let date = |p: &str| fs::metadata(t.0.join(p)).unwrap().modified().unwrap();
        assert_eq!(date("sub/b"), date("a"));
        t.write("sub/b", "mine");
        copy_one(&t.0.join("a"), &t.0.join("sub/b"));
        assert_eq!(t.read("sub/b").as_deref(), Some("mine"));
    }

    #[test]
    fn the_settings_and_the_users_additions_come_and_the_plugins_are_its_own() {
        let t = Temp::new("config");
        t.write("code/settings.json", "{}");
        t.write("code/skills/review/SKILL.md", "x");
        t.write("code/accounts/7/nyxs.json", "{}");
        t.write("code/mcp-bridge-token", "secret");
        t.write(
            "code/plugins/installed_plugins.json",
            r#"{"a":"C:\\Users\\me\\.nyxs\\plugins\\cache\\a","b":"/home/me/.nyxs/plugins/cache/b"}"#,
        );
        copy_config(&t.0.join("code"), &t.0.join("video"));
        for file in [
            "settings.json",
            "skills/review/SKILL.md",
            "accounts/7/nyxs.json",
        ] {
            assert!(t.read(&format!("video/{file}")).is_some(), "{file}");
        }
        assert!(t.read("video/mcp-bridge-token").is_none());
        assert_eq!(
            t.read("video/plugins/installed_plugins.json").unwrap(),
            r#"{"a":"C:\\Users\\me\\.nyxs-video\\plugins\\cache\\a","b":"/home/me/.nyxs-video/plugins/cache/b"}"#
        );
    }

    #[test]
    fn the_pages_storage_comes_whole_and_only_where_there_is_none() {
        let t = Temp::new("storage");
        t.write("from/leveldb/000005.ldb", "data");
        t.write("from/leveldb/CURRENT", "MANIFEST-1");
        t.write("from/leveldb/LOCK", "");
        let (from, to) = (t.0.join("from"), t.0.join("app/Local Storage"));
        copy_storage(&from, &to);
        assert_eq!(
            t.read("app/Local Storage/leveldb/000005.ldb").as_deref(),
            Some("data")
        );
        assert!(!to.join("leveldb/LOCK").exists());
        assert_eq!(fs::read_dir(t.0.join("app")).unwrap().count(), 1);
        t.write("from/leveldb/000006.log", "later");
        copy_storage(&from, &to);
        assert!(!to.join("leveldb/000006.log").exists());
    }

    #[test]
    fn writes_an_identifier_as_macos_does() {
        let id: [u8; 16] = std::array::from_fn(|i| i as u8 * 0x11);
        assert_eq!(uuid(&id), "00112233-4455-6677-8899-AABBCCDDEEFF");
    }
}
