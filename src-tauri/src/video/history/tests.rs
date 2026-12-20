use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};

use super::*;

/// A workspace with a video of two clips, a scene of its own and one media file.
struct Place {
    ws: PathBuf,
}

impl Place {
    fn new(name: &str) -> Self {
        let tmp = std::env::temp_dir();
        std::env::set_var("NYXS_PROJECTS_ROOT", tmp.join("nyxs-test-projects"));
        let ws = tmp.join(format!("nyxs-history-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&ws);
        let p = Self { ws };
        p.write("media/lake.mp4", "lake");
        p.write("scenes/Intro.tsx", "export const Intro = 1;");
        p.write("scenes/lib/tone.ts", "export const tone = 1;");
        p.put(&doc(&[("a", "lake"), ("b", "lake")]));
        p
    }

    fn ws(&self) -> String {
        self.ws.to_string_lossy().into_owned()
    }

    fn project(&self) -> PathBuf {
        self.ws.join("videos").join("trip")
    }

    fn write(&self, rel: &str, text: &str) {
        let file = self.project().join(rel);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn read(&self, rel: &str) -> Option<String> {
        fs::read_to_string(self.project().join(rel)).ok()
    }

    fn put(&self, doc: &Value) {
        fs::create_dir_all(self.project()).unwrap();
        project::write_json(&self.project().join(project::TIMELINE), doc).unwrap();
    }

    fn history(&self) -> PathBuf {
        dir_of(&self.ws(), "trip").unwrap()
    }

    fn save(&self, reason: &str) -> Option<Version> {
        save(&self.ws(), "trip", reason, None).unwrap()
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.ws);
        if let Ok(root) = root(&self.ws()) {
            let _ = fs::remove_dir_all(root.parent().unwrap_or(&root));
        }
    }
}

fn doc(clips: &[(&str, &str)]) -> Value {
    let clips: Vec<Value> = clips
        .iter()
        .enumerate()
        .map(|(i, (id, asset))| json!({ "id": id, "type": "video", "assetId": asset, "from": i * 30, "durationInFrames": 30, "trimStart": 0 }))
        .collect();
    json!({ "version": 1, "assets": [{ "id": "lake", "kind": "video", "src": "media/lake.mp4", "name": "Lake" }], "compositions": [{
        "id": "Main", "name": "Main", "width": 1920, "height": 1080, "fps": 30, "durationInFrames": 60, "background": "#000", "markers": [],
        "tracks": [{ "id": "t", "name": "V", "kind": "video", "clips": clips }]
    }]})
}

fn raw(n: usize) -> Box<serde_json::value::RawValue> {
    serde_json::value::to_raw_value(&json!({ "p": { "v": n }, "t": n })).unwrap()
}

fn delta(from: Option<&str>, pop: usize, push: &[usize]) -> Delta {
    Delta {
        from: from.map(str::to_string),
        pop,
        push: push.iter().map(|n| raw(*n)).collect(),
        ..Delta::default()
    }
}

fn numbers(list: &[Box<serde_json::value::RawValue>]) -> Vec<u64> {
    list.iter()
        .map(|r| {
            serde_json::from_str::<Value>(r.get()).unwrap()["t"]
                .as_u64()
                .unwrap()
        })
        .collect()
}

// Undo steps.

#[test]
fn the_steps_are_there_when_the_video_opens_again() {
    let p = Place::new("steps");
    let (one, two) = (doc(&[("a", "lake")]), doc(&[]));
    let first = append(&p.ws(), "trip", &one, &delta(None, 0, &[1, 2])).unwrap();
    assert!(!first.stale);
    let mut d = delta(Some(&first.head), 1, &[]);
    d.rpush = vec![raw(9)];
    append(&p.ws(), "trip", &two, &d).unwrap();
    p.put(&two);
    let s = open(&p.ws(), "trip").unwrap();
    assert_eq!((numbers(&s.past), numbers(&s.future)), (vec![1], vec![9]));
    assert!(s.outside.is_none());
}

#[test]
fn closed_in_the_middle_of_a_save_it_goes_back_to_the_one_before() {
    let p = Place::new("half");
    let (one, two) = (doc(&[("a", "lake")]), doc(&[]));
    let first = append(&p.ws(), "trip", &one, &delta(None, 0, &[1])).unwrap();
    p.put(&one);
    // The journal was written and the document wasn't; and a line cut by a power loss.
    append(&p.ws(), "trip", &two, &delta(Some(&first.head), 0, &[2])).unwrap();
    let file = p.history().join("steps.jsonl");
    let text = fs::read_to_string(&file).unwrap();
    fs::write(&file, format!("{text}{{\"u\":[{{\"t\":")).unwrap();
    let s = open(&p.ws(), "trip").unwrap();
    assert_eq!(
        (s.head.as_deref(), numbers(&s.past)),
        (Some(first.head.as_str()), vec![1])
    );
    // And it goes on from there.
    assert!(
        !append(&p.ws(), "trip", &two, &delta(Some(&first.head), 0, &[3]))
            .unwrap()
            .stale
    );
    p.put(&two);
    assert_eq!(numbers(&open(&p.ws(), "trip").unwrap().past), [1, 3]);
}

#[test]
fn a_line_cut_short_never_spoils_the_ones_after() {
    let p = Place::new("cut");
    let docs = [
        doc(&[("a", "lake")]),
        doc(&[]),
        doc(&[("a", "lake"), ("b", "lake")]),
    ];
    let file = p.history().join("steps.jsonl");
    // Inside a letter of two bytes, inside the line, and whole but for its end.
    let whole = fs::read_to_string({
        append(&p.ws(), "trip", &docs[0], &delta(None, 0, &[1])).unwrap();
        &file
    })
    .unwrap();
    let accent = "{\"u\":[{\"t\":\"é".as_bytes();
    for tail in [
        &accent[..accent.len() - 1],
        b"{\"u\":[{\"t\":",
        whole.trim_end().as_bytes(),
    ] {
        fs::write(&file, [whole.as_bytes(), tail].concat()).unwrap();
        p.put(&docs[0]);
        // Its last whole line is the document's: nothing else says the journal needs mending.
        let s = open(&p.ws(), "trip").unwrap();
        assert_eq!(numbers(&s.past), [1]);
        let mut head = s.head;
        for (i, d) in docs[1..].iter().enumerate() {
            let a = append(&p.ws(), "trip", d, &delta(head.as_deref(), 0, &[i + 2])).unwrap();
            assert!(!a.stale);
            head = Some(a.head);
        }
        p.put(&docs[2]);
        let s = open(&p.ws(), "trip").unwrap();
        assert!(s.outside.is_none());
        assert_eq!(numbers(&s.past), [1, 2, 3]);
    }
}

#[test]
fn a_line_another_nyxs_cut_short_is_mended_before_writing() {
    let p = Place::new("cut-by-another");
    let (one, two) = (doc(&[("a", "lake")]), doc(&[]));
    let first = append(&p.ws(), "trip", &one, &delta(None, 0, &[1])).unwrap();
    let file = p.history().join("steps.jsonl");
    let text = fs::read_to_string(&file).unwrap();
    for reset in [false, true] {
        fs::write(&file, format!("{text}{{\"u\":[{{\"t\":")).unwrap();
        let mut d = delta(Some(&first.head), 0, &[2]);
        d.reset = reset;
        assert!(!append(&p.ws(), "trip", &two, &d).unwrap().stale);
        p.put(&two);
        let past = open(&p.ws(), "trip").unwrap().past;
        assert_eq!(numbers(&past), if reset { vec![2] } else { vec![1, 2] });
    }
}

#[test]
fn says_what_there_was_when_the_file_changed_outside() {
    let p = Place::new("outside");
    let mine = doc(&[("a", "lake")]);
    append(&p.ws(), "trip", &mine, &delta(None, 0, &[1])).unwrap();
    p.put(&mine);
    p.save("close");
    p.put(&doc(&[]));
    let s = open(&p.ws(), "trip").unwrap();
    assert_eq!(numbers(&s.past), [1]);
    assert_eq!(
        serde_json::from_str::<Value>(&s.outside.unwrap()).unwrap(),
        mine
    );
    // With no version that has it, there is no telling where the steps lead: another history starts.
    fs::remove_dir_all(p.history().join("objects")).unwrap();
    let s = open(&p.ws(), "trip").unwrap();
    assert!(s.head.is_none() && s.past.is_empty());
}

#[test]
fn two_that_write_at_once_are_told_to_start_over() {
    let p = Place::new("two");
    let first = append(&p.ws(), "trip", &doc(&[]), &delta(None, 0, &[1])).unwrap();
    append(
        &p.ws(),
        "trip",
        &doc(&[("a", "lake")]),
        &delta(Some(&first.head), 0, &[2]),
    )
    .unwrap();
    let late = delta(Some(&first.head), 0, &[3]);
    assert!(append(&p.ws(), "trip", &doc(&[]), &late).unwrap().stale);
    let all = Delta {
        reset: true,
        ..delta(None, 0, &[7, 8])
    };
    assert!(!append(&p.ws(), "trip", &doc(&[]), &all).unwrap().stale);
    p.put(&doc(&[]));
    assert_eq!(numbers(&open(&p.ws(), "trip").unwrap().past), [7, 8]);
}

#[test]
fn a_damaged_history_never_stops_the_video_from_opening() {
    let p = Place::new("damaged");
    p.save("auto");
    for file in ["steps.jsonl", "versions.json"] {
        fs::write(p.history().join(file), [0u8, 159, 146, 150]).unwrap();
    }
    let s = open(&p.ws(), "trip").unwrap();
    assert!(s.head.is_none() && s.past.is_empty());
    assert!(list(&p.ws(), "trip").unwrap().versions.is_empty());
    assert!(
        !append(&p.ws(), "trip", &doc(&[]), &delta(None, 0, &[1]))
            .unwrap()
            .stale
    );
    assert!(p.save("auto").is_some());
}

// Versions.

#[test]
fn keeps_a_version_only_when_something_changed() {
    let p = Place::new("changed");
    let first = p.save("open").unwrap();
    assert!(first.changes.first);
    assert_eq!(first.reason, "close");
    assert!(p.save("auto").is_none() && p.save("close").is_none());
    // The same one, told as what it is before the agent's work.
    assert_eq!(p.save("agent").unwrap().id, first.id);

    let mut now = doc(&[("a", "lake"), ("b", "lake"), ("c", "lake")]);
    now["compositions"][0]["tracks"][0]["clips"][0]["opacity"] = json!(0.5);
    p.put(&now);
    p.write("scenes/lib/tone.ts", "export const tone = 2;");
    let c = p.save("auto").unwrap().changes;
    assert_eq!(
        (c.added, c.removed, c.changed, c.texts, c.scenes),
        (1, 0, 1, 0, 1)
    );
    let named = save(&p.ws(), "trip", "named", Some(" First cut "))
        .unwrap()
        .unwrap();
    assert_eq!(
        (named.reason.as_str(), named.name.as_deref()),
        ("named", Some("First cut"))
    );
    assert_eq!(list(&p.ws(), "trip").unwrap().versions.len(), 2);
}

#[test]
fn an_empty_video_has_no_versions() {
    let p = Place::new("empty");
    fs::remove_dir_all(p.project().join("scenes")).unwrap();
    p.put(&doc(&[]));
    assert!(p.save("open").is_none());
}

#[test]
fn restores_the_document_and_the_code_and_undoes_it() {
    let p = Place::new("restore");
    let first = p.save("auto").unwrap();
    p.write("scenes/Intro.tsx", "export const Intro = 2;");
    p.write("scenes/New.tsx", "export const New = 1;");
    fs::remove_file(p.project().join("scenes/lib/tone.ts")).unwrap();
    p.put(&doc(&[("z", "lake")]));
    let r = restore(&p.ws(), "trip", &first.id).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&r.document).unwrap(),
        doc(&[("a", "lake"), ("b", "lake")])
    );
    assert!(r.files);
    assert_eq!(
        p.read("scenes/Intro.tsx").unwrap(),
        "export const Intro = 1;"
    );
    assert!(p.read("scenes/lib/tone.ts").is_some() && p.read("scenes/New.tsx").is_none());
    assert_eq!(p.read("media/lake.mp4").unwrap(), "lake");

    let undone = files_back(&p.ws(), "trip", &r.before, &r.after).unwrap();
    assert!(undone.skipped.is_empty());
    assert_eq!(
        p.read("scenes/Intro.tsx").unwrap(),
        "export const Intro = 2;"
    );
    assert!(p.read("scenes/New.tsx").is_some() && p.read("scenes/lib/tone.ts").is_none());
}

#[test]
fn undoing_leaves_alone_a_scene_that_changed_since() {
    let p = Place::new("since");
    let first = p.save("auto").unwrap();
    p.write("scenes/Intro.tsx", "two");
    p.write("scenes/lib/tone.ts", "two");
    let r = restore(&p.ws(), "trip", &first.id).unwrap();
    p.write("scenes/Intro.tsx", "by hand");
    let undone = files_back(&p.ws(), "trip", &r.before, &r.after).unwrap();
    assert_eq!(undone.skipped, ["scenes/Intro.tsx"]);
    assert_eq!(p.read("scenes/Intro.tsx").unwrap(), "by hand");
    assert_eq!(p.read("scenes/lib/tone.ts").unwrap(), "two");
}

#[test]
fn tells_which_media_is_gone_and_what_is_different() {
    let p = Place::new("media");
    let v = p.save("auto").unwrap();
    p.put(&doc(&[("a", "lake")]));
    fs::remove_file(p.project().join("media/lake.mp4")).unwrap();
    let l = list(&p.ws(), "trip").unwrap();
    assert_eq!(l.versions[0].missing, ["lake.mp4"]);
    assert!(l.versions[0].scenes && l.bytes > 0);
    let d = compare(&p.ws(), "trip", &v.id).unwrap();
    assert_eq!((d.added, d.removed.len()), (vec!["b".to_string()], 0));
    assert_eq!(
        document(&p.ws(), "trip", &v.id)
            .unwrap()
            .matches("durationInFrames")
            .count(),
        3
    );
}

#[test]
fn the_automatic_ones_thin_out_and_the_named_stay() {
    const HOUR: u64 = 3_600_000;
    let clock = 100 * 24 * HOUR;
    let v = |at: u64, reason: &str| -> Version {
        serde_json::from_value(json!({ "id": at.to_string(), "at": at, "reason": reason, "doc": "", "code": "", "media": "" })).unwrap()
    };
    // One every ten minutes for seventy days.
    let mut all: Vec<Version> = (0..70 * 24 * 6)
        .map(|i| v(clock - 70 * 24 * HOUR + i * HOUR / 6, "auto"))
        .collect();
    all[10].reason = "named".into();
    let keep = versions::kept(&all, clock);
    let ages: Vec<u64> = all
        .iter()
        .zip(&keep)
        .filter(|(_, k)| **k)
        .map(|(v, _)| (clock - v.at) / HOUR)
        .collect();
    let within = |from: u64, to: u64| ages.iter().filter(|h| (from..to).contains(*h)).count();
    assert!((144..=146).contains(&within(0, 25)), "{}", within(0, 25));
    assert!((166..=169).contains(&within(25, 8 * 24)));
    assert!((51..=53).contains(&within(8 * 24, 61 * 24)));
    assert_eq!(within(61 * 24, 80 * 24), 1);
    assert!(keep[10] && *keep.last().unwrap());
}

#[test]
fn deleting_a_version_frees_only_what_nobody_else_has() {
    let p = Place::new("delete");
    let a = p.save("auto").unwrap();
    p.put(&doc(&[("a", "lake")]));
    let b = p.save("auto").unwrap();
    let objects = || fs::read_dir(p.history().join("objects")).unwrap().count();
    let before = objects();
    delete(&p.ws(), "trip", &a.id).unwrap();
    assert_eq!(objects(), before - 1);
    assert!(document(&p.ws(), "trip", &a.id).is_err());
    name(&p.ws(), "trip", &b.id, "Short").unwrap();
    assert_eq!(
        list(&p.ws(), "trip").unwrap().versions[0]
            .version
            .name
            .as_deref(),
        Some("Short")
    );
    assert!(restore(&p.ws(), "trip", &b.id).is_ok());
}

#[test]
fn a_deleted_video_gets_its_history_back_with_it() {
    let p = Place::new("trash");
    p.save("close");
    append(
        &p.ws(),
        "trip",
        &doc(&[("a", "lake"), ("b", "lake")]),
        &delta(None, 0, &[1]),
    )
    .unwrap();
    set_aside(&p.ws(), "trip");
    assert!(!p.history().exists());
    // Another video with its name isn't it.
    let mine = doc(&[("a", "lake"), ("b", "lake")]);
    p.put(&doc(&[("other", "lake")]));
    assert!(open(&p.ws(), "trip").unwrap().past.is_empty());
    assert!(!p.history().exists());
    p.put(&mine);
    assert_eq!(numbers(&open(&p.ws(), "trip").unwrap().past), [1]);
    assert_eq!(list(&p.ws(), "trip").unwrap().versions.len(), 1);

    set_aside(&p.ws(), "trip");
    let root = root(&p.ws()).unwrap();
    forget_deleted(&root, now_ms() + 31 * 24 * 60 * 60 * 1000);
    assert!(aside(&root).is_empty());
}

#[test]
fn follows_a_video_that_is_renamed() {
    let p = Place::new("renamed");
    p.save("auto");
    renamed(&p.ws(), "trip", "north");
    assert!(dir_of(&p.ws(), "north")
        .unwrap()
        .join("versions.json")
        .is_file());
    assert!(!p.history().exists());
}

/// How long a big history takes, with a real project: `NYXS_HISTORY_PROJECT=<folder of a video>
/// cargo test --release --lib video::history -- --ignored --nocapture`.
#[test]
#[ignore]
fn a_big_history_is_quick() {
    let p = Place::new("big");
    let from = PathBuf::from(std::env::var("NYXS_HISTORY_PROJECT").unwrap());
    let _ = fs::remove_dir_all(p.project());
    crate::video::export::copy_tree(&from, &p.project(), &["out", "media", "drafts"]).unwrap();
    let mut doc = project::read_timeline_value(&p.project()).unwrap();
    let clock = std::time::Instant::now;
    let t = clock();
    p.save("auto");
    println!("first version: {:?}", t.elapsed());
    // As many as two months leave: 370, each with a document of its own.
    let t = clock();
    for i in 0..370u64 {
        doc["compositions"][0]["tracks"][0]["name"] = json!(format!("V{i}"));
        p.put(&doc);
        p.save("auto");
    }
    println!("each version after: {:?}", t.elapsed() / 370);
    let mut list_index: Vec<Value> =
        serde_json::from_slice(&fs::read(p.history().join("versions.json")).unwrap()).unwrap();
    let now = now_ms();
    for (i, v) in list_index.iter_mut().rev().enumerate() {
        v["at"] = json!(now - i as u64 * 60 * 60 * 1000 * 60 * 24 / 370);
    }
    fs::write(
        p.history().join("versions.json"),
        serde_json::to_vec(&list_index).unwrap(),
    )
    .unwrap();
    let t = clock();
    let l = list(&p.ws(), "trip").unwrap();
    println!(
        "list of {}: {:?}, {} KB",
        l.versions.len(),
        t.elapsed(),
        l.bytes / 1000
    );
    let mut head = None;
    let t = clock();
    for i in 0..200 {
        let d = delta(head.as_deref(), 0, &[i]);
        head = Some(append(&p.ws(), "trip", &doc, &d).unwrap().head);
    }
    println!("each undo step: {:?}", t.elapsed() / 200);
    let t = clock();
    println!(
        "open with {} steps: {:?}",
        open(&p.ws(), "trip").unwrap().past.len(),
        t.elapsed()
    );
    let t = clock();
    restore(&p.ws(), "trip", l.versions[100].version.id.as_str()).unwrap();
    println!("restore: {:?}", t.elapsed());
}
