//! Word starts put where their sound starts. A voice service times each word, and on the channel's
//! shorts some came up to 0.3 s late (the first word after a pause, mostly): the captions and every
//! shot placed on that word landed after it was heard. Each line's own samples say where a sound
//! starts after a silence, so a word given near one is moved onto it.
//!
//! Only clear cases move: a sound that starts after at least `MIN_GAP_SECS` of quiet, within
//! `WINDOW_SECS` of what the service said, and more than `TOLERANCE_SECS` away from it. Words keep
//! their order, never overlap, and a word inside running speech is never moved, but for one: the
//! line's last word given where the line's sound has already ended, which can't be its start.

/// Frames of the loudness, in seconds.
const HOP_SECS: f64 = 0.005;
/// How far from the service's time a start may move.
pub const WINDOW_SECS: f64 = 0.35;
/// A start this near its sound is already right, and stays as it was.
pub const TOLERANCE_SECS: f64 = 0.04;
/// Quieter than this share of the line's loud parts is silence, as `quietRanges` in
/// `nyxs/lib/voiceAudio.mjs` decides what to cut (2 %, -34 dB).
const QUIET_RATIO: f64 = 0.02;
/// A dip shorter than this is inside a word (a stop's closure), not a pause.
const MIN_GAP_SECS: f64 = 0.04;
/// After a gap this long, a sound is a new word even when the word before claims to go on into it.
const PAUSE_SECS: f64 = 0.08;
/// The least a word lasts, so two never land on the same moment.
const MIN_WORD_SECS: f64 = 0.05;
/// Bumped when the way of finding starts changes, so kept lines are looked at again.
pub const VERSION: u64 = 1;

/// A word whose start was moved: its index in the line and both times, in seconds of the line.
#[derive(Debug, Clone, PartialEq)]
pub struct Moved {
    pub word: usize,
    pub from: f64,
    pub to: f64,
}

/// Stretches of sound, as frame ranges, with short dips inside them filled.
struct Sound {
    runs: Vec<(usize, usize)>,
    hop: f64,
}

impl Sound {
    fn of(pcm: &[u8], rate: u32) -> Option<Sound> {
        let size = ((rate as f64 * HOP_SECS).round() as usize).max(1);
        let samples = pcm.len() / 2;
        let frames = samples.div_ceil(size);
        if frames < 4 {
            return None;
        }
        let mut level = Vec::with_capacity(frames);
        for f in 0..frames {
            let (a, b) = (f * size, ((f + 1) * size).min(samples));
            let mut e = 0.0f64;
            for i in a..b {
                let v = i16::from_le_bytes([pcm[2 * i], pcm[2 * i + 1]]) as f64;
                e += v * v;
            }
            level.push((e / (b - a).max(1) as f64).sqrt());
        }
        let mut sorted = level.clone();
        let at = (frames as f64 * 0.95) as usize;
        let loud = *sorted
            .select_nth_unstable_by(at.min(frames - 1), f64::total_cmp)
            .1;
        if loud <= 0.0 {
            return None;
        }
        let quiet_at = loud * QUIET_RATIO;
        let hop = size as f64 / rate as f64;
        let min_gap = (MIN_GAP_SECS / hop).round() as usize;
        let mut runs: Vec<(usize, usize)> = Vec::new();
        let mut from: Option<usize> = None;
        for (f, &l) in level.iter().enumerate() {
            match (l > quiet_at, from) {
                (true, None) => from = Some(f),
                (false, Some(a)) => {
                    runs.push((a, f));
                    from = None;
                }
                _ => {}
            }
        }
        if let Some(a) = from {
            runs.push((a, frames));
        }
        // A dip shorter than a pause joins the sounds on both sides.
        let mut joined: Vec<(usize, usize)> = Vec::with_capacity(runs.len());
        for r in runs {
            match joined.last_mut() {
                Some(last) if r.0 - last.1 < min_gap => last.1 = r.1,
                _ => joined.push(r),
            }
        }
        Some(Sound { runs: joined, hop })
    }

    fn time(&self, frame: usize) -> f64 {
        frame as f64 * self.hop
    }

    /// The stretch a moment is in, or the ones on each side of the silence it's in.
    fn around(&self, t: f64) -> Place {
        let f = (t / self.hop).floor().max(0.0) as usize;
        let after = self.runs.partition_point(|r| r.1 <= f);
        match self.runs.get(after) {
            Some(&r) if r.0 <= f => Place::In(after),
            _ => Place::Between(
                after.checked_sub(1),
                (after < self.runs.len()).then_some(after),
            ),
        }
    }

    /// Seconds of silence before a stretch; none when the line starts with it.
    fn gap_before(&self, run: usize) -> Option<f64> {
        let start = self.runs[run].0;
        let before = run.checked_sub(1).map_or(0, |p| self.runs[p].1);
        (start > before).then(|| self.time(start - before))
    }
}

enum Place {
    In(usize),
    Between(Option<usize>, Option<usize>),
}

/// Whether a written word is said: a sign on its own ("—") has no sound to find.
pub fn is_said(word: &str) -> bool {
    word.chars().any(char::is_alphanumeric)
}

/// Moves each word's start onto the start of its sound when the service gave it off, in mono
/// 16-bit samples at `rate`. `times` are each word's (start, end) in seconds of the line, in the
/// order of `words`; they come out in order and without overlaps. Says which words moved.
pub fn snap(pcm: &[u8], rate: u32, words: &[String], times: &mut [(f64, f64)]) -> Vec<Moved> {
    let mut moved = Vec::new();
    let n = times.len().min(words.len());
    let Some(sound) = Sound::of(pcm, rate) else {
        return moved;
    };
    let said: Vec<usize> = (0..n).filter(|&i| is_said(&words[i])).collect();
    let given: Vec<(f64, f64)> = times.to_vec();
    let mut last_start: Option<f64> = None;
    let mut last_end: Option<f64> = None;
    let mut last_letters = 1.0f64;
    for (k, &i) in said.iter().enumerate() {
        let (s, e) = given[i];
        let lower = last_start.map_or(0.0, |t| t + MIN_WORD_SECS);
        let next = said.get(k + 1).map_or(f64::INFINITY, |&j| given[j].0);
        let upper = next - MIN_WORD_SECS;
        // Whether the word before says it goes on past a moment.
        let reaches = |t: f64| last_end.is_some_and(|end| end > t + TOLERANCE_SECS);
        let onset_within = |run: usize, earlier: bool, window: f64| -> Option<f64> {
            let t = sound.time(sound.runs[run].0);
            // Sound from the first sample says nothing of where a word starts.
            let gap = sound.gap_before(run)?;
            let near = if earlier { s - t } else { t - s };
            let fits = (0.0..=window).contains(&near) && t >= lower && t <= upper;
            // A stop inside the word before leaves a short gap: only a pause is a new word there.
            (fits && (!reaches(t) || gap >= PAUSE_SECS)).then_some(t)
        };
        let onset_ok = |run: usize, earlier: bool| onset_within(run, earlier, WINDOW_SECS);
        let last = k + 1 == said.len();
        // The line's last word given where its sound has ended, or in its last moment, inside
        // running speech (shorts 23: "music down.", "still inside."): it has no start of its own to
        // find, so the sound from the word before on is shared between the two by their letters.
        let squeezed = |run: usize| -> Option<(f64, f64)> {
            let (a, b) = (sound.time(sound.runs[run].0), sound.time(sound.runs[run].1));
            let prev = last_start.filter(|&p| p >= a && last)?;
            if b - s > MIN_WORD_SECS {
                return None;
            }
            let mine = letters(&words[i]) as f64;
            let t = prev + (b - prev) * last_letters / (last_letters + mine);
            (t >= lower && t <= b - MIN_WORD_SECS).then_some((t, b))
        };
        let found = match sound.around(s) {
            Place::In(run) => onset_ok(run, true)
                .map(|t| (t, e))
                .or_else(|| squeezed(run)),
            Place::Between(before, after) => before
                .and_then(|r| {
                    // Given past its own sound: the stretch just before belongs to nobody else.
                    // The line's last word given in the silence after the line can't be early,
                    // so its sound is looked for twice as far back.
                    let window = if last && after.is_none() {
                        2.0 * WINDOW_SECS
                    } else {
                        WINDOW_SECS
                    };
                    let t = onset_within(r, true, window)?;
                    let end = sound.time(sound.runs[r].1).min(e);
                    Some((t, end))
                })
                .or_else(|| after.and_then(|r| onset_ok(r, false).map(|t| (t, e))))
                .or_else(|| before.filter(|_| after.is_none()).and_then(squeezed)),
        };
        if let Some((t, end)) = found.filter(|(t, _)| (t - s).abs() > TOLERANCE_SECS) {
            let end = end.max(t + MIN_WORD_SECS).min(next.max(t));
            times[i] = (t, end.max(t));
            moved.push(Moved {
                word: i,
                from: s,
                to: t,
            });
        }
        last_start = Some(times[i].0);
        last_end = Some(given[i].1.max(times[i].1));
        last_letters = letters(&words[i]) as f64;
    }
    tidy(words, times);
    moved
}

fn letters(word: &str) -> usize {
    word.chars().filter(|c| c.is_alphanumeric()).count()
}

/// Signs between said words stay between them, and no word ends after the next one starts.
fn tidy(words: &[String], times: &mut [(f64, f64)]) {
    let n = times.len().min(words.len());
    let mut floor = 0.0f64;
    for i in 0..n {
        if !is_said(&words[i]) {
            let next = (i + 1..n)
                .find(|&j| is_said(&words[j]))
                .map_or(f64::INFINITY, |j| times[j].0);
            let t = times[i].0.max(floor).min(next.max(floor));
            times[i] = (t, t);
        }
        floor = floor.max(times[i].0);
    }
    for i in 0..n.saturating_sub(1) {
        let next = times[i + 1].0;
        if times[i].1 > next {
            times[i].1 = next.max(times[i].0);
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub const RATE: u32 = 24_000;

    /// Silence with a faint hiss, and a 180 Hz tone in each (start, end): mono 16-bit at `RATE`.
    pub fn voice(secs: f64, sounds: &[(f64, f64)]) -> Vec<u8> {
        let n = (secs * RATE as f64) as usize;
        let mut seed = 7u32;
        let mut out = Vec::with_capacity(n * 2);
        for i in 0..n {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let hiss = ((seed >> 16) as f64 / 65_536.0 - 0.5) * 20.0;
            let t = i as f64 / RATE as f64;
            let on = sounds.iter().any(|&(a, b)| t >= a && t < b);
            let tone = if on {
                12_000.0 * (t * 180.0 * std::f64::consts::TAU).sin()
            } else {
                0.0
            };
            out.extend_from_slice(&((tone + hiss) as i16).to_le_bytes());
        }
        out
    }

    fn words(list: &[&str]) -> Vec<String> {
        list.iter().map(|w| w.to_string()).collect()
    }

    fn near(a: f64, b: f64) -> bool {
        (a - b).abs() < 0.011
    }

    #[test]
    fn a_late_first_word_starts_with_its_sound() {
        let pcm = voice(2.0, &[(0.12, 0.5), (0.5, 0.9)]);
        let w = words(&["One", "day"]);
        let mut t = vec![(0.37, 0.5), (0.5, 0.9)];
        let moved = snap(&pcm, RATE, &w, &mut t);
        assert_eq!(moved.len(), 1, "{moved:?}");
        assert!(near(t[0].0, 0.12), "{t:?}");
        assert_eq!(t[1], (0.5, 0.9));
    }

    #[test]
    fn a_late_word_after_a_pause_starts_with_its_sound() {
        // "Stop. Cancel it": the service gave "Cancel" 0.2 s after it is heard.
        let pcm = voice(2.0, &[(0.1, 0.45), (0.65, 1.0), (1.0, 1.3)]);
        let w = words(&["Stop.", "Cancel", "it"]);
        let mut t = vec![(0.1, 0.45), (0.85, 1.0), (1.0, 1.3)];
        let moved = snap(&pcm, RATE, &w, &mut t);
        assert_eq!(moved.iter().map(|m| m.word).collect::<Vec<_>>(), [1]);
        assert!(near(t[1].0, 0.65), "{t:?}");
        assert!(near(moved[0].from, 0.85) && near(moved[0].to, 0.65));
    }

    #[test]
    fn an_early_word_waits_for_its_sound() {
        let pcm = voice(2.0, &[(0.1, 0.4), (0.8, 1.2)]);
        let w = words(&["Wait.", "Now"]);
        let mut t = vec![(0.1, 0.4), (0.6, 1.2)];
        snap(&pcm, RATE, &w, &mut t);
        assert!(near(t[1].0, 0.8), "{t:?}");
        assert_eq!(t[1].1, 1.2);
    }

    #[test]
    fn a_word_given_past_its_own_sound_goes_back_to_it() {
        // "Much" is short and was given in the pause after it.
        let pcm = voice(2.0, &[(0.1, 0.4), (0.6, 0.8), (1.1, 1.5)]);
        let w = words(&["So", "much.", "Then"]);
        let mut t = vec![(0.1, 0.4), (0.9, 1.0), (1.1, 1.5)];
        snap(&pcm, RATE, &w, &mut t);
        assert!(near(t[1].0, 0.6), "{t:?}");
        assert!(t[1].1 <= 0.81, "{t:?}");
        assert_eq!(t[2], (1.1, 1.5));
    }

    #[test]
    fn a_last_word_given_after_the_sound_shares_it_with_the_word_before() {
        // "music down.": the service put "down." in the silence after the line, and "inside." in
        // its last moment, as on short 23.
        let pcm = voice(1.4, &[(0.1, 0.9)]);
        for given in [1.0, 0.88] {
            let w = words(&["music", "down."]);
            let mut t = vec![(0.1, given), (given, given + 0.02)];
            let moved = snap(&pcm, RATE, &w, &mut t);
            assert_eq!(moved.len(), 1, "{given}: {t:?}");
            // Five letters and four: 5/9 of the sound from 0.1 to 0.9.
            assert!(near(t[1].0, 0.1 + 0.8 * 5.0 / 9.0), "{given}: {t:?}");
            assert!(near(t[1].1, 0.9) && t[0].1 <= t[1].0, "{given}: {t:?}");
        }
        // With a start of its own after a gap, that one, even farther back than other words go.
        let gapped = voice(1.6, &[(0.1, 0.5), (0.6, 0.9)]);
        let w = words(&["music", "down."]);
        let mut t = vec![(0.1, 1.2), (1.2, 1.22)];
        snap(&gapped, RATE, &w, &mut t);
        assert!(near(t[1].0, 0.6), "{t:?}");
        // Not when sound is left for it, nor for a word that isn't the line's last.
        let w = words(&["music", "down", "low."]);
        let given = vec![(0.1, 0.4), (0.83, 0.85), (0.85, 0.9)];
        let mut t = given.clone();
        assert!(snap(&pcm, RATE, &w, &mut t).is_empty(), "{t:?}");
        let w = words(&["music", "down."]);
        let given = vec![(0.1, 0.5), (0.5, 0.9)];
        let mut t = given.clone();
        assert!(snap(&pcm, RATE, &w, &mut t).is_empty(), "{t:?}");
    }

    #[test]
    fn words_near_their_sound_are_left_alone() {
        let pcm = voice(2.0, &[(0.1, 0.4), (0.7, 1.1)]);
        let w = words(&["Fine", "here"]);
        let given = vec![(0.13, 0.4), (0.67, 1.1)];
        let mut t = given.clone();
        assert!(snap(&pcm, RATE, &w, &mut t).is_empty());
        assert_eq!(t, given);
    }

    #[test]
    fn running_speech_is_never_moved() {
        // Two words in one sound, and a word with a stop inside ("out·side") before another.
        let pcm = voice(2.0, &[(0.1, 0.9), (1.0, 1.3), (1.35, 1.6), (1.6, 1.9)]);
        let w = words(&["going", "on", "outside", "now"]);
        let given = vec![(0.1, 0.45), (0.45, 0.9), (1.0, 1.62), (1.62, 1.9)];
        let mut t = given.clone();
        assert!(snap(&pcm, RATE, &w, &mut t).is_empty(), "{t:?}");
        assert_eq!(t, given);
    }

    #[test]
    fn moves_keep_the_order_and_never_overlap() {
        let pcm = voice(
            3.0,
            &[(0.1, 0.3), (0.5, 0.7), (0.9, 1.1), (1.3, 1.5), (1.7, 2.0)],
        );
        let w = words(&["a", "—", "b", "c", "d", "e"]);
        let mut t = vec![
            (0.32, 0.45),
            (0.45, 0.45),
            (0.78, 0.95),
            (0.95, 1.4),
            (1.4, 1.85),
            (1.85, 2.0),
        ];
        snap(&pcm, RATE, &w, &mut t);
        for p in t.windows(2) {
            assert!(p[0].0 <= p[1].0 && p[0].1 <= p[1].0 + 1e-9, "{t:?}");
        }
        assert!(t.iter().all(|(a, b)| a <= b), "{t:?}");
        // The sign stays between its words.
        assert!(t[1].0 >= t[0].0 && t[1].0 <= t[2].0, "{t:?}");
    }

    #[test]
    fn a_line_without_silence_moves_nothing() {
        let pcm = voice(1.0, &[(0.0, 1.0)]);
        let w = words(&["all", "sound"]);
        let given = vec![(0.2, 0.5), (0.5, 1.0)];
        let mut t = given.clone();
        assert!(snap(&pcm, RATE, &w, &mut t).is_empty());
        assert_eq!(t, given);
        assert!(snap(&[], RATE, &w, &mut t).is_empty());
    }

    /// `cargo test --lib video::voice_onsets::tests::how_long -- --ignored`: a minute of voice.
    #[test]
    #[ignore]
    fn how_long() {
        let sounds: Vec<(f64, f64)> = (0..150)
            .map(|i| (i as f64 * 0.4 + 0.05, i as f64 * 0.4 + 0.3))
            .collect();
        let pcm = voice(60.0, &sounds);
        let w: Vec<String> = (0..150).map(|i| format!("w{i}")).collect();
        let mut t: Vec<(f64, f64)> = sounds.iter().map(|&(a, b)| (a + 0.15, b)).collect();
        let started = std::time::Instant::now();
        let moved = snap(&pcm, RATE, &w, &mut t);
        let took = started.elapsed();
        println!("a minute of voice: {took:?}, {} moved", moved.len());
        assert_eq!(moved.len(), 150);
        assert!(took.as_millis() < 50, "{took:?}");
    }
}
