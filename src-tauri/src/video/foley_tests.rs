use super::*;

fn steps_at(frames: &[f64], surface: Surface) -> Vec<StepIn> {
    frames
        .iter()
        .map(|&frame| StepIn {
            frame,
            surface: Some(surface),
            weight: 1.0,
            pan: 0.0,
            gain: 1.0,
        })
        .collect()
}

/// First sample from `from` on where the sound is clearly there: over 3 % of its peak in the next
/// tenth of a second.
fn onset(s: &Stereo, from: usize) -> usize {
    let end = (from + samples(0.1)).min(s.len());
    let floor = (from..end).fold(0.0f64, |m, i| m.max(s.l[i].abs().max(s.r[i].abs()))) * 0.03;
    (from..s.len())
        .find(|&i| s.l[i].abs().max(s.r[i].abs()) > floor)
        .unwrap_or(usize::MAX)
}

fn correlation(a: &[f64], b: &[f64]) -> f64 {
    let n = a.len().min(b.len());
    let dot: f64 = (0..n).map(|i| a[i] * b[i]).sum();
    let na: f64 = a[..n].iter().map(|v| v * v).sum::<f64>().sqrt();
    let nb: f64 = b[..n].iter().map(|v| v * v).sum::<f64>().sqrt();
    dot / (na * nb + 1e-12)
}

#[test]
fn a_full_scale_sine_in_one_channel_is_minus_three_lufs() {
    let n = SR as usize;
    let mut s = Stereo::silent(n);
    s.l = (0..n).map(|i| (2.0 * PI * 997.0 * time(i)).sin()).collect();
    let lufs = momentary_max(&s);
    assert!((lufs + 3.01).abs() < 0.15, "{lufs}");
    assert_eq!(momentary_max(&Stereo::silent(n)), -70.0);
}

#[test]
fn the_same_seed_gives_the_same_sound_and_another_one_another() {
    for g in Surface::ALL {
        assert_eq!(step_sound(g, 1.0, 7), step_sound(g, 1.0, 7), "{g:?}");
        let c = correlation(&step_sound(g, 1.0, 7), &step_sound(g, 1.0, 8));
        assert!(c.abs() < 0.9, "{g:?}: two seeds alike ({c})");
    }
}

#[test]
fn no_two_steps_in_a_row_are_alike() {
    let fps = 30.0;
    for g in Surface::ALL {
        let frames: Vec<f64> = (0..12).map(|i| i as f64 * 15.0).collect();
        let w = walk(&steps_at(&frames, g), fps, g, Some(false), 3);
        let piece = |i: usize| {
            let at = (frames[i] / fps * SRF) as usize;
            w.sound.l[at..at + samples(0.2)].to_vec()
        };
        for i in 1..frames.len() {
            let c = correlation(&piece(i - 1), &piece(i));
            assert!(c.abs() < 0.9, "{g:?}: steps {} and {i} alike ({c})", i - 1);
        }
    }
}

#[test]
fn every_heel_lands_on_the_sample_of_its_frame() {
    let fps = 30.0;
    let frames = [10.0, 25.5, 40.0, 57.0];
    for g in Surface::ALL {
        let w = walk(&steps_at(&frames, g), fps, g, Some(false), 1);
        assert_eq!(w.start_frame, 10);
        for f in frames {
            let expected = ((f - 10.0) / fps * SRF).round() as usize;
            let got = onset(&w.sound, expected.saturating_sub(samples(0.004)));
            // Within 2 ms of the frame (a sixteenth of a frame at 30 fps), never before it.
            assert!(
                got >= expected && got <= expected + samples(0.002),
                "{g:?} frame {f}: {got} vs {expected}"
            );
        }
    }
}

#[test]
fn a_walk_sits_at_the_steps_level_and_far_steps_lower() {
    let fps = 30.0;
    let frames: Vec<f64> = (0..8).map(|i| i as f64 * 16.0).collect();
    for g in Surface::ALL {
        let near = walk(&steps_at(&frames, g), fps, g, None, 5);
        // At the level, or as near as the peak lets a sharp one (tile) come.
        let at_level = (momentary_max(&near.sound) - STEP_LUFS).abs() < 0.6;
        let at_peak = near.sound.peak() >= PEAK - 1e-6 && momentary_max(&near.sound) < STEP_LUFS;
        assert!(at_level || at_peak, "{g:?}: {}", near.lufs);
        assert!(near.sound.peak() <= PEAK + 1e-9);
        let mut far = steps_at(&frames, g);
        far.iter_mut().for_each(|s| s.gain = 0.5);
        let far = walk(&far, fps, g, None, 5);
        let drop = momentary_max(&near.sound) - momentary_max(&far.sound);
        assert!((drop - 6.0).abs() < 0.8, "{g:?}: {drop}");
    }
}

#[test]
fn the_room_answers_from_the_other_side() {
    let mut s = Stereo::silent(samples(0.3));
    let mono = burst(1000.0, 4000.0, 0.0003, 0.003, &mut Rng::new(1));
    s.put(0, &mono, 1.0, -1.0);
    let d = samples(ROOM[0].0);
    let energy = |ch: &[f64]| ch[d..d + samples(0.02)].iter().map(|v| v * v).sum::<f64>();
    let dry = energy(&s.r) + energy(&s.l);
    same_room(&mut s);
    // Where the dry sound has died away, the first reflection comes, louder on the other side.
    assert!(dry < 1e-9, "{dry}");
    assert!(
        energy(&s.r) > energy(&s.l) * 10.0 && energy(&s.r) > 1e-4,
        "{} {}",
        energy(&s.r),
        energy(&s.l)
    );
    assert!(s.secs() > 0.5);
    // Indoors by default, outdoors without it.
    let tile = walk(
        &steps_at(&[0.0], Surface::Tile),
        30.0,
        Surface::Tile,
        None,
        1,
    );
    let grass = walk(
        &steps_at(&[0.0], Surface::Grass),
        30.0,
        Surface::Grass,
        None,
        1,
    );
    assert!(tile.sound.len() > grass.sound.len());
}

#[test]
fn every_one_shot_is_made_leveled_and_hits_where_it_says() {
    for kind in [
        Kind::Step,
        Kind::Click,
        Kind::Thud,
        Kind::Whoosh,
        Kind::Chime,
    ] {
        let s = SoundIn {
            key: "k".into(),
            kind,
            surface: Some(Surface::Gravel),
            seed: 2,
            pitch: 1.0,
            secs: None,
            room: None,
        };
        let a = shot(&s);
        let b = shot(&s);
        assert_eq!(a.sound.l, b.sound.l, "{kind:?}");
        assert!(
            (momentary_max(&a.sound) - kind.level()).abs() < 0.6 || a.sound.peak() >= PEAK - 1e-6,
            "{kind:?}: {}",
            a.lufs
        );
        assert!(a.hit_secs < a.sound.secs());
        let other = shot(&SoundIn { seed: 3, ..s });
        assert_ne!(a.sound.l, other.sound.l, "{kind:?}");
    }
    let whoosh = shot(&SoundIn {
        key: "w".into(),
        kind: Kind::Whoosh,
        surface: None,
        seed: 1,
        pitch: 1.0,
        secs: Some(1.0),
        room: Some(false),
    });
    // Its loudest moment is its hit.
    let loudest = (0..whoosh.sound.len())
        .max_by(|&i, &j| whoosh.sound.l[i].abs().total_cmp(&whoosh.sound.l[j].abs()))
        .unwrap();
    assert!(
        (time(loudest) - whoosh.hit_secs).abs() < 0.2,
        "{} vs {}",
        time(loudest),
        whoosh.hit_secs
    );
}

#[test]
fn a_plan_takes_each_ground_from_its_zone_and_cuts_long_pauses() {
    let walker = json!({
        "name": "Ada",
        "start": 0,
        "steps": [
            {"frame": 10, "foot": "L", "at": [0.0, 0.0], "speed": 1.3, "d": 2.0, "side": 0.0},
            {"frame": 26, "foot": "R", "at": [3.0, 0.0], "speed": 1.3, "d": 5.0, "side": 0.5},
            {"frame": 42, "foot": "L", "at": [3.5, 0.0], "speed": 3.0, "d": 1.0, "side": 2.0},
            {"frame": 200, "foot": "R", "at": [9.0, 9.0], "speed": 1.3, "d": 2.0, "side": 0.0}
        ]
    });
    let other = json!({ "name": "Bo", "start": 0, "steps": [{"frame": 5, "foot": "L", "at": [0, 0], "speed": 1.3, "d": 2, "side": 0}] });
    let zones = vec![
        Zone {
            surface: Surface::Gravel,
            frames: None,
            area: Some([[2.0, -1.0], [4.0, 1.0]]),
            who: None,
        },
        Zone {
            surface: Surface::Snow,
            frames: Some([150.0, 300.0]),
            area: None,
            who: Some("Ada".into()),
        },
    ];
    let planned = plan(
        &[walker.clone(), other.clone()],
        30.0,
        Surface::Wood,
        &zones,
        &[],
    );
    assert_eq!(planned.len(), 3, "{planned:?}");
    let ada = &planned[0];
    let grounds: Vec<_> = ada.steps.iter().map(|s| s.surface.unwrap()).collect();
    assert_eq!(
        grounds,
        vec![Surface::Wood, Surface::Gravel, Surface::Gravel]
    );
    assert_eq!(planned[1].steps[0].surface, Some(Surface::Snow));
    assert_eq!(planned[2].name, "Bo");
    // Nearer is louder, a run lands harder, out of the picture it is to its side and lower.
    assert!(ada.steps[0].gain > ada.steps[1].gain);
    assert!(ada.steps[2].weight > ada.steps[0].weight);
    assert!(ada.steps[2].pan > 0.8 && ada.steps[2].gain < 1.0);
    let only = plan(&[walker, other], 30.0, Surface::Wood, &[], &["Bo".into()]);
    assert_eq!(only.len(), 1);
}

#[test]
fn a_hundred_steps_are_made_in_under_two_hundred_ms() {
    let frames: Vec<f64> = (0..100).map(|i| i as f64 * 15.0).collect();
    let mut worst = 0u128;
    for g in Surface::ALL {
        let t = Instant::now();
        let w = walk(&steps_at(&frames, g), 30.0, g, Some(true), 1);
        worst = worst.max(t.elapsed().as_millis());
        assert_eq!(w.steps, 100);
    }
    // A debug build runs these loops several times slower than the app does.
    let limit = if cfg!(debug_assertions) { 2000 } else { 200 };
    eprintln!("100 steps: {worst} ms at worst (limit {limit})");
    assert!(worst < limit, "{worst} ms");
}

#[test]
fn a_wav_says_its_own_length() {
    let w = walk(
        &steps_at(&[0.0, 15.0], Surface::Wood),
        30.0,
        Surface::Wood,
        None,
        1,
    );
    let bytes = wav_bytes(&w.sound);
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(bytes.len(), 44 + w.sound.len() * 4);
    assert_eq!(media::wav_data(&bytes), Some(44));
}

/// Writes a few walks and one-shots to listen to: `NYXS_FOLEY_SAMPLES=<folder> cargo test --lib
/// video::foley::tests::write_samples -- --ignored`.
#[test]
#[ignore]
fn write_samples() {
    let dir = PathBuf::from(std::env::var("NYXS_FOLEY_SAMPLES").expect("NYXS_FOLEY_SAMPLES"));
    fs::create_dir_all(&dir).unwrap();
    let frames: Vec<f64> = (0..10).map(|i| 8.0 + i as f64 * 16.3).collect();
    for g in Surface::ALL {
        let w = walk(&steps_at(&frames, g), 30.0, g, None, 11);
        fs::write(
            dir.join(format!("walk-{}.wav", g.name())),
            wav_bytes(&w.sound),
        )
        .unwrap();
    }
    for kind in [Kind::Click, Kind::Thud, Kind::Whoosh, Kind::Chime] {
        let s = shot(&SoundIn {
            key: "k".into(),
            kind,
            surface: None,
            seed: 1,
            pitch: 1.0,
            secs: None,
            room: None,
        });
        fs::write(
            dir.join(format!("{}.wav", kind.name())),
            wav_bytes(&s.sound),
        )
        .unwrap();
    }
}

/// The walks of a real composition, from what `review.mjs` `steps` answered: `NYXS_FOLEY_FOUND=<its done event as
/// JSON> NYXS_FOLEY_SAMPLES=<folder> cargo test --lib video::foley::tests::real_walks -- --ignored`. Writes one WAV
/// per walk and checks that every step lands on its frame. `NYXS_FOLEY_GROUND` (grass, gravel, wood, snow, water, tile)
/// sets the ground, tile by default.
#[test]
#[ignore]
fn real_walks() {
    let found: Value = serde_json::from_slice(
        &fs::read(std::env::var("NYXS_FOLEY_FOUND").expect("NYXS_FOLEY_FOUND")).unwrap(),
    )
    .unwrap();
    let dir = PathBuf::from(std::env::var("NYXS_FOLEY_SAMPLES").expect("NYXS_FOLEY_SAMPLES"));
    fs::create_dir_all(&dir).unwrap();
    let fps = found["fps"].as_f64().unwrap_or(30.0);
    let walkers = found["walkers"].as_array().cloned().unwrap_or_default();
    let ground: Surface = std::env::var("NYXS_FOLEY_GROUND")
        .map(|g| serde_json::from_value(Value::String(g)).expect("NYXS_FOLEY_GROUND"))
        .unwrap_or(Surface::Tile);
    let started = Instant::now();
    let planned = plan(&walkers, fps, ground, &[], &[]);
    let mut late = 0;
    let mut total = 0;
    for (i, p) in planned.iter().enumerate() {
        let seed = mix(&[i as u64 + 1, p.steps.len() as u64]);
        let w = walk(&p.steps, fps, ground, None, seed);
        let file = dir.join(format!("steps-{}-{}.wav", stem_of(&p.name), w.start_frame));
        fs::write(&file, wav_bytes(&w.sound)).unwrap();
        // Each step alone, as the walk lays it: the walk minus the same walk with that step silent.
        let refs: Vec<&StepIn> = p.steps.iter().collect();
        let (all, ..) = lay(&refs, w.start_frame, fps, ground, seed, None);
        for (k, s) in p.steps.iter().enumerate() {
            let quiet = StepIn {
                gain: 0.0,
                ..s.clone()
            };
            let mut without = refs.clone();
            without[k] = &quiet;
            let (rest, ..) = lay(&without, w.start_frame, fps, ground, seed, None);
            let alone = Stereo {
                l: all.l.iter().zip(&rest.l).map(|(a, b)| a - b).collect(),
                r: all.r.iter().zip(&rest.r).map(|(a, b)| a - b).collect(),
            };
            let expected = ((s.frame - w.start_frame as f64) / fps * SRF).round() as usize;
            let got = onset(&alone, expected.saturating_sub(samples(0.004)));
            total += 1;
            if got < expected || got > expected + samples(0.002) {
                late += 1;
                eprintln!(
                    "{} frame {}: heard at {got}, due at {expected}",
                    p.name, s.frame
                );
            }
        }
        eprintln!(
            "{}: {} steps from frame {} ({:.2} s, {:.1} LUFS) -> {}",
            p.name,
            w.steps,
            w.start_frame,
            w.sound.secs(),
            w.lufs,
            file.display()
        );
    }
    eprintln!(
        "{} walks, {total} steps, {late} off their frame, made in {} ms",
        planned.len(),
        started.elapsed().as_millis()
    );
    assert_eq!(late, 0);
    // The same walks from the user's recorded takes, when a runtime is given to decode them.
    if let Ok(runtime) = std::env::var("NYXS_FOLEY_RUNTIME") {
        let mut warnings = Vec::new();
        let t = Instant::now();
        let takes = takes_for(Path::new(&runtime), &[Surface::Tile], &mut warnings);
        let cut = takes.cuts.get(&Surface::Tile).map_or(0, Vec::len);
        for (i, p) in planned.iter().enumerate() {
            let seed = mix(&[i as u64 + 1, p.steps.len() as u64]);
            let w = walk_with(&p.steps, fps, Surface::Tile, None, seed, Some(&takes));
            let file = dir.join(format!(
                "steps-{}-{}-recorded.wav",
                stem_of(&p.name),
                w.start_frame
            ));
            fs::write(&file, wav_bytes(&w.sound)).unwrap();
            eprintln!(
                "recorded {}: {} steps from {cut} cuts of footsteps, {:.1} LUFS -> {}",
                p.name,
                w.steps,
                w.lufs,
                file.display()
            );
        }
        eprintln!(
            "recorded in {} ms; warnings: {warnings:?}",
            t.elapsed().as_millis()
        );
    }
}

#[test]
fn a_recorded_walk_is_cut_into_its_steps_and_each_lands_on_its_frame() {
    // A made-up recording: six steps of a real walk's shape, 0.52 s apart, over a quiet floor noise.
    let mut rng = Rng::new(4);
    let mut take = vec![0.0; samples(3.4)];
    let hits: Vec<usize> = (0..6).map(|k| samples(0.15 + k as f64 * 0.52)).collect();
    for (k, &h) in hits.iter().enumerate() {
        let s = step_sound(Surface::Wood, 1.0, k as u64 + 1);
        add(&mut take, h, &s, 0.8);
    }
    take.iter_mut().for_each(|v| *v += rng.noise() * 0.0005);
    let cuts = cut_steps(&take);
    assert_eq!(cuts.len(), 6, "{}", cuts.len());
    assert!(cuts.iter().all(|c| c.len() <= samples(0.45) + 1));
    let mut takes = Takes::default();
    takes.cuts.insert(Surface::Wood, cuts);
    let fps = 30.0;
    let frames: Vec<f64> = (0..8).map(|i| 12.0 + i as f64 * 15.0).collect();
    let steps = steps_at(&frames, Surface::Wood);
    let w = walk_with(&steps, fps, Surface::Wood, None, 2, Some(&takes));
    assert_eq!(w.steps, 8);
    assert!(
        (momentary_max(&w.sound) - STEP_LUFS).abs() < 0.6,
        "{}",
        w.lufs
    );
    for &f in &frames {
        let expected = ((f - w.start_frame as f64) / fps * SRF).round() as usize;
        let got = onset(&w.sound, expected.saturating_sub(samples(0.004)));
        assert!(
            got + samples(0.003) >= expected && got <= expected + samples(0.002),
            "frame {f}: {got} vs {expected}"
        );
    }
    // Two steps in a row are never the same cut.
    let refs: Vec<&StepIn> = steps.iter().collect();
    let (laid, ..) = lay(&refs, w.start_frame, fps, Surface::Wood, 2, Some(&takes));
    let piece = |f: f64| {
        let at = ((f - w.start_frame as f64) / fps * SRF) as usize;
        laid.l[at..at + samples(0.2)].to_vec()
    };
    for k in 1..frames.len() {
        assert!(
            correlation(&piece(frames[k - 1]), &piece(frames[k])) < 0.99,
            "steps {} and {k}",
            k - 1
        );
    }
}

#[test]
fn every_ground_has_its_recorded_kind() {
    let kinds: Vec<&str> = super::super::sfx_library::PROMPTS
        .iter()
        .map(|(k, ..)| *k)
        .collect();
    for g in Surface::ALL {
        assert!(kinds.contains(&take_kind(g)), "{g:?}");
    }
}
