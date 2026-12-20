use super::*;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::atomic::AtomicUsize;

const QUICK: Times = Times {
    slice: Duration::from_millis(400),
    held: Duration::from_millis(400),
};

/// One of its own for each test, for as long as the tests last.
fn a_room(times: Times) -> &'static Room {
    Box::leak(Box::new(Room::new(times)))
}

fn entry(rank: Rank, state: State) -> Entry {
    let id = next();
    Entry {
        id,
        job: format!("job-{id}"),
        rank,
        place: String::new(),
        resumes: true,
        state,
        order: id,
        child: None,
        pid: None,
        waits: Arc::new(|| ()),
    }
}

fn desk(entries: Vec<Entry>) -> Desk {
    Desk {
        entries,
        ..Default::default()
    }
}

fn working(d: &Desk) -> Vec<usize> {
    (0..d.entries.len())
        .filter(|&i| matches!(d.entries[i].state, State::Working(_)))
        .collect()
}

#[test]
fn the_one_that_waits_less_goes_first_and_the_other_goes_on_after() {
    let now = Instant::now();
    let mut d = desk(vec![
        entry(Rank::Long, State::Waiting),
        entry(Rank::Copy, State::Waiting),
        entry(Rank::Short, State::Waiting),
    ]);
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [2]);
    d.entries.push(entry(Rank::Now, State::Waiting));
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [3]);
    assert_eq!(d.entries[2].state, State::Held(now));
    // It ends: the one that was stopped, not one that hadn't started.
    d.entries.pop();
    d.entries.push(entry(Rank::Short, State::Waiting));
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [2]);
}

#[test]
fn the_copy_of_the_project_on_screen_goes_before_the_others() {
    let now = Instant::now();
    let mut d = desk(vec![entry(Rank::Shown, State::Waiting)]);
    d.arrange(now, &TIMES);
    // Another project opens: the one that was on screen waits where it is, and goes on when its turn comes.
    d.entries[0].rank = Rank::Copy;
    d.entries[0].resumes = false;
    d.entries.push(entry(Rank::Shown, State::Waiting));
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [1]);
    assert_eq!(d.entries[0].state, State::Held(now));
    d.arrange(now + TIMES.held * 3, &TIMES);
    assert!(matches!(d.entries[0].state, State::Held(_)));
    d.entries.pop();
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [0]);
}

#[test]
fn among_equals_the_first_to_come_goes_on_to_its_end() {
    let now = Instant::now();
    let mut d = desk(vec![
        entry(Rank::Short, State::Waiting),
        entry(Rank::Short, State::Waiting),
    ]);
    d.arrange(now, &TIMES);
    d.arrange(now + TIMES.slice * 3, &TIMES);
    assert_eq!(working(&d), [0]);
}

#[test]
fn two_long_ones_take_turns() {
    let now = Instant::now();
    let mut d = desk(vec![
        entry(Rank::Long, State::Waiting),
        entry(Rank::Long, State::Waiting),
    ]);
    // Looking at footage goes on only from memory; cutting people out, from its blocks.
    d.entries[0].resumes = false;
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [0]);
    let later = now + TIMES.slice + Duration::from_secs(1);
    d.arrange(later, &TIMES);
    assert_eq!(working(&d), [1]);
    assert_eq!(d.entries[0].state, State::Held(later));
    // Held for long, it stays: it would have to start over.
    let more = later + TIMES.slice + Duration::from_secs(1);
    d.arrange(more, &TIMES);
    assert_eq!(working(&d), [0]);
    assert_eq!(d.entries[1].state, State::Leaving);
}

#[test]
fn one_held_for_long_gives_its_memory_back() {
    let now = Instant::now();
    let mut d = desk(vec![entry(Rank::Long, State::Waiting)]);
    d.arrange(now, &TIMES);
    d.entries.push(entry(Rank::Export, State::Waiting));
    d.arrange(now, &TIMES);
    assert_eq!(d.entries[0].state, State::Held(now));
    d.arrange(now + TIMES.held + Duration::from_secs(1), &TIMES);
    assert_eq!(d.entries[0].state, State::Leaving);
}

#[test]
fn two_never_write_in_the_same_place_halfway() {
    let now = Instant::now();
    let mut d = desk(vec![entry(Rank::Long, State::Waiting)]);
    d.entries[0].place = "people".into();
    d.arrange(now, &TIMES);
    d.entries.push(entry(Rank::Export, State::Waiting));
    d.entries[1].place = "people".into();
    d.arrange(now, &TIMES);
    // It is told to end, and the other waits until it has.
    assert_eq!(d.entries[0].state, State::Leaving);
    assert_eq!(d.entries[1].state, State::Waiting);
    d.entries[0].state = State::Waiting;
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [1]);
}

#[test]
fn a_render_stops_what_nobody_waits_for_and_not_what_it_needs() {
    let now = Instant::now();
    let mut d = desk(vec![
        entry(Rank::Long, State::Waiting),
        entry(Rank::Short, State::Waiting),
    ]);
    d.arrange(now, &TIMES);
    d.renders = 1;
    d.arrange(now, &TIMES);
    assert!(working(&d).is_empty());
    d.entries.push(entry(Rank::Export, State::Waiting));
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [2]);
    d.entries.pop();
    d.entries.push(entry(Rank::Copy, State::Waiting));
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [2]);
    d.entries.pop();
    d.renders = 0;
    d.arrange(now, &TIMES);
    assert_eq!(working(&d), [1]);
}

fn ask<'a>(job: &'a str, rank: Rank, stop: &'a AtomicBool) -> Ask<'a> {
    Ask {
        job,
        rank,
        place: String::new(),
        resumes: true,
        stop,
        waits: Arc::new(|| ()),
    }
}

#[test]
fn never_two_at_once_whoever_asks() {
    let room = a_room(QUICK);
    let (busy, most) = (AtomicUsize::new(0), AtomicUsize::new(0));
    std::thread::scope(|s| {
        for i in 0..12 {
            let (busy, most) = (&busy, &most);
            s.spawn(move || {
                let rank = [Rank::Short, Rank::Export][i % 2];
                // The same rank at the end, or the second would hold a first that has no process.
                let rank = if i < 6 {
                    Rank::Short
                } else {
                    rank.min(Rank::Short)
                };
                let stop = AtomicBool::new(false);
                room.run(ask(&format!("j{i}"), rank, &stop), || {
                    most.fetch_max(busy.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(5));
                    busy.fetch_sub(1, Ordering::SeqCst);
                    Ok(())
                })
                .unwrap();
            });
        }
    });
    assert_eq!(most.load(Ordering::SeqCst), 1);
    assert!(room.desk().entries.is_empty());
}

#[test]
fn one_that_waits_can_be_cancelled_and_says_it_waits() {
    let room = a_room(QUICK);
    let stop = AtomicBool::new(false);
    let never = AtomicBool::new(false);
    let told = Arc::new(AtomicUsize::new(0));
    let out = room.run(ask("first", Rank::Short, &never), || {
        std::thread::scope(|s| {
            let second = s.spawn(|| {
                let mut a = ask("second", Rank::Short, &stop);
                let told = told.clone();
                a.waits = Arc::new(move || {
                    told.fetch_add(1, Ordering::SeqCst);
                });
                room.run(a, || Ok(()))
            });
            while told.load(Ordering::SeqCst) == 0 {
                std::thread::yield_now();
            }
            stop.store(true, Ordering::SeqCst);
            Ok(second.join().unwrap())
        })
    });
    assert_eq!(out.unwrap(), Err("Cancelled.".to_string()));
    assert_eq!(told.load(Ordering::SeqCst), 1);
}

#[test]
fn a_panic_gives_the_turn_back() {
    let room = a_room(QUICK);
    let stop = AtomicBool::new(false);
    let fell = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        room.run(ask("a", Rank::Short, &stop), || -> Result<(), String> {
            panic!("on purpose")
        })
    }));
    assert!(fell.is_err());
    assert_eq!(room.run(ask("b", Rank::Long, &stop), || Ok(1)), Ok(1));
}

/// Writes lines until it's ended.
fn chatter() -> Child {
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/D", "/C", "for /L %i in (1,0,2) do @echo x"]);
        c
    } else {
        let mut c = Command::new("sh");
        c.args(["-c", "while :; do echo x; done"]);
        c
    };
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

/// A job whose process writes lines, counted; it ends well once `enough`.
fn talk(room: &Room, job: &str, lines: &AtomicUsize, enough: &AtomicBool) -> Result<(), String> {
    let mut child = chatter();
    let out = child.stdout.take().unwrap();
    let child = Arc::new(Mutex::new(child));
    room.started(job, &child);
    let mut done = false;
    for _ in BufReader::new(out).lines().map_while(Result::ok) {
        lines.fetch_add(1, Ordering::SeqCst);
        if enough.load(Ordering::SeqCst) {
            done = true;
            break;
        }
    }
    room.ended(job);
    let mut child = child.lock().unwrap();
    crate::agent::kill_tree(&mut child);
    child.wait().unwrap();
    done.then_some(()).ok_or("its process was ended".into())
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_secs(20), "never {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_process_stops_where_it_is_and_goes_on_or_starts_again_if_it_waits_long() {
    let room = a_room(QUICK);
    let (lines, enough, never) = (
        AtomicUsize::new(0),
        AtomicBool::new(false),
        AtomicBool::new(false),
    );
    let starts = AtomicUsize::new(0);
    let count = || lines.load(Ordering::SeqCst);
    std::thread::scope(|s| {
        let long = s.spawn(|| {
            room.run(ask("long", Rank::Long, &never), || {
                starts.fetch_add(1, Ordering::SeqCst);
                talk(room, "long", &lines, &enough)
            })
        });
        until("started", || count() > 0);
        let quiet = |wait: u64| {
            room.run(ask("now", Rank::Now, &never), || {
                assert!(room.held("long") || wait > 400);
                // What was already in the pipe is still read.
                std::thread::sleep(Duration::from_millis(60));
                let before = count();
                std::thread::sleep(Duration::from_millis(wait));
                assert_eq!(count(), before);
                Ok(())
            })
            .unwrap();
        };
        quiet(100);
        let before = count();
        until("went on", || count() > before);
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        // Longer than it may wait with its memory: it is ended, and starts again when it can.
        room.run(ask("export", Rank::Export, &never), || {
            until("gave way", || {
                room.desk()
                    .of("long")
                    .is_some_and(|e| e.state == State::Waiting)
            });
            Ok(())
        })
        .unwrap();
        until("started again", || starts.load(Ordering::SeqCst) == 2);
        enough.store(true, Ordering::SeqCst);
        long.join().unwrap().unwrap();
    });
    assert!(room.desk().entries.is_empty());
}

#[test]
fn progress_never_goes_back_when_it_starts_again() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let steps = Steps::new("j", "cutout", {
        let seen = seen.clone();
        move |p| seen.lock().unwrap().push((p.stage, p.progress))
    });
    let at = |stage: &str, p: f64| {
        steps.tell(tools::ToolProgress {
            stage: stage.into(),
            progress: Some(p),
            ..Default::default()
        })
    };
    steps.start();
    at("download", 0.9);
    at("cutout", 0.0);
    at("cutout", 0.5);
    steps.waits()();
    steps.start();
    at("cutout", 0.0);
    at("cutout", 0.5);
    let seen: Vec<_> = seen
        .lock()
        .unwrap()
        .iter()
        .map(|(_, p)| p.unwrap())
        .collect();
    assert_eq!(seen, [0.9, 0.0, 0.5, 0.5, 0.5, 0.75]);
}

/// The real scripts, to measure what several jobs at once do to a computer. `NYXS_VIDEO_TOOLS_RUNTIME` is a
/// runtime's folder whose `nyxs/` is current and `NYXS_TURNS_JOBS` a JSON file: `[{job, script, rank, place,
/// resumes, afterMs, request}]`; `render` as rank is one that says it's there and waits for nobody. With
/// `NYXS_TURNS=apart` each starts at once, as before. `cargo test --lib video::turns -- --ignored --nocapture`
#[test]
#[ignore]
fn several_real_jobs_at_once() {
    use serde_json::Value;
    let runtime =
        std::path::PathBuf::from(std::env::var("NYXS_VIDEO_TOOLS_RUNTIME").expect("no runtime"));
    let list = std::env::var("NYXS_TURNS_JOBS").expect("no jobs");
    let jobs: Vec<Value> = serde_json::from_slice(&std::fs::read(list).unwrap()).unwrap();
    let apart = std::env::var("NYXS_TURNS").is_ok_and(|v| v == "apart");
    let root = std::env::temp_dir().join(format!("nyxs-turns-{}", std::process::id()));
    std::env::set_var("NYXS_PROJECTS_ROOT", root.join("projects"));
    let dir = root.join("ws").join("videos").join("demo");
    std::fs::create_dir_all(&dir).unwrap();
    let workspace = root.join("ws").to_string_lossy().into_owned();
    let began = Instant::now();
    std::thread::scope(|s| {
        for j in &jobs {
            let (runtime, dir, workspace) = (&runtime, &dir, &workspace);
            s.spawn(move || {
                let text = |k: &str| j[k].as_str().unwrap_or("").to_string();
                let job = text("job");
                std::thread::sleep(Duration::from_millis(j["afterMs"].as_u64().unwrap_or(0)));
                let say =
                    |what: &str| println!("{:7.1} s  {job}: {what}", began.elapsed().as_secs_f64());
                let (script, project) = (text("script"), text("project"));
                let work = || {
                    say("starts");
                    tools::run_task(
                        tools::Task {
                            runtime,
                            script: &script,
                            project: if project.is_empty() {
                                dir
                            } else {
                                project.as_ref()
                            },
                            workspace,
                            slug: "demo",
                            job: &job,
                            request: j["request"].clone(),
                            timeout: Duration::from_secs(3600),
                        },
                        &|_| (),
                    )
                };
                let stop = AtomicBool::new(false);
                let rank = match text("rank").as_str() {
                    "render" => None,
                    "now" => Some(Rank::Now),
                    "export" => Some(Rank::Export),
                    "copy" => Some(Rank::Copy),
                    "long" => Some(Rank::Long),
                    _ => Some(Rank::Short),
                };
                let done = match rank {
                    _ if apart => work(),
                    None => {
                        let _making = rendering();
                        work()
                    }
                    Some(rank) => {
                        let (job, began) = (job.clone(), began);
                        run(
                            Ask {
                                job: &text("job"),
                                rank,
                                place: text("place"),
                                resumes: j["resumes"] != Value::Bool(false),
                                stop: &stop,
                                waits: Arc::new(move || {
                                    println!(
                                        "{:7.1} s  {job}: waits",
                                        began.elapsed().as_secs_f64()
                                    )
                                }),
                            },
                            work,
                        )
                    }
                };
                say(&done.map_or_else(|e| format!("FAILED {e}"), |_| "done".into()));
            });
        }
    });
    println!("{:7.1} s  everything", began.elapsed().as_secs_f64());
    let _ = std::fs::remove_dir_all(&root);
}
