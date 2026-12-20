//! The undo steps of a video, as a journal (`steps.jsonl`): each save adds a line with the steps that
//! went and came since the one before, and the name of the document they lead to. A step is only what
//! changed (`src/lib/video/timelinePatch.ts`), so a line is small and a save doesn't rewrite the rest.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use super::{digest, read_object};

/// As many as the editor keeps.
const MOST_STEPS: usize = 200;
/// What the steps may weigh together; the oldest go first.
const MOST_BYTES: usize = 4 * 1024 * 1024;
/// From this size the journal is written again with only what still counts.
const LONG: u64 = 8 * 1024 * 1024;
const MANY_LINES: usize = 2000;

/// What a save changes in the journal, in both stacks: how many steps go from the top, and which come.
#[derive(Deserialize, Default)]
pub struct Delta {
    /// The document the caller's steps start from: the last one it wrote down.
    pub from: Option<String>,
    /// The whole stacks, whatever the journal had.
    #[serde(default)]
    pub reset: bool,
    pub pop: usize,
    pub push: Vec<Box<RawValue>>,
    pub rpop: usize,
    pub rpush: Vec<Box<RawValue>>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Appended {
    /// The document's name, for the next delta's `from`.
    pub head: String,
    /// Somebody else wrote in the journal: nothing was added, and the next delta has to be a reset.
    pub stale: bool,
}

#[derive(Serialize, Default)]
pub struct Stored {
    pub head: Option<String>,
    pub past: Vec<Box<RawValue>>,
    pub future: Vec<Box<RawValue>>,
    /// The document the steps lead to, when the one on disk is another: it was changed outside.
    pub outside: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Line {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    x: bool,
    #[serde(default)]
    p: usize,
    #[serde(default)]
    u: Vec<Box<RawValue>>,
    #[serde(default)]
    q: usize,
    #[serde(default)]
    r: Vec<Box<RawValue>>,
    /// The document's name.
    h: String,
}

#[derive(Default)]
struct Stacks {
    past: Vec<Box<RawValue>>,
    future: Vec<Box<RawValue>>,
}

impl Stacks {
    fn apply(&mut self, line: Line) {
        if line.x {
            *self = Self::default();
        }
        self.past.truncate(self.past.len().saturating_sub(line.p));
        self.past.extend(line.u);
        self.future
            .truncate(self.future.len().saturating_sub(line.q));
        self.future.extend(line.r);
    }

    /// Only what is worth keeping: the newest steps.
    fn trim(&mut self) {
        for stack in [&mut self.past, &mut self.future] {
            let mut bytes = 0;
            let keep = stack
                .iter()
                .rev()
                .take(MOST_STEPS)
                .take_while(|s| {
                    bytes += s.get().len();
                    bytes <= MOST_BYTES
                })
                .count();
            stack.drain(..stack.len() - keep);
        }
    }
}

fn file(dir: &Path) -> PathBuf {
    dir.join("steps.jsonl")
}

type Ends = HashMap<PathBuf, (u64, Option<String>)>;

/// How long each journal was when we last wrote or read it, and the document it ended on: another
/// Nyxs writing in it shows as another length.
fn known() -> MutexGuard<'static, Ends> {
    static K: OnceLock<Mutex<Ends>> = OnceLock::new();
    K.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn length(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |m| m.len())
}

/// The journal's whole lines, up to the first one that can't be read, and where they end. Read as
/// bytes: a line cut inside a letter isn't text.
fn whole_lines(bytes: &[u8]) -> (Vec<Line>, usize) {
    let mut end = 0;
    let lines = bytes
        .split_inclusive(|b| *b == b'\n')
        .take_while(|l| l.ends_with(b"\n"))
        .map_while(|l| {
            let line = serde_json::from_slice(l).ok()?;
            end += l.len();
            Some(line)
        })
        .collect();
    (lines, end)
}

fn lines(path: &Path) -> Vec<Line> {
    whole_lines(&fs::read(path).unwrap_or_default()).0
}

/// The lines of a journal that is going to be written in: what a cut left after the last whole one
/// goes, or the next line would be written on the end of it and lost too, with all that follow.
fn mended(path: &Path) -> Vec<Line> {
    let bytes = fs::read(path).unwrap_or_default();
    let (lines, end) = whole_lines(&bytes);
    if end < bytes.len() {
        log::info!("video: {} had a line cut short", path.display());
        let cut = fs::OpenOptions::new()
            .write(true)
            .open(path)
            .and_then(|f| f.set_len(end as u64));
        if let Err(e) = cut {
            log::info!("video: couldn't mend {}: {e}", path.display());
        }
    }
    lines
}

fn last_head(path: &Path) -> Option<String> {
    if let Some((len, head)) = known().get(path) {
        if *len == length(path) {
            return head.clone();
        }
    }
    let head = mended(path).pop().map(|l| l.h);
    known().insert(path.to_path_buf(), (length(path), head.clone()));
    head
}

fn rewrite(path: &Path, mut stacks: Stacks, head: &str) -> Result<(), String> {
    stacks.trim();
    let line = Line {
        x: true,
        p: 0,
        u: stacks.past,
        q: 0,
        r: stacks.future,
        h: head.to_string(),
    };
    let mut text = serde_json::to_string(&line).map_err(|e| e.to_string())?;
    text.push('\n');
    let fail = |e: std::io::Error| format!("Couldn't write {}: {e}", path.display());
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(fail)?;
    }
    crate::agent::text_io::write_atomic(path, text.as_bytes()).map_err(fail)?;
    known().insert(path.to_path_buf(), (length(path), Some(head.to_string())));
    Ok(())
}

pub fn append(dir: &Path, head: &str, delta: &Delta) -> Result<Appended, String> {
    let path = file(dir);
    // Also before a reset, which is written after what there is.
    let last = last_head(&path);
    if !delta.reset && delta.from != last {
        return Ok(Appended {
            head: head.to_string(),
            stale: true,
        });
    }
    let line = Line {
        x: delta.reset,
        p: delta.pop,
        u: delta.push.clone(),
        q: delta.rpop,
        r: delta.rpush.clone(),
        h: head.to_string(),
    };
    let mut text = serde_json::to_string(&line).map_err(|e| e.to_string())?;
    text.push('\n');
    let fail = |e: std::io::Error| format!("Couldn't write {}: {e}", path.display());
    fs::create_dir_all(dir).map_err(fail)?;
    // Not flushed to the disk: a power cut loses the last steps, never the document.
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut f| f.write_all(text.as_bytes()))
        .map_err(fail)?;
    let now = length(&path);
    known().insert(path.clone(), (now, Some(head.to_string())));
    if now > LONG {
        let mut stacks = Stacks::default();
        lines(&path).into_iter().for_each(|l| stacks.apply(l));
        rewrite(&path, stacks, head)?;
    }
    Ok(Appended {
        head: head.to_string(),
        stale: false,
    })
}

/// Whether the journal ever led to this document.
pub fn knows(dir: &Path, head: &str) -> bool {
    lines(&file(dir)).iter().any(|l| l.h == head)
}

/// The steps that lead to the document on disk (`head`). Closed in the middle of a save, the last
/// line may be of a document that was never written: the steps are those of the one before.
pub fn open(dir: &Path, head: &str) -> Stored {
    let path = file(dir);
    let all = mended(&path);
    let count = all.len();
    let Some(last) = all.last().map(|l| l.h.clone()) else {
        known().remove(&path);
        // Nothing in it can be read: the next save starts another.
        let _ = fs::remove_file(&path);
        return Stored::default();
    };
    let at = all.iter().rposition(|l| l.h == head);
    let outside = if at.is_some() {
        None
    } else {
        // The document they led to is kept when a version has it, which closing the video makes sure of.
        match read_object(dir, &last).and_then(|b| String::from_utf8(b).ok()) {
            Some(text) if digest(text.as_bytes()) == last => Some(text),
            _ => {
                known().remove(&path);
                let _ = fs::remove_file(&path);
                return Stored::default();
            }
        }
    };
    let upto = at.map_or(count, |i| i + 1);
    let mut stacks = Stacks::default();
    all.into_iter().take(upto).for_each(|l| stacks.apply(l));
    let head = if outside.is_some() {
        last
    } else {
        head.to_string()
    };
    if upto < count || count > MANY_LINES {
        let copy = Stacks {
            past: stacks.past.clone(),
            future: stacks.future.clone(),
        };
        if let Err(e) = rewrite(&path, copy, &head) {
            log::info!("video: {e}");
        }
    } else {
        known().insert(path.clone(), (length(&path), Some(head.clone())));
    }
    stacks.trim();
    Stored {
        head: Some(head),
        past: stacks.past,
        future: stacks.future,
        outside,
    }
}
