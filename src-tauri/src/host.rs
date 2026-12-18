//! `nyxs --host`: Nyxs without a window inside an account's cloud computer, running all its cloud
//! sessions (docs/nube-spec.md, "Canal del host"). The agent loop is the page's (`src/host/`), as
//! in the app; this is what it can't do from there:
//!
//! - the channel: lines of JSON in stdin and stdout. Nothing that writes or reads them may hold the
//!   app up: whoever is on the other end slows down when the network does;
//! - the journals: what the server hasn't confirmed yet and how each turn stands, on disk;
//! - the turns' secrets, only in this process's memory. Each goes to the programs that use it and
//!   to no other: the agent's commands get GitHub's, not the ones of the model's providers;
//! - the notice that the computer is going to sleep (SIGTERM).

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};

use serde::Serialize;
use tokio::sync::mpsc as channel;

/// The most lines handed to the page at once.
const BATCH: usize = 200;

pub const FLAG: &str = "--host";

/// Whether this process is a host. Read from the command line, as `headless::is_headless`.
pub fn active() -> bool {
    static ACTIVE: OnceLock<bool> = OnceLock::new();
    *ACTIVE.get_or_init(|| std::env::args().skip(1).any(|a| a == FLAG))
}

// ── The channel ──────────────────────────────────────────────────────────────

/// What the page gets from `nyxs_host_read`.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Read {
    lines: Vec<String>,
    /// The computer is going to sleep, or whoever started this is gone: save and leave.
    stop: bool,
}

enum Input {
    Line(String),
    Stop,
}

struct Reader {
    rx: channel::Receiver<Input>,
    /// Once told to stop, it stays so.
    stop: bool,
}

impl Reader {
    /// Waits for something, then takes what else is there.
    async fn next(&mut self) -> Read {
        let mut read = Read::default();
        if self.stop {
            read.stop = true;
            return read;
        }
        let mut input = self.rx.recv().await;
        loop {
            match input {
                Some(Input::Line(line)) => read.lines.push(line),
                // No senders left is the same as a stop.
                Some(Input::Stop) | None => {
                    self.stop = true;
                    read.stop = true;
                    return read;
                }
            }
            if read.lines.len() >= BATCH {
                return read;
            }
            match self.rx.try_recv() {
                Ok(more) => input = Some(more),
                Err(_) => return read,
            }
        }
    }
}

/// Reads lines until the end of `input`, which counts as a stop. A line that isn't UTF-8 can't be
/// one of ours: it is dropped, not the channel with it.
fn read_lines(mut input: impl BufRead, tx: &channel::Sender<Input>) {
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match input.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let Ok(line) = std::str::from_utf8(&buf) else {
                    continue;
                };
                let line = line.trim();
                if !line.is_empty() && tx.blocking_send(Input::Line(line.to_string())).is_err() {
                    return;
                }
            }
        }
    }
    let _ = tx.blocking_send(Input::Stop);
}

fn reader() -> &'static tokio::sync::Mutex<Reader> {
    static READER: OnceLock<tokio::sync::Mutex<Reader>> = OnceLock::new();
    READER.get_or_init(|| {
        let (tx, rx) = channel::channel(BATCH);
        let lines = tx.clone();
        std::thread::spawn(move || read_lines(std::io::stdin().lock(), &lines));
        #[cfg(unix)]
        tauri::async_runtime::spawn(async move {
            use tokio::signal::unix::{signal, SignalKind};
            if let Ok(mut term) = signal(SignalKind::terminate()) {
                term.recv().await;
                let _ = tx.send(Input::Stop).await;
            }
        });
        #[cfg(not(unix))]
        drop(tx);
        tokio::sync::Mutex::new(Reader { rx, stop: false })
    })
}

/// The next lines of stdin. Answers when there are some, so the page just asks again.
#[tauri::command]
pub async fn nyxs_host_read() -> Result<Read, String> {
    if !active() {
        return Err("Not a host".into());
    }
    Ok(reader().lock().await.next().await)
}

/// Text on its way out, in bytes.
static PENDING: AtomicUsize = AtomicUsize::new(0);

fn writer() -> &'static mpsc::Sender<Out> {
    static WRITER: OnceLock<mpsc::Sender<Out>> = OnceLock::new();
    WRITER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Out>();
        std::thread::spawn(move || write_out(&rx, &mut std::io::stdout().lock()));
        tx
    })
}

enum Out {
    Text(String),
    /// Answered once everything before it is out.
    Flush(mpsc::Sender<()>),
}

fn write_out(rx: &mpsc::Receiver<Out>, out: &mut impl Write) {
    while let Ok(next) = rx.recv() {
        match next {
            Out::Text(text) => {
                // With nobody at the other end there is nothing to do but go on: what matters is in
                // the journals.
                let _ = out.write_all(text.as_bytes()).and_then(|()| out.flush());
                PENDING.fetch_sub(text.len(), Ordering::Relaxed);
            }
            Out::Flush(done) => {
                let _ = done.send(());
            }
        }
    }
}

/// Queues lines for stdout and answers how many bytes wait to go, for the page to leave out what can
/// be left out (the text as it is written) when the network doesn't keep up.
#[tauri::command(async)]
pub fn nyxs_host_write(lines: Vec<String>) -> Result<usize, String> {
    if !active() {
        return Err("Not a host".into());
    }
    let mut text = String::with_capacity(lines.iter().map(|l| l.len() + 1).sum());
    for line in lines {
        text.push_str(&line);
        text.push('\n');
    }
    if !text.is_empty() {
        PENDING.fetch_add(text.len(), Ordering::Relaxed);
        let _ = writer().send(Out::Text(text));
    }
    Ok(PENDING.load(Ordering::Relaxed))
}

/// Leaves once what was written is out, or after `wait_ms`.
#[tauri::command(async)]
pub fn nyxs_host_exit(app: tauri::AppHandle, code: i32, wait_ms: u64) {
    if !active() {
        return;
    }
    let (tx, rx) = mpsc::channel();
    let _ = writer().send(Out::Flush(tx));
    let _ = rx.recv_timeout(std::time::Duration::from_millis(wait_ms));
    app.exit(code);
}

// ── The journals ─────────────────────────────────────────────────────────────

/// One file per session in `~/.nyxs/cloud-host`. Not under the project's data folder: they belong
/// to the channel with the server, and a session has one before it has a folder.
fn journals_dir() -> Result<PathBuf, String> {
    crate::project_paths::home_dir()
        .map(|home| home.join(".nyxs").join("cloud-host"))
        .ok_or_else(|| "There is no home folder".into())
}

/// The session ids come from outside: only what can be a plain file name.
fn journal_path(dir: &Path, session: &str) -> Result<PathBuf, String> {
    let ok = !session.is_empty()
        && session.len() <= 64
        && session
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok {
        return Err(format!("{session:?} isn't a session id"));
    }
    Ok(dir.join(format!("{session}.jsonl")))
}

fn journal(session: &str) -> Result<PathBuf, String> {
    if !active() {
        return Err("Not a host".into());
    }
    journal_path(&journals_dir()?, session)
}

fn io(what: &str, path: &Path) -> impl Fn(std::io::Error) -> String {
    let path = path.display().to_string();
    let what = what.to_string();
    move |e| format!("Couldn't {what} {path}: {e}")
}

/// The sessions that have a journal.
#[tauri::command(async)]
pub fn nyxs_host_journals() -> Result<Vec<String>, String> {
    if !active() {
        return Err("Not a host".into());
    }
    let dir = journals_dir()?;
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io("list", &dir)(e)),
    };
    let mut out: Vec<String> = entries
        .filter_map(|e| {
            let name = e.ok()?.file_name().into_string().ok()?;
            let session = name.strip_suffix(".jsonl")?;
            journal_path(&dir, session).ok().map(|_| session.into())
        })
        .collect();
    out.sort();
    Ok(out)
}

#[tauri::command(async)]
pub fn nyxs_host_journal_read(session: String) -> Result<String, String> {
    read_journal(&journal(&session)?)
}

fn read_journal(path: &Path) -> Result<String, String> {
    match std::fs::read(path) {
        // A line cut by a crash can end in the middle of a character: only that line is lost.
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(io("read", path)(e)),
    }
}

#[tauri::command(async)]
pub fn nyxs_host_journal_append(session: String, text: String) -> Result<(), String> {
    append_journal(&journal(&session)?, &text)
}

/// Adds whole lines. When the last one was cut by a crash, the new ones start on a line of theirs.
fn append_journal(path: &Path, text: &str) -> Result<(), String> {
    use std::io::{Read as _, Seek, SeekFrom};
    let fail = io("write", path);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(&fail)?;
    }
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .append(true)
        .create(true)
        .open(path)
        .map_err(&fail)?;
    let mut whole = String::new();
    if file.seek(SeekFrom::End(0)).map_err(&fail)? > 0 {
        let mut last = [0u8];
        file.seek(SeekFrom::End(-1)).map_err(&fail)?;
        file.read_exact(&mut last).map_err(&fail)?;
        if last != *b"\n" {
            whole.push('\n');
        }
    }
    whole.push_str(text);
    // In one write, so a crash leaves all of it or a cut end, never holes.
    file.write_all(whole.as_bytes()).map_err(&fail)
}

#[tauri::command(async)]
pub fn nyxs_host_journal_replace(session: String, text: String) -> Result<(), String> {
    let path = journal(&session)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(io("write", &path))?;
    }
    crate::agent::text_io::write_atomic(&path, text.as_bytes()).map_err(io("write", &path))
}

// ── The files on their way to the server ─────────────────────────────────────
//
// `cloud-host/files/<session>/<id>`: what an event names (an image of a reply) goes before it, and
// again if the channel is cut. A copy, because the agent may write over the original meanwhile, or
// delete it.

/// What the server takes of one file.
const MAX_SENT: usize = 10 * 1024 * 1024;
/// The largest picture worth reading to make it fit.
const MAX_PICTURE: u64 = 60 * 1024 * 1024;

#[derive(Serialize, Debug, PartialEq)]
pub struct KeptImage {
    name: String,
    mime: &'static str,
    size: usize,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Piece {
    size: u64,
    /// In base64.
    data: String,
}

fn files_dir(session: &str) -> Result<PathBuf, String> {
    let dir = journals_dir()?.join("files");
    if !active() {
        return Err("Not a host".into());
    }
    folder_of(&dir, session)
}

/// The same check as a journal's, for a folder of the session or a file of it.
fn folder_of(dir: &Path, id: &str) -> Result<PathBuf, String> {
    journal_path(dir, id).map(|_| dir.join(id))
}

/// Pictures by their content: a reply can name any file, and only these may leave the computer.
fn image_type(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    let webp = bytes.len() > 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP";
    match bytes {
        [0xFF, 0xD8, 0xFF, ..] => Some(("image/jpeg", "jpg")),
        [0x89, b'P', b'N', b'G', ..] => Some(("image/png", "png")),
        [b'G', b'I', b'F', b'8', ..] => Some(("image/gif", "gif")),
        [b'B', b'M', ..] if bytes.len() > 26 => Some(("image/bmp", "bmp")),
        _ if webp => Some(("image/webp", "webp")),
        _ => None,
    }
}

/// Keeps a picture to send it, as `id`. The error is why it can't: `gone` or `too_large`.
#[tauri::command(async)]
pub fn nyxs_host_keep_image(
    session: String,
    id: String,
    path: String,
) -> Result<KeptImage, String> {
    let to = folder_of(&files_dir(&session)?, &id)?;
    keep_image(Path::new(&path), &to, MAX_SENT)
}

fn keep_image(from: &Path, to: &Path, max: usize) -> Result<KeptImage, String> {
    let gone = |_| "gone".to_string();
    let meta = std::fs::metadata(from).map_err(gone)?;
    if !meta.is_file() || meta.len() == 0 {
        return Err("gone".into());
    }
    if meta.len() > MAX_PICTURE {
        return Err("too_large".into());
    }
    let mut bytes = std::fs::read(from).map_err(gone)?;
    let (mut mime, _) = image_type(&bytes).ok_or("gone")?;
    let mut name = from
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if bytes.len() > max {
        bytes = crate::agent::shrink_image::shrink(&bytes, max).map_err(|_| "too_large")?;
        if bytes.len() > max {
            return Err("too_large".into());
        }
        mime = "image/jpeg";
        let stem = from.file_stem().map(|n| n.to_string_lossy().into_owned());
        name = format!("{}.jpg", stem.unwrap_or_else(|| "image".into()));
    }
    write_kept(to, &bytes)?;
    Ok(KeptImage {
        name,
        mime,
        size: bytes.len(),
    })
}

fn write_kept(to: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir).map_err(io("make", dir))?;
    }
    crate::agent::text_io::write_atomic(to, bytes).map_err(io("write", to))
}

/// Keeps bytes the page has, in base64: the next piece of a file, that starts over at `offset` 0.
#[tauri::command(async)]
pub fn nyxs_host_keep_file(
    session: String,
    id: String,
    offset: u64,
    data: String,
    last: bool,
) -> Result<(), String> {
    let to = folder_of(&files_dir(&session)?, &id)?;
    keep_piece(&to, offset, &data, last)
}

/// The pieces gather aside: one cut halfway never passes for the file.
fn keep_piece(to: &Path, offset: u64, data: &str, last: bool) -> Result<(), String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| format!("Not base64: {e}"))?;
    let part = to.with_extension("part");
    let fail = io("write", &part);
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir).map_err(&fail)?;
    }
    let mut open = std::fs::OpenOptions::new();
    if offset == 0 {
        open.write(true).create(true).truncate(true);
    } else {
        open.append(true);
    }
    let mut file = open.open(&part).map_err(&fail)?;
    if file.metadata().map_err(&fail)?.len() != offset {
        return Err(format!("{} isn't at {offset}", part.display()));
    }
    file.write_all(&bytes).map_err(&fail)?;
    if last {
        file.sync_all().map_err(&fail)?;
        drop(file);
        std::fs::rename(&part, to).map_err(io("write", to))?;
    }
    Ok(())
}

/// Up to `len` bytes of a kept file. None when it isn't here: the server has it already.
#[tauri::command(async)]
pub fn nyxs_host_file(
    session: String,
    id: String,
    offset: u64,
    len: usize,
) -> Result<Option<Piece>, String> {
    read_piece(&folder_of(&files_dir(&session)?, &id)?, offset, len)
}

fn read_piece(path: &Path, offset: u64, len: usize) -> Result<Option<Piece>, String> {
    use base64::Engine as _;
    use std::io::{Read as _, Seek, SeekFrom};
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io("read", path)(e)),
    };
    let size = file.metadata().map_err(io("read", path))?.len();
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(offset))
        .and_then(|_| file.take(len.min(MAX_SENT) as u64).read_to_end(&mut bytes))
        .map_err(io("read", path))?;
    Ok(Some(Piece {
        size,
        data: base64::engine::general_purpose::STANDARD.encode(&bytes),
    }))
}

/// Deletes the session's kept files: the ones of `ids`, or all of them but `but`.
#[tauri::command(async)]
pub fn nyxs_host_forget_files(
    session: String,
    ids: Option<Vec<String>>,
    but: Option<Vec<String>>,
) -> Result<(), String> {
    forget_files(&files_dir(&session)?, ids, &but.unwrap_or_default())
}

fn forget_files(dir: &Path, ids: Option<Vec<String>>, but: &[String]) -> Result<(), String> {
    let Some(ids) = ids else {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return Ok(());
        };
        for entry in entries.flatten() {
            if !but.contains(&entry.file_name().to_string_lossy().into_owned()) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
        let _ = std::fs::remove_dir(dir); // only when nothing is left
        return Ok(());
    };
    for id in ids {
        let _ = std::fs::remove_file(folder_of(dir, &id)?);
    }
    Ok(())
}

// ── The projects ─────────────────────────────────────────────────────────────
//
// `~/projects/<name>`, where the user finds them too. A clone is made aside and moved there whole:
// one cut by a crash never passes for the repository.

fn projects_dir() -> Result<PathBuf, String> {
    if !active() {
        return Err("Not a host".into());
    }
    crate::project_paths::home_dir()
        .map(|home| home.join("projects"))
        .ok_or_else(|| "There is no home folder".into())
}

/// `name` in the projects folder, or the folder itself without one. Only a plain name: what makes it
/// comes from outside.
fn project_path(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() {
        return Ok(dir.to_path_buf());
    }
    let ok = name.len() <= 100
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !ok {
        return Err(format!("{name:?} isn't a folder name"));
    }
    Ok(dir.join(name))
}

/// Where a project is, or would be. The folder of all of them is made; its own only with `create`.
#[tauri::command(async)]
pub fn nyxs_host_project_dir(name: String, create: bool) -> Result<String, String> {
    let dir = projects_dir()?;
    let path = project_path(&dir, &name)?;
    let made = if create { &path } else { &dir };
    std::fs::create_dir_all(made).map_err(io("make", made))?;
    Ok(path.to_string_lossy().into_owned())
}

fn clone_path(dir: &Path, session: &str) -> Result<PathBuf, String> {
    // The same check as a journal's: it names a file too.
    journal_path(dir, session).map(|_| dir.join(format!(".cloning-{session}")))
}

/// A place to clone into, without what an earlier clone that was cut left there.
#[tauri::command(async)]
pub fn nyxs_host_clone_dir(session: String) -> Result<String, String> {
    let path = clone_path(&projects_dir()?, &session)?;
    if path.exists() {
        std::fs::remove_dir_all(&path).map_err(io("remove", &path))?;
    }
    Ok(path.to_string_lossy().into_owned())
}

/// Moves a clone that is whole to its name. None when that name is taken.
#[tauri::command(async)]
pub fn nyxs_host_clone_done(session: String, name: String) -> Result<Option<String>, String> {
    let dir = projects_dir()?;
    adopt_clone(&clone_path(&dir, &session)?, &project_path(&dir, &name)?)
}

fn adopt_clone(from: &Path, to: &Path) -> Result<Option<String>, String> {
    // An empty folder is as good as none.
    let _ = std::fs::remove_dir(to);
    if to.exists() {
        return Ok(None);
    }
    std::fs::rename(from, to).map_err(io("move the clone to", to))?;
    Ok(Some(to.to_string_lossy().into_owned()))
}

// ── The turns' secrets ───────────────────────────────────────────────────────

/// By the name the server gives them (`ANTHROPIC_API_KEY`, `GITHUB_TOKEN`…).
static SECRETS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn secret(name: &str) -> Option<String> {
    SECRETS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()?
        .get(name)
        .filter(|v| !v.trim().is_empty())
        .cloned()
}

/// Takes the turn's secrets, in place of the ones before: a key the user removed is gone.
#[tauri::command]
pub fn nyxs_host_secrets(items: HashMap<String, String>) -> Result<(), String> {
    if !active() {
        return Err("Not a host".into());
    }
    *SECRETS.lock().unwrap_or_else(|e| e.into_inner()) = Some(items);
    // The page saved the last ones where it looks for a provider's key.
    crate::headless::forget_provider_secrets();
    Ok(())
}

/// A provider's key, where the app would look in the keychain.
pub fn provider_secret(account: &str) -> Option<String> {
    crate::headless::secret_env_names(account)
        .iter()
        .find_map(|name| secret(name))
}

/// Who a process is started for, which decides what it gets.
#[derive(Clone, Copy, PartialEq)]
pub enum For {
    /// A command of the agent, git or gh.
    Commands,
    ClaudeCode,
    Codex,
    OtherCli,
}

impl For {
    /// An agent CLI, by its program.
    pub fn cli(bin: &Path) -> Self {
        match bin.file_stem().and_then(|s| s.to_str()) {
            Some("codex") => Self::Codex,
            _ => Self::OtherCli,
        }
    }
}

fn names_for(who: For) -> &'static [(&'static str, &'static str)] {
    // gh reads either name; git asks gh for it (the image sets it as the credential helper).
    const GITHUB: (&str, &str) = ("GITHUB_TOKEN", "GITHUB_TOKEN");
    match who {
        For::Commands | For::OtherCli => &[GITHUB],
        For::ClaudeCode => &[
            GITHUB,
            ("CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"),
        ],
        For::Codex => &[
            GITHUB,
            ("OPENAI_API_KEY", "OPENAI_API_KEY"),
            ("CODEX_API_KEY", "OPENAI_API_KEY"),
        ],
    }
}

/// Adds to a process the secrets it needs. Does nothing outside a host.
pub fn lend(cmd: &mut Command, who: For) {
    if !active() {
        return;
    }
    for (var, name) in names_for(who) {
        if let Some(value) = secret(name) {
            cmd.env(var, value);
        }
    }
}

/// Also tells git how to sign in to GitHub with it, for what Nyxs itself sends: the value stays in the
/// environment, never in an argument.
pub fn lend_git(cmd: &mut Command) {
    if !active() || secret("GITHUB_TOKEN").is_none() {
        return;
    }
    lend(cmd, For::Commands);
    sign_in_to_github(cmd);
}

fn sign_in_to_github(cmd: &mut Command) {
    const HELPER: &str = "!f() { test \"$1\" = get || exit 0; echo username=x-access-token; echo \"password=$GITHUB_TOKEN\"; }; f";
    // The empty ones drop whatever other helper there was.
    let config = [
        ("credential.helper", ""),
        ("credential.https://github.com.helper", ""),
        ("credential.https://github.com.helper", HELPER),
    ];
    cmd.env("GIT_CONFIG_COUNT", config.len().to_string());
    for (i, (key, value)) in config.iter().enumerate() {
        cmd.env(format!("GIT_CONFIG_KEY_{i}"), key);
        cmd.env(format!("GIT_CONFIG_VALUE_{i}"), value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(input: &[u8]) -> Vec<Read> {
        let (tx, rx) = channel::channel(BATCH);
        let owned = input.to_vec();
        let thread = std::thread::spawn(move || read_lines(std::io::Cursor::new(owned), &tx));
        let mut reader = Reader { rx, stop: false };
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let mut out = Vec::new();
        loop {
            let next = runtime.block_on(reader.next());
            let stop = next.stop;
            out.push(next);
            if stop {
                break;
            }
        }
        thread.join().unwrap();
        // Told to stop, it never waits again.
        assert!(runtime.block_on(reader.next()).stop);
        out
    }

    fn lines(reads: &[Read]) -> Vec<&str> {
        reads
            .iter()
            .flat_map(|r| r.lines.iter().map(String::as_str))
            .collect()
    }

    #[test]
    fn stdin_is_read_by_lines_and_its_end_is_a_stop() {
        let got = read("{\"a\":1}\r\n\n  \n{\"b\":\"ñ🦝\"}\nno newline at the end".as_bytes());
        assert_eq!(
            lines(&got),
            ["{\"a\":1}", "{\"b\":\"ñ🦝\"}", "no newline at the end"]
        );
        assert!(got.last().unwrap().stop);
    }

    #[test]
    fn a_line_that_is_not_text_does_not_take_the_channel_with_it() {
        assert_eq!(lines(&read(b"one\n\xff\xfe\ntwo\n")), ["one", "two"]);
    }

    #[test]
    fn more_lines_than_fit_at_once_all_arrive_in_order() {
        let many: Vec<String> = (0..1000).map(|i| i.to_string()).collect();
        let got = read(many.join("\n").as_bytes());
        assert!(got.iter().all(|r| r.lines.len() <= BATCH));
        assert_eq!(lines(&got), many);
    }

    #[test]
    fn what_is_written_goes_out_in_order_also_when_nobody_reads() {
        struct Broken;
        impl Write for Broken {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        for broken in [false, true] {
            let (tx, rx) = mpsc::channel();
            for text in ["a\n", "b\n"] {
                PENDING.fetch_add(text.len(), Ordering::Relaxed);
                tx.send(Out::Text(text.into())).unwrap();
            }
            let (done, flushed) = mpsc::channel();
            tx.send(Out::Flush(done)).unwrap();
            drop(tx);
            let mut out = Vec::new();
            if broken {
                write_out(&rx, &mut Broken);
            } else {
                write_out(&rx, &mut out);
                assert_eq!(out, b"a\nb\n");
            }
            flushed.recv().unwrap();
        }
    }

    #[test]
    fn a_journal_is_only_a_plain_file_of_its_folder() {
        let dir = Path::new("base");
        assert_eq!(
            journal_path(dir, "quiet-cooking_crayon7").unwrap(),
            dir.join("quiet-cooking_crayon7.jsonl")
        );
        for bad in ["", "..", "a/b", "a\\b", "a.b", "é", &"x".repeat(65)] {
            assert!(journal_path(dir, bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_journal_grows_by_lines_and_survives_one_that_was_cut() {
        let dir = std::env::temp_dir().join(format!("nyxs-host-{}", std::process::id()));
        let path = dir.join("s.jsonl");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(read_journal(&path).unwrap(), "");
        append_journal(&path, "{\"n\":1}\n").unwrap();
        append_journal(&path, "{\"n\":2}\n").unwrap();
        assert_eq!(read_journal(&path).unwrap(), "{\"n\":1}\n{\"n\":2}\n");
        // A crash in the middle of a write, and of a character.
        let mut bytes = std::fs::read(&path).unwrap();
        bytes.extend_from_slice(b"{\"n\":3,\"t\":\"\xf0\x9f");
        std::fs::write(&path, bytes).unwrap();
        append_journal(&path, "{\"n\":4}\n").unwrap();
        let text = read_journal(&path).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(
            [lines[0], lines[1], lines[3]],
            ["{\"n\":1}", "{\"n\":2}", "{\"n\":4}"]
        );
        assert_eq!(lines.len(), 4);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_picture_is_kept_as_it_was_and_only_a_picture() {
        let dir = std::env::temp_dir().join(format!("nyxs-host-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // A picture of noise, that weighs: 200x200 in a BMP no larger than it says.
        let mut pixels = Vec::new();
        for i in 0..200u32 * 200 * 3 {
            pixels.push((i.wrapping_mul(2_654_435_761) >> 13) as u8);
        }
        let from = dir.join("shot one.jpg");
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, 95)
            .encode(&pixels, 200, 200, jpeg_encoder::ColorType::Rgb)
            .unwrap();
        std::fs::write(&from, &jpeg).unwrap();
        let kept = folder_of(&dir.join("files"), "f1").unwrap();

        let image = keep_image(&from, &kept, MAX_SENT).unwrap();
        assert_eq!(
            (image.name.as_str(), image.mime, image.size),
            ("shot one.jpg", "image/jpeg", jpeg.len())
        );
        // The agent writes over it: what is sent is what the reply showed.
        std::fs::write(&from, b"other").unwrap();
        assert_eq!(std::fs::read(&kept).unwrap(), jpeg);
        std::fs::write(&from, &jpeg).unwrap();
        // Too large goes smaller, or not at all.
        let small = keep_image(&from, &kept, jpeg.len() / 2).unwrap();
        assert!(small.size <= jpeg.len() / 2 && small.size > 0);
        assert_eq!(keep_image(&from, &kept, 10).unwrap_err(), "too_large");
        // Anything else isn't read out, whatever its name is.
        let key = dir.join("key.png");
        std::fs::write(&key, "sk-ant-secret").unwrap();
        assert_eq!(keep_image(&key, &kept, MAX_SENT).unwrap_err(), "gone");
        assert_eq!(keep_image(&dir, &kept, MAX_SENT).unwrap_err(), "gone");
        assert_eq!(
            keep_image(&dir.join("no.png"), &kept, MAX_SENT).unwrap_err(),
            "gone"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_kept_file_is_whole_or_is_not_there() {
        use base64::Engine as _;
        let b64 = |t: &str| base64::engine::general_purpose::STANDARD.encode(t);
        let dir = std::env::temp_dir().join(format!("nyxs-host-pieces-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = folder_of(&dir, "h1").unwrap();
        assert!(folder_of(&dir, "../h1").is_err());
        keep_piece(&path, 0, &b64("hel"), false).unwrap();
        assert_eq!(read_piece(&path, 0, 10).unwrap(), None);
        assert!(keep_piece(&path, 1, &b64("x"), false).is_err());
        // Cut there: it starts over.
        keep_piece(&path, 0, &b64("hello "), false).unwrap();
        keep_piece(&path, 6, &b64("world"), true).unwrap();
        let piece = |at, len| read_piece(&path, at, len).unwrap().unwrap();
        assert_eq!((piece(0, 5).size, piece(0, 5).data), (11, b64("hello")));
        assert_eq!(piece(6, 100).data, b64("world"));
        assert_eq!(piece(11, 100).data, "");
        keep_piece(&folder_of(&dir, "h2").unwrap(), 0, &b64("2"), true).unwrap();
        forget_files(&dir, None, &["h1".into()]).unwrap();
        assert!(path.exists() && !dir.join("h2").exists());
        forget_files(&dir, Some(vec!["h1".into(), "never".into()]), &[]).unwrap();
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_clone_takes_its_name_only_when_it_is_free() {
        let dir = std::env::temp_dir().join(format!("nyxs-host-clone-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let from = clone_path(&dir, "s1").unwrap();
        std::fs::create_dir_all(&from).unwrap();
        std::fs::write(from.join("a"), "1").unwrap();
        let taken = project_path(&dir, "app").unwrap();
        std::fs::create_dir_all(&taken).unwrap();
        std::fs::write(taken.join("mine"), "1").unwrap();
        assert_eq!(adopt_clone(&from, &taken).unwrap(), None);
        assert!(taken.join("mine").exists() && from.join("a").exists());
        let free = project_path(&dir, "app-2").unwrap();
        std::fs::create_dir_all(&free).unwrap();
        assert!(adopt_clone(&from, &free).unwrap().is_some());
        assert!(free.join("a").exists() && !from.exists());
        for bad in ["..", ".git", "a/b", "a\\b", "a b", "ñ"] {
            assert!(project_path(&dir, bad).is_err(), "{bad:?}");
        }
        assert!(clone_path(&dir, "../x").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_signs_in_to_github_and_nowhere_else() {
        let ask = |host: &str| {
            let mut cmd = Command::new("git");
            cmd.args(["credential", "fill"])
                .env("GITHUB_TOKEN", "ghp_test")
                .env("GIT_TERMINAL_PROMPT", "0")
                .env("GIT_ASKPASS", "")
                .env("GCM_INTERACTIVE", "never")
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null());
            sign_in_to_github(&mut cmd);
            let mut child = cmd.spawn().unwrap();
            let asked = format!("protocol=https\nhost={host}\n\n");
            let mut stdin = child.stdin.take().unwrap();
            stdin.write_all(asked.as_bytes()).unwrap();
            drop(stdin);
            String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
        };
        assert!(ask("github.com").contains("password=ghp_test"));
        assert!(!ask("git.example.com").contains("ghp_test"));
    }

    #[test]
    fn each_process_gets_only_the_secrets_it_uses() {
        let names = |who| names_for(who).iter().map(|(_, n)| *n).collect::<Vec<_>>();
        assert_eq!(names(For::Commands), ["GITHUB_TOKEN"]);
        assert_eq!(
            names(For::ClaudeCode),
            ["GITHUB_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]
        );
        let codex = names(For::cli(Path::new("/usr/local/bin/codex")));
        assert!(codex.contains(&"OPENAI_API_KEY") && !codex.contains(&"CLAUDE_CODE_OAUTH_TOKEN"));
        assert_eq!(names(For::cli(Path::new("gemini.cmd"))), ["GITHUB_TOKEN"]);
        // Outside a host (as here) nobody gets anything.
        let mut cmd = Command::new("x");
        lend(&mut cmd, For::ClaudeCode);
        assert_eq!(cmd.get_envs().count(), 0);
    }
}
