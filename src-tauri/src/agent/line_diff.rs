//! The line diff of a file the agent is about to change, for its card in the chat. The same
//! algorithm as `src/lib/lineDiff.ts`, with the same choices where several diffs are equally
//! short: both are checked against `src/lib/__tests__/fixtures/lineDiffCases.json`.

use super::*;
use crate::error::CmdError;
use serde::Deserialize;

/// As in `lineDiff.ts`: the most steps of one search, and the most diagonals of all of them.
const MAX_DIFF_STEPS: usize = 1000;
const MAX_DIFF_WORK: usize = 6_000_000;
/// Unchanged lines around a change.
const CONTEXT_LINES: usize = 3;
/// A diagonal no path is on. (-1 is a real position: before the first line.)
const NONE: i32 = -2;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LineKind {
    Add,
    Del,
    Context,
    Hunk,
}

struct Change<'a> {
    kind: LineKind,
    lines: Vec<&'a str>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct DiffLine {
    #[serde(rename = "type")]
    kind: LineKind,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    ln: Option<usize>,
    #[serde(rename = "newLn", skip_serializing_if = "Option::is_none")]
    new_ln: Option<usize>,
}

struct Route {
    /// Whether each step adds a line of `b` or removes one of `a`.
    steps: Vec<bool>,
    /// Whether it goes to the end of both texts.
    done: bool,
    /// How many diagonals it looked at.
    work: usize,
}

/// The shortest path from `a` to `b` (Myers, forward), or its first `max_steps` steps.
fn shortest_path(a: &[u32], b: &[u32], max_steps: usize) -> Route {
    let (old_len, new_len) = (a.len() as i32, b.len() as i32);
    let most = old_len + new_len;
    let mid = most + 1;
    // How far each diagonal's path got in `a`; diagonal 0 is at `mid`.
    let mut reach = vec![NONE; 2 * most as usize + 3];
    let start = a.iter().zip(b).take_while(|(x, y)| x == y).count() as i32;
    if start == old_len && start == new_len {
        return Route {
            steps: Vec::new(),
            done: true,
            work: 0,
        };
    }
    reach[mid as usize] = start - 1;
    // One bit per step and diagonal, so that the path can be walked back.
    let mut rows = vec![0usize];
    let mut added: Vec<u8> = Vec::new();
    let (mut min, mut max) = (-most, most);
    let mut work = 0;
    let last = most.min(max_steps as i32);
    let (mut best_diagonal, mut best_reach) = (0, -1);
    for step in 1..=last {
        let row = added.len();
        rows.push(row);
        added.resize(row + (step as usize >> 3) + 1, 0);
        let mut d = min.max(-step);
        while d <= max && d <= step {
            work += 1;
            let at = (mid + d) as usize;
            let from_remove = reach[at - 1];
            let from_add = reach[at + 1];
            let can_add = from_add != NONE && from_add >= d && from_add - d < new_len;
            let can_remove = from_remove != NONE && from_remove + 1 < old_len;
            reach[at - 1] = NONE;
            if !can_add && !can_remove {
                reach[at] = NONE;
                d += 2;
                continue;
            }
            let mut o = if !can_remove || (can_add && from_remove < from_add) {
                let i = ((d + step) >> 1) as usize;
                added[row + (i >> 3)] |= 1 << (i & 7);
                from_add + 1
            } else {
                from_remove + 2
            };
            let mut n = o - d;
            while o < old_len && n < new_len && a[o as usize] == b[n as usize] {
                o += 1;
                n += 1;
            }
            if o >= old_len && n >= new_len {
                return Route {
                    steps: walk_back(&added, &rows, step, d),
                    done: true,
                    work,
                };
            }
            reach[at] = o - 1;
            // The furthest along both texts; between two as far, the one that removed more first.
            if step == last
                && (2 * o - d > best_reach || (2 * o - d == best_reach && d > best_diagonal))
            {
                best_reach = 2 * o - d;
                best_diagonal = d;
            }
            // Past an edge of either text there is nothing more to find on that side.
            if o >= old_len {
                max = max.min(d - 1);
            }
            if n >= new_len {
                min = min.max(d + 1);
            }
            d += 2;
        }
    }
    Route {
        steps: walk_back(&added, &rows, last, best_diagonal),
        done: false,
        work,
    }
}

fn walk_back(added: &[u8], rows: &[usize], steps: i32, diagonal: i32) -> Vec<bool> {
    let mut path = vec![false; steps as usize];
    let mut d = diagonal;
    for step in (1..=steps).rev() {
        let i = ((d + step) >> 1) as usize;
        let add = (added[rows[step as usize] + (i >> 3)] >> (i & 7)) & 1 == 1;
        path[step as usize - 1] = add;
        d += if add { 1 } else { -1 };
    }
    path
}

fn push<'a>(changes: &mut Vec<Change<'a>>, kind: LineKind, line: &'a str) {
    match changes.last_mut() {
        Some(last) if last.kind == kind => last.lines.push(line),
        _ => changes.push(Change {
            kind,
            lines: vec![line],
        }),
    }
}

/// What turns `old` into `new`, line by line and in order.
fn diff_lines<'a>(old: &'a str, new: &'a str) -> Vec<Change<'a>> {
    let old_lines: Vec<&'a str> = old.split_inclusive('\n').collect();
    let new_lines: Vec<&'a str> = new.split_inclusive('\n').collect();
    let mut ids: HashMap<&'a str, u32> = HashMap::new();
    let mut ids_of = |lines: &[&'a str]| -> Vec<u32> {
        lines
            .iter()
            .map(|line| {
                let next = ids.len() as u32;
                *ids.entry(*line).or_insert(next)
            })
            .collect()
    };
    let a = ids_of(&old_lines);
    let b = ids_of(&new_lines);
    let mut changes = Vec::new();
    let (mut o, mut n) = (0, 0);
    // Where the search ends; past a long one, before the lines both texts end with.
    let (mut old_end, mut new_end) = (a.len(), b.len());
    // How many lines both have in common from here on.
    let common = |o: usize, n: usize, old_end: usize, new_end: usize| {
        let (rest_a, rest_b) = (&a[o..old_end], &b[n..new_end]);
        rest_a
            .iter()
            .zip(rest_b)
            .take_while(|(x, y)| x == y)
            .count()
    };
    let mut work = 0;
    let mut steps = Vec::new().into_iter();
    let mut done = false;
    loop {
        for _ in 0..common(o, n, old_end, new_end) {
            push(&mut changes, LineKind::Context, new_lines[n]);
            o += 1;
            n += 1;
        }
        match steps.next() {
            Some(true) => {
                push(&mut changes, LineKind::Add, new_lines[n]);
                n += 1;
                continue;
            }
            Some(false) => {
                push(&mut changes, LineKind::Del, old_lines[o]);
                o += 1;
                continue;
            }
            None => {}
        }
        if done || (o == old_end && n == new_end) {
            break;
        }
        // The searches from the second on would remove what both texts end with before adding it
        // back.
        if work > 0 {
            while o < old_end && n < new_end && a[old_end - 1] == b[new_end - 1] {
                old_end -= 1;
                new_end -= 1;
            }
            if o == old_end && n == new_end {
                break;
            }
        }
        if work >= MAX_DIFF_WORK {
            for line in &old_lines[o..old_end] {
                push(&mut changes, LineKind::Del, line);
            }
            for line in &new_lines[n..new_end] {
                push(&mut changes, LineKind::Add, line);
            }
            n = new_end;
            break;
        }
        let route = shortest_path(&a[o..old_end], &b[n..new_end], MAX_DIFF_STEPS);
        work += route.work;
        done = route.done;
        steps = route.steps.into_iter();
    }
    for line in &new_lines[n..] {
        push(&mut changes, LineKind::Context, line);
    }
    changes
}

/// The changes with the lines around them, numbered, and a "⋯" between two stretches. `None` when
/// nothing changes.
fn card_lines(old: &str, new: &str) -> Option<Vec<DiffLine>> {
    let changes = diff_lines(old, new);
    let mut out: Vec<DiffLine> = Vec::new();
    let mut in_hunk = false;
    let (mut old_ln, mut new_ln) = (1, 1);
    for (i, Change { kind, lines }) in changes.iter().enumerate() {
        let context = *kind == LineKind::Context;
        let last = i + 1 == changes.len();
        // Of a run of unchanged lines, the ones next to a change.
        let after = if in_hunk { CONTEXT_LINES } else { 0 };
        let before = if last { 0 } else { CONTEXT_LINES };
        let hidden = if context && lines.len() > after + before {
            after..lines.len() - before
        } else {
            0..0
        };
        for (k, line) in lines.iter().enumerate() {
            if !hidden.contains(&k) {
                out.push(DiffLine {
                    kind: *kind,
                    text: line.strip_suffix('\n').unwrap_or(line).to_string(),
                    ln: Some(if *kind == LineKind::Add {
                        new_ln
                    } else {
                        old_ln
                    }),
                    new_ln: context.then_some(new_ln),
                });
            } else if k == hidden.start && in_hunk && !last {
                out.push(DiffLine {
                    kind: LineKind::Hunk,
                    text: "⋯".into(),
                    ln: None,
                    new_ln: None,
                });
            }
            old_ln += usize::from(*kind != LineKind::Add);
            new_ln += usize::from(*kind != LineKind::Del);
        }
        in_hunk = in_hunk || !context;
    }
    in_hunk.then_some(out)
}

#[derive(Deserialize)]
pub struct FileEdit {
    old_string: String,
    new_string: String,
    #[serde(default)]
    replace_all: bool,
}

/// Each line's leading tabs as two spaces, as the card shows them.
fn spaces_for_tabs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let rest = line.trim_start_matches('\t');
        out.push_str(&"  ".repeat(line.len() - rest.len()));
        out.push_str(rest);
    }
    out
}

fn edits_diff(contents: &str, edits: &[FileEdit]) -> Option<Vec<DiffLine>> {
    let before = spaces_for_tabs(contents);
    let after = edits.iter().fold(before.clone(), |text, e| {
        let (old, new) = (
            spaces_for_tabs(&e.old_string),
            spaces_for_tabs(&e.new_string),
        );
        text.replacen(&old, &new, if e.replace_all { usize::MAX } else { 1 })
    });
    card_lines(&before, &after)
}

/// The text with `\n` endings and without the last one.
fn plain(text: &str) -> String {
    let mut text = text.replace("\r\n", "\n");
    if text.ends_with('\n') {
        text.pop();
    }
    text
}

#[derive(Serialize)]
pub struct EditDiff {
    /// `None`: there's no file to compare with, or nothing in it would change.
    diff: Option<Vec<DiffLine>>,
}

/// What `edits`, or writing `content` over it, would change in a file as it is now. Made here so a
/// long file isn't sent to the page and compared on its thread for the few lines a card shows.
#[tauri::command(async)]
pub fn agent_edit_diff(
    path: String,
    edits: Vec<FileEdit>,
    content: Option<String>,
) -> Result<EditDiff, CmdError> {
    let now = agent_read_text(path, None, None)?
        .map(ReadText::into_text)
        .filter(|text| !text.is_empty())
        .map(|text| plain(&text));
    let diff = now.and_then(|now| match content {
        Some(next) => card_lines(&spaces_for_tabs(&now), &spaces_for_tabs(&plain(&next))),
        None => edits_diff(&now, &edits),
    });
    Ok(EditDiff { diff })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    /// The cases `lineDiff.test.ts` checks too: both languages give the same card.
    #[test]
    fn gives_the_diffs_the_page_gives() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../src/lib/__tests__/fixtures/lineDiffCases.json"
        ))
        .unwrap();
        assert!(cases.len() > 50);
        for case in cases {
            let edits: Vec<FileEdit> = serde_json::from_value(case["edits"].clone()).unwrap();
            let got = edits_diff(case["contents"].as_str().unwrap(), &edits);
            assert!(json!(got) == case["diff"], "{}", case["contents"]);
        }
    }

    #[test]
    fn compares_with_the_file_as_it_is() {
        let path = std::env::temp_dir().join(format!("nyxs-editdiff-{}.txt", std::process::id()));
        let reach = [path.to_string_lossy().to_string()];
        crate::agent::scope::set_scope_roots_for_tests("edit-diff", &reach);
        fs::write(&path, "a\r\n\tb\r\nc\r\n").unwrap();
        let at = path.to_string_lossy().to_string();
        let diff = |content: &str| {
            let got = agent_edit_diff(at.clone(), Vec::new(), Some(content.into())).unwrap();
            json!(got)["diff"].clone()
        };
        assert_eq!(diff("a\n\tb\nc\n"), Value::Null);
        assert_eq!(
            diff("a\n\tb\nd\n"),
            json!([
                { "type": "context", "text": "a", "ln": 1, "newLn": 1 },
                { "type": "context", "text": "  b", "ln": 2, "newLn": 2 },
                { "type": "del", "text": "c", "ln": 3 },
                { "type": "add", "text": "d", "ln": 3 },
            ])
        );
        fs::remove_file(&path).unwrap();
        assert_eq!(diff("new"), Value::Null);
    }
}
