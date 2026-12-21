//! Sound effects made by code, to the sample, with nothing recorded, downloaded or paid for:
//! footsteps on six grounds, clicks, thuds, whooshes and chimes. Each sound comes from a seed, so
//! the same request always gives the same file, and every step of a walk has its own seed, so no
//! two in a row are alike. A walk is one file with each heel on the exact sample of its frame.
//!
//! Built after the foley of an Apache-2.0 animation engine (noise through bands, oscillators and
//! envelopes, and three short reflections so that everything sounds in the same room), rewritten
//! here with our own filters. Loudness is measured as `nyxs/lib/sfxSynth.mjs` does (the loudest
//! 0.4 s, K-weighted), so these sit under a voice at the same levels as the library's effects.

use std::collections::HashMap;
use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{env, media, project, render, sfx_library, tools};

pub const SR: u32 = 48_000;
const SRF: f64 = SR as f64;

/// Loudness of each kind, as its loudest 0.4 s in LUFS (the levels of `sfxSynth.mjs`: a voice is
/// mixed around -16). Steps sit a little under the "small" effects: there are many of them.
const STEP_LUFS: f64 = -27.0;
const CLICK_LUFS: f64 = -26.0;
const CHIME_LUFS: f64 = -26.0;
const WHOOSH_LUFS: f64 = -23.0;
const THUD_LUFS: f64 = -21.0;
/// Never over -3 dBFS: a short click would need more peak than the mix has to reach its level.
const PEAK: f64 = 0.707;
/// The same room for everything: (seconds late, gain) of three short reflections, each from the
/// other side.
const ROOM: [(f64, f64); 3] = [(0.067, 0.098), (0.139, 0.086), (0.231, 0.039)];
/// A walk with a longer pause is cut in two files, so a clip isn't mostly silence.
const WALK_GAP_SECS: f64 = 2.0;
const MAX_STEPS: usize = 4000;
const MAX_SOUNDS: usize = 80;
/// What a step's sound lasts at most: a creak or the last drop of a puddle.
const STEP_SECS: f64 = 0.5;

/// The ground a foot lands on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Surface {
    Grass,
    Gravel,
    Wood,
    Snow,
    Water,
    Tile,
}

impl Surface {
    #[cfg(test)]
    pub const ALL: [Surface; 6] = [
        Surface::Grass,
        Surface::Gravel,
        Surface::Wood,
        Surface::Snow,
        Surface::Water,
        Surface::Tile,
    ];

    /// Indoors a step has walls round it: the room is on by default.
    fn indoors(self) -> bool {
        matches!(self, Surface::Wood | Surface::Tile)
    }

    pub fn name(self) -> &'static str {
        match self {
            Surface::Grass => "grass",
            Surface::Gravel => "gravel",
            Surface::Wood => "wood",
            Surface::Snow => "snow",
            Surface::Water => "water",
            Surface::Tile => "tile",
        }
    }
}

/// A generated one-shot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Step,
    Click,
    Thud,
    Whoosh,
    Chime,
}

impl Kind {
    fn level(self) -> f64 {
        match self {
            Kind::Step => STEP_LUFS,
            Kind::Click => CLICK_LUFS,
            Kind::Thud => THUD_LUFS,
            Kind::Whoosh => WHOOSH_LUFS,
            Kind::Chime => CHIME_LUFS,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Kind::Step => "step",
            Kind::Click => "click",
            Kind::Thud => "thud",
            Kind::Whoosh => "whoosh",
            Kind::Chime => "chime",
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Noise, filters and envelopes.

/// SplitMix64: small, fast and the same on every computer.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Rng {
        Rng(seed ^ 0x6a09_e667_f3bc_c909)
    }

    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// 0 to 1.
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }

    fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.unit()
    }

    fn chance(&mut self, p: f64) -> bool {
        self.unit() < p
    }

    /// Noise of unit variance. Uniform, not Gaussian: once filtered into a band it sounds the same,
    /// and it costs a fraction of a logarithm and a cosine a sample.
    fn noise(&mut self) -> f64 {
        (2.0 * self.unit() - 1.0) * 1.732_050_807_568_877_2
    }
}

/// One seed from several numbers (FNV-1a over their bytes).
fn mix(parts: &[u64]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for p in parts {
        for b in p.to_le_bytes() {
            h = (h ^ b as u64).wrapping_mul(0x0100_0000_01b3);
        }
    }
    h
}

/// A second-order filter (the Audio EQ Cookbook's).
#[derive(Clone, Copy)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    x: [f64; 2],
    y: [f64; 2],
}

impl Biquad {
    fn from(b: [f64; 3], a: [f64; 3]) -> Biquad {
        Biquad {
            b: [b[0] / a[0], b[1] / a[0], b[2] / a[0]],
            a: [a[1] / a[0], a[2] / a[0]],
            x: [0.0; 2],
            y: [0.0; 2],
        }
    }

    fn parts(hz: f64, q: f64) -> (f64, f64) {
        let w = 2.0 * PI * hz.clamp(10.0, SRF * 0.45) / SRF;
        (w.cos(), w.sin() / (2.0 * q))
    }

    fn lowpass(hz: f64, q: f64) -> Biquad {
        let (c, al) = Biquad::parts(hz, q);
        Biquad::from(
            [(1.0 - c) / 2.0, 1.0 - c, (1.0 - c) / 2.0],
            [1.0 + al, -2.0 * c, 1.0 - al],
        )
    }

    fn highpass(hz: f64, q: f64) -> Biquad {
        let (c, al) = Biquad::parts(hz, q);
        Biquad::from(
            [(1.0 + c) / 2.0, -(1.0 + c), (1.0 + c) / 2.0],
            [1.0 + al, -2.0 * c, 1.0 - al],
        )
    }

    /// Peak gain 1 at `hz`.
    fn bandpass(hz: f64, q: f64) -> Biquad {
        let (c, al) = Biquad::parts(hz, q);
        Biquad::from([al, 0.0, -al], [1.0 + al, -2.0 * c, 1.0 - al])
    }

    fn tick(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.b[1] * self.x[0] + self.b[2] * self.x[1]
            - self.a[0] * self.y[0]
            - self.a[1] * self.y[1];
        self.x = [x, self.x[0]];
        self.y = [y, self.y[0]];
        y
    }

    fn run(mut self, buf: &mut [f64]) {
        for v in buf.iter_mut() {
            *v = self.tick(*v);
        }
    }
}

fn samples(secs: f64) -> usize {
    (secs * SRF).round().max(1.0) as usize
}

fn time(i: usize) -> f64 {
    i as f64 / SRF
}

/// Noise between two frequencies, at unit loudness (RMS 1).
fn band(n: usize, lo: f64, hi: f64, rng: &mut Rng) -> Vec<f64> {
    let mut s: Vec<f64> = (0..n).map(|_| rng.noise()).collect();
    Biquad::highpass(lo, std::f64::consts::FRAC_1_SQRT_2).run(&mut s);
    Biquad::lowpass(hi, std::f64::consts::FRAC_1_SQRT_2).run(&mut s);
    let rms = (s.iter().map(|v| v * v).sum::<f64>() / n as f64).sqrt();
    if rms > 0.0 {
        s.iter_mut().for_each(|v| *v /= rms);
    }
    s
}

/// An envelope that rises in `a` seconds and dies away in `d`, (1 - e^-t/a)·e^-t/d, sample by
/// sample by multiplying instead of two exponentials each time.
struct Gate {
    rise: f64,
    fall: f64,
    kr: f64,
    kf: f64,
}

impl Gate {
    fn new(a: f64, d: f64) -> Gate {
        Gate {
            rise: 1.0,
            fall: 1.0,
            kr: (-1.0 / (a * SRF)).exp(),
            kf: (-1.0 / (d * SRF)).exp(),
        }
    }

    fn next(&mut self) -> f64 {
        let v = (1.0 - self.rise) * self.fall;
        self.rise *= self.kr;
        self.fall *= self.kf;
        v
    }
}

/// A sine gliding from `from` Hz to `to` Hz (`rate`: how fast, per second; the gap shrinks as
/// e^-rate·t), shaped by a `Gate` of `a` and `d`. A turning phasor, retuned every 16 samples,
/// instead of a sine and an exponential each sample.
fn chirp(n: usize, from: f64, to: f64, rate: f64, a: f64, d: f64) -> Vec<f64> {
    let mut out = Vec::with_capacity(n);
    let (mut re, mut im) = (1.0f64, 0.0f64);
    let (mut cw, mut sw) = (1.0, 0.0);
    let mut gap = 1.0;
    let shrink = (-rate / SRF).exp();
    let mut env = Gate::new(a, d);
    for i in 0..n {
        if i % 16 == 0 {
            let w = 2.0 * PI * (to + (from - to) * gap) / SRF;
            (sw, cw) = w.sin_cos();
            let m = (re * re + im * im).sqrt();
            (re, im) = (re / m, im / m);
        }
        (re, im) = (re * cw - im * sw, re * sw + im * cw);
        out.push(im * env.next());
        gap *= shrink;
    }
    out
}

/// A steady sine shaped by a `Gate`.
fn ring(n: usize, hz: f64, a: f64, d: f64) -> Vec<f64> {
    chirp(n, hz, hz, 0.0, a, d)
}

/// A sine whose pitch follows `hz(t)`, at full level: for the few whose pitch isn't a glide.
fn tone(n: usize, hz: impl Fn(f64) -> f64) -> Vec<f64> {
    let mut ph = 0.0;
    (0..n)
        .map(|i| {
            ph += 2.0 * PI * hz(time(i)) / SRF;
            ph.sin()
        })
        .collect()
}

/// Adds `src` into `out` from sample `at` on.
fn add(out: &mut [f64], at: usize, src: &[f64], gain: f64) {
    for (o, s) in out.iter_mut().skip(at).zip(src) {
        *o += s * gain;
    }
}

/// Noise between `lo` and `hi` that rises in `a` and dies away in `d`, as long as it is heard.
fn burst(lo: f64, hi: f64, a: f64, d: f64, rng: &mut Rng) -> Vec<f64> {
    let mut s = band(samples(a + d * 5.0), lo, hi, rng);
    let mut env = Gate::new(a, d);
    s.iter_mut().for_each(|v| *v *= env.next());
    s
}

/// A struck thing's tone: a few partials (pitch drops a little as it's hit) that die away in `d`.
fn note(out: &mut [f64], at: usize, f: f64, v: f64, d: f64) {
    let n = samples(6.0 * d);
    add(out, at, &chirp(n, f * 1.013, f, 66.0, 0.003, d), v);
    add(out, at, &ring(n, 2.01 * f, 0.003, d), 0.35 * v);
    add(out, at, &ring(n, 3.98 * f, 0.003, d), 0.14 * v);
}

/// The weight of a body coming down: a low sine falling in pitch.
fn body(out: &mut [f64], at: usize, f0: f64, d: f64, gain: f64) {
    add(
        out,
        at,
        &chirp(samples(d * 6.0), f0 * 1.9, f0, 70.0, 0.0008, d),
        gain,
    );
}

/// Tiny bursts of a crunch (gravel, snow, stems): `count` of them over `span` seconds, earlier ones
/// denser when `front` is over 1.
#[allow(clippy::too_many_arguments)]
fn grains(
    out: &mut [f64],
    at: usize,
    count: usize,
    span: f64,
    front: f64,
    hz: (f64, f64),
    tau: (f64, f64),
    gain: f64,
    swell: bool,
    rng: &mut Rng,
) {
    for _ in 0..count {
        let u = rng.unit().powf(front);
        let t = span * u;
        let shape = if swell {
            (PI * u.powf(0.7)).sin()
        } else {
            1.0 - 0.6 * u
        };
        let tau = rng.range(tau.0, tau.1);
        let n = samples(tau * 5.0);
        let mut g: Vec<f64> = (0..n).map(|_| rng.noise()).collect();
        Biquad::bandpass(rng.range(hz.0, hz.1), 1.3).run(&mut g);
        let mut env = Gate::new(1e-6, tau);
        g.iter_mut().for_each(|v| *v *= env.next());
        add(
            out,
            at + samples(t),
            &g,
            gain * shape * rng.range(0.3, 1.0) * 2.2,
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Footsteps.

/// One landing of the heel and, a moment later, the ball of the foot.
fn step_sound(surface: Surface, weight: f64, seed: u64) -> Vec<f64> {
    let mut rng = Rng::new(seed);
    let mut out = vec![0.0; samples(STEP_SECS)];
    let w = weight.clamp(0.4, 2.0);
    // A heavier step is lower and lands harder; each step a little different.
    let p = rng.range(0.92, 1.08) / w.sqrt();
    let toe_at = samples(rng.range(0.045, 0.08) / w.powf(0.15));
    let toe = rng.range(0.4, 0.62);
    for (at, g, heel) in [(0, 1.0, true), (toe_at, toe, false)] {
        impact(&mut out, at, g * w.powf(0.6), heel, surface, p, &mut rng);
    }
    Biquad::highpass(35.0, std::f64::consts::FRAC_1_SQRT_2).run(&mut out);
    let n = out.len();
    let fade = samples(0.03);
    for i in 0..fade {
        out[n - 1 - i] *= i as f64 / fade as f64;
    }
    out
}

fn impact(out: &mut [f64], at: usize, g: f64, heel: bool, s: Surface, p: f64, rng: &mut Rng) {
    let part = if heel { 1.0 } else { 0.55 };
    match s {
        Surface::Tile => {
            add(
                out,
                at,
                &burst(2000.0 * p, 9000.0, 0.0003, 0.004, rng),
                0.5 * g,
            );
            add(
                out,
                at,
                &burst(400.0 * p, 2500.0, 0.0008, 0.014, rng),
                0.6 * g * part,
            );
            if heel {
                for hz in [2900.0, 4300.0] {
                    let f = hz * p * rng.range(0.96, 1.04);
                    add(out, at, &ring(samples(0.2), f, 1e-6, 0.035), 0.05 * g);
                }
            }
            body(out, at, 90.0 * p, 0.02, 0.35 * g * part);
        }
        Surface::Wood => {
            add(
                out,
                at,
                &burst(900.0 * p, 5000.0, 0.0004, 0.006, rng),
                0.55 * g,
            );
            add(
                out,
                at,
                &burst(250.0 * p, 1500.0, 0.001, 0.025, rng),
                0.6 * g * part,
            );
            let (f1, f2) = (rng.range(150.0, 190.0) * p, rng.range(330.0, 420.0) * p);
            add(
                out,
                at,
                &ring(samples(0.35), f1, 0.001, 0.07),
                0.45 * g * part,
            );
            if heel {
                add(out, at, &ring(samples(0.25), f2, 0.001, 0.045), 0.22 * g);
            }
            body(out, at, 70.0 * p, 0.03, 0.4 * g * part);
            if heel && rng.chance(0.2) {
                creak(out, at + samples(rng.range(0.03, 0.06)), 0.1 * g, rng);
            }
        }
        Surface::Gravel => {
            let (count, span) = if heel {
                (rng.range(28.0, 44.0), rng.range(0.09, 0.14))
            } else {
                (rng.range(12.0, 20.0), 0.06)
            };
            grains(
                out,
                at,
                count as usize,
                span,
                1.7,
                (1400.0 * p, 6500.0),
                (0.0008, 0.0025),
                0.5 * g,
                false,
                rng,
            );
            add(
                out,
                at,
                &burst(200.0, 900.0, 0.002, 0.03, rng),
                0.25 * g * part,
            );
            body(out, at, 80.0 * p, 0.02, 0.25 * g * part);
        }
        Surface::Grass => {
            add(
                out,
                at,
                &burst(1200.0, 7000.0, 0.01, 0.05, rng),
                0.45 * g * part,
            );
            add(
                out,
                at,
                &burst(150.0 * p, 800.0, 0.003, 0.03, rng),
                0.4 * g * part,
            );
            let stems = if heel { rng.range(6.0, 12.0) } else { 3.0 };
            grains(
                out,
                at,
                stems as usize,
                0.08,
                1.0,
                (2500.0, 8000.0),
                (0.0004, 0.0009),
                0.25 * g,
                false,
                rng,
            );
            body(out, at, 70.0 * p, 0.02, 0.25 * g * part);
        }
        Surface::Snow => {
            let (count, span) = if heel {
                (rng.range(50.0, 80.0), rng.range(0.13, 0.2))
            } else {
                (rng.range(20.0, 30.0), 0.08)
            };
            grains(
                out,
                at,
                count as usize,
                span,
                1.0,
                (500.0 * p, 3800.0),
                (0.001, 0.004),
                0.35 * g,
                true,
                rng,
            );
            add(
                out,
                at,
                &burst(700.0, 2200.0, 0.02, 0.06, rng),
                0.18 * g * part,
            );
            body(out, at, 65.0 * p, 0.03, 0.3 * g * part);
        }
        Surface::Water => {
            add(
                out,
                at,
                &burst(150.0 * p, 900.0, 0.001, 0.02, rng),
                0.55 * g * part,
            );
            add(
                out,
                at,
                &burst(600.0, 6000.0, 0.004, 0.08, rng),
                0.5 * g * part,
            );
            let drops = if heel { rng.range(4.0, 9.0) } else { 2.0 };
            for _ in 0..drops as usize {
                let when = at + samples(rng.range(0.02, 0.28));
                let f0 = rng.range(700.0, 1900.0);
                let d = rng.range(0.006, 0.014);
                // A bubble's pitch rises as it closes.
                let drop = chirp(samples(d * 6.0), f0, f0 * 1.8, 1.0 / 0.006, 0.0004, d);
                add(out, when, &drop, rng.range(0.08, 0.25) * g);
            }
            body(out, at, 70.0 * p, 0.015, 0.2 * g * part);
        }
    }
}

/// An old board giving under the weight: stick and slip, a ringing band excited a few dozen times.
fn creak(out: &mut [f64], at: usize, gain: f64, rng: &mut Rng) {
    let dur = rng.range(0.12, 0.25);
    let n = samples(dur);
    let rate = rng.range(25.0, 45.0);
    let mut s = vec![0.0; n];
    let mut t = 0.0;
    while t < dur {
        let i = samples(t).min(n - 1);
        s[i] += rng.range(0.5, 1.0) * (PI * t / dur).sin();
        t += rng.range(0.7, 1.3) / rate;
    }
    let fc = rng.range(650.0, 1100.0);
    Biquad::bandpass(fc, 10.0).run(&mut s);
    Biquad::bandpass(fc * 1.01, 10.0).run(&mut s);
    let peak = s.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    if peak > 0.0 {
        add(out, at, &s, gain / peak);
    }
}

// ---------------------------------------------------------------------------------------------
// Stereo, the room and loudness.

/// Two channels at `SR`.
#[derive(Clone, Debug, Default)]
pub struct Stereo {
    pub l: Vec<f64>,
    pub r: Vec<f64>,
}

impl Stereo {
    fn silent(n: usize) -> Stereo {
        Stereo {
            l: vec![0.0; n],
            r: vec![0.0; n],
        }
    }

    fn len(&self) -> usize {
        self.l.len()
    }

    pub fn secs(&self) -> f64 {
        self.len() as f64 / SRF
    }

    /// A mono sound at `pan` (-1 left to 1 right).
    fn put(&mut self, at: usize, mono: &[f64], gain: f64, pan: f64) {
        let pan = pan.clamp(-1.0, 1.0);
        let (gl, gr) = ((0.5 - 0.46 * pan).sqrt(), (0.5 + 0.46 * pan).sqrt());
        let end = (at + mono.len()).min(self.len());
        for i in at..end {
            let v = mono[i - at] * gain;
            self.l[i] += v * gl;
            self.r[i] += v * gr;
        }
    }

    fn scale(&mut self, g: f64) {
        self.l
            .iter_mut()
            .chain(self.r.iter_mut())
            .for_each(|v| *v *= g);
    }

    fn peak(&self) -> f64 {
        self.l
            .iter()
            .chain(&self.r)
            .fold(0.0f64, |m, v| m.max(v.abs()))
    }
}

/// Three short reflections, each from the other side, so everything sounds in the same room. All
/// three come from the dry sound, in one pass (a reflection of a reflection is under 1 %).
fn same_room(s: &mut Stereo) {
    let n = s.len();
    let extra = samples(ROOM[2].0 + 0.05);
    let (l0, r0) = (std::mem::take(&mut s.l), std::mem::take(&mut s.r));
    let delays = ROOM.map(|(dt, g)| (samples(dt), g));
    s.l = vec![0.0; n + extra];
    s.r = vec![0.0; n + extra];
    for i in 0..n + extra {
        let (mut l, mut r) = if i < n { (l0[i], r0[i]) } else { (0.0, 0.0) };
        for &(d, g) in &delays {
            if i >= d && i - d < n {
                l += r0[i - d] * g;
                r += l0[i - d] * g;
            }
        }
        s.l[i] = l;
        s.r[i] = r;
    }
}

/// The energy of a channel through BS.1770's K-weighting (48 kHz), summed by tenths of a second.
fn k_energy(ch: &[f64], hop: usize) -> Vec<f64> {
    let mut shelf = Biquad::from(
        [
            1.535_124_859_586_97,
            -2.691_696_189_406_38,
            1.198_392_810_852_85,
        ],
        [1.0, -1.690_659_293_182_41, 0.732_480_774_215_85],
    );
    let mut low = Biquad::from(
        [1.0, -2.0, 1.0],
        [1.0, -1.990_047_454_833_98, 0.990_072_250_366_21],
    );
    ch.chunks(hop)
        .map(|c| {
            c.iter()
                .map(|&x| {
                    let v = low.tick(shelf.tick(x));
                    v * v
                })
                .sum()
        })
        .collect()
}

/// The loudest 0.4 s (BS.1770's momentary loudness, a window every 0.1 s), in LUFS; -70 for
/// silence. A sound shorter than the window counts as padded with silence.
pub fn momentary_max(s: &Stereo) -> f64 {
    let hop = samples(0.1);
    let (l, r) = (k_energy(&s.l, hop), k_energy(&s.r, hop));
    let parts: Vec<f64> = l.iter().zip(&r).map(|(a, b)| a + b).collect();
    let windows = parts.len().saturating_sub(3).max(1);
    let mut best = -70.0f64;
    for w in 0..windows {
        let ms = parts.iter().skip(w).take(4).sum::<f64>() / (4 * hop) as f64;
        if ms > 0.0 {
            best = best.max(-0.691 + 10.0 * ms.log10());
        }
    }
    best
}

/// Brings a sound to `lufs` (its loudest 0.4 s), never over the peak.
fn level(s: &mut Stereo, lufs: f64) -> f64 {
    let now = momentary_max(s);
    if now <= -69.0 {
        return now;
    }
    let g = 10f64.powf((lufs - now) / 20.0);
    let g = g.min(PEAK / (s.peak() + 1e-12));
    s.scale(g);
    now + 20.0 * g.log10()
}

/// 16-bit stereo WAV at `SR`.
pub fn wav_bytes(s: &Stereo) -> Vec<u8> {
    let data = (s.len() * 4) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&SR.to_le_bytes());
    out.extend_from_slice(&(SR * 4).to_le_bytes());
    out.extend_from_slice(&4u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    let q = |v: f64| ((v * 32767.0).round().clamp(-32768.0, 32767.0) as i16).to_le_bytes();
    for i in 0..s.len() {
        out.extend_from_slice(&q(s.l[i]));
        out.extend_from_slice(&q(s.r[i]));
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Walks.

/// One landing of a foot, as a walk is asked for.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepIn {
    /// Composition frame the heel lands on; a fraction lands between two frames.
    pub frame: f64,
    #[serde(default)]
    pub surface: Option<Surface>,
    /// 1 walks; a run or a heavy person lands harder (0.4 to 2).
    #[serde(default = "one")]
    pub weight: f64,
    /// -1 left to 1 right.
    #[serde(default)]
    pub pan: f64,
    /// 0 to 1: how near it is (1 close to the camera).
    #[serde(default = "one")]
    pub gain: f64,
}

fn one() -> f64 {
    1.0
}

/// A walk made: its sound, the frame its file starts on and how loud it came out.
pub struct Walk {
    pub sound: Stereo,
    pub start_frame: i64,
    pub lufs: f64,
    pub steps: usize,
    pub surfaces: Vec<Surface>,
}

/// One file for a walk: each step at the exact sample of its frame, its own seed (so no two in a
/// row are alike), its ground, weight, side and nearness. `room` adds the same room to all of it;
/// by default it does indoors (wood, tile) and not in the open.
pub fn walk(steps: &[StepIn], fps: f64, ground: Surface, room: Option<bool>, seed: u64) -> Walk {
    walk_with(steps, fps, ground, room, seed, None)
}

/// `walk`, with the steps of the grounds `takes` has cut out of the user's recordings instead of
/// made by code. A recording already has its room: by default none is added.
pub fn walk_with(
    steps: &[StepIn],
    fps: f64,
    ground: Surface,
    room: Option<bool>,
    seed: u64,
    takes: Option<&Takes>,
) -> Walk {
    let mut steps: Vec<&StepIn> = steps.iter().filter(|s| s.frame.is_finite()).collect();
    steps.sort_by(|a, b| a.frame.total_cmp(&b.frame));
    steps.truncate(MAX_STEPS);
    let Some(first) = steps.first() else {
        return Walk {
            sound: Stereo::default(),
            start_frame: 0,
            lufs: -70.0,
            steps: 0,
            surfaces: vec![],
        };
    };
    // A cut step starts a hair before its hit: the file starts early enough for the first one.
    let lead = if takes.is_some() {
        LEAD_SECS * fps
    } else {
        0.0
    };
    let start_frame = (first.frame - lead).floor() as i64;
    let (mut sound, surfaces, loudest) = lay(&steps, start_frame, fps, ground, seed, takes);
    let indoors = surfaces.iter().filter(|s| s.indoors()).count() * 2 > surfaces.len();
    if room.unwrap_or(indoors && takes.is_none()) {
        same_room(&mut sound);
    }
    // Leveled as a whole, so near steps stay louder than far ones; the nearest sits at the steps' level.
    let target = STEP_LUFS + 20.0 * loudest.max(0.05).log10();
    let lufs = level(&mut sound, target);
    Walk {
        sound,
        start_frame,
        lufs,
        steps: steps.len(),
        surfaces,
    }
}

/// The steps of a walk (in order) laid into one sound from `start_frame` on, before the room and
/// the level: each at the sample of its frame, with its seed, ground, side and nearness. Answers the
/// sound, the grounds heard and the nearest step's gain.
fn lay(
    steps: &[&StepIn],
    start_frame: i64,
    fps: f64,
    ground: Surface,
    seed: u64,
    takes: Option<&Takes>,
) -> (Stereo, Vec<Surface>, f64) {
    let mut last_cut: HashMap<Surface, usize> = HashMap::new();
    let at = |f: f64| ((f - start_frame as f64) / fps * SRF).round().max(0.0) as usize;
    let last = steps.last().map_or(0, |s| at(s.frame));
    let mut sound = Stereo::silent(last + samples(STEP_SECS));
    let mut surfaces = Vec::new();
    let mut loudest = 0.0f64;
    for (i, s) in steps.iter().enumerate() {
        let surface = s.surface.unwrap_or(ground);
        if !surfaces.contains(&surface) {
            surfaces.push(surface);
        }
        let gain = s.gain.clamp(0.0, 1.0);
        loudest = loudest.max(gain);
        // Each foot a hair to its own side, so a walk doesn't come from one point.
        let foot = if i % 2 == 0 { -0.06 } else { 0.06 };
        let mut rng = Rng::new(mix(&[seed, i as u64, 7]));
        let wobble = 10f64.powf(rng.range(-1.5, 1.5) / 20.0);
        match takes
            .and_then(|t| t.cuts.get(&surface))
            .filter(|c| !c.is_empty())
        {
            Some(cuts) => {
                // Any of the take's steps but the one this ground played last.
                let mut j = (rng.next() % cuts.len() as u64) as usize;
                if cuts.len() > 1 && last_cut.get(&surface) == Some(&j) {
                    j = (j + 1) % cuts.len();
                }
                last_cut.insert(surface, j);
                let heavy = s.weight.clamp(0.4, 2.0).powf(0.6);
                let place = at(s.frame).saturating_sub(samples(LEAD_SECS));
                sound.put(place, &cuts[j], gain * wobble * heavy, s.pan + foot);
            }
            None => {
                let mono = step_sound(surface, s.weight, mix(&[seed, i as u64, surface as u64]));
                sound.put(at(s.frame), &mono, gain * wobble, s.pan + foot);
            }
        }
    }
    (sound, surfaces, loudest)
}

// ---------------------------------------------------------------------------------------------
// Steps cut out of the user's recordings.

/// How long a cut step runs before its hit, so the hit itself is whole.
const LEAD_SECS: f64 = 0.002;

/// Single steps cut out of the recorded walks of the user's sound library, by ground.
#[derive(Default)]
pub struct Takes {
    cuts: HashMap<Surface, Vec<Vec<f64>>>,
}

/// The library's kind that records walking on a ground (`sfx_library.rs`).
pub fn take_kind(s: Surface) -> &'static str {
    match s {
        Surface::Grass => "steps_grass",
        Surface::Gravel => "steps_gravel",
        Surface::Wood => "steps_wood",
        Surface::Snow => "steps_snow",
        Surface::Water => "steps_water",
        Surface::Tile => "footsteps",
    }
}

/// A recorded walk cut into its steps. A hit is where the energy of 5 ms (over 150 Hz) jumps to over
/// three times what it was 10 ms before, within 20 dB of the loudest, 0.2 s at least after the last.
/// Each step runs to the next hit (0.45 s at most), fades out and is brought to the same loudness, so
/// the walk's own unevenness doesn't come back at random.
pub fn cut_steps(mono: &[f64]) -> Vec<Vec<f64>> {
    let hop = samples(0.005);
    let mut high = mono.to_vec();
    Biquad::highpass(150.0, std::f64::consts::FRAC_1_SQRT_2).run(&mut high);
    let e: Vec<f64> = high
        .chunks(hop)
        .map(|c| c.iter().map(|v| v * v).sum::<f64>() / c.len() as f64)
        .collect();
    let loudest = e.iter().copied().fold(0.0f64, f64::max);
    if loudest <= 0.0 {
        return vec![];
    }
    let floor = loudest * 0.01;
    let gap = (0.2 / 0.005) as usize;
    let mut hits: Vec<usize> = Vec::new();
    for i in 2..e.len() {
        let far = hits.last().is_none_or(|&h| i - h >= gap);
        if far && e[i] > floor && e[i] > 3.0 * e[i - 2].max(floor * 0.05) {
            hits.push(i);
        }
    }
    // Each hit to its sample: where the sound first reaches a tenth of its peak near that hop.
    let starts: Vec<usize> = hits
        .iter()
        .map(|&h| {
            let a = (h * hop).saturating_sub(hop);
            let b = ((h + 3) * hop).min(mono.len());
            let peak = mono[a..b].iter().fold(0.0f64, |m, v| m.max(v.abs()));
            let hit = (a..b)
                .find(|&k| mono[k].abs() > peak * 0.1)
                .unwrap_or(h * hop);
            hit.saturating_sub(samples(LEAD_SECS))
        })
        .collect();
    let mut out = Vec::new();
    for (k, &from) in starts.iter().enumerate() {
        let next = starts.get(k + 1).copied().unwrap_or(mono.len());
        let to = next.min(from + samples(0.45)).min(mono.len());
        if to <= from + samples(0.06) {
            continue;
        }
        let mut cut = mono[from..to].to_vec();
        let fade = samples(0.02).min(cut.len());
        let n = cut.len();
        for i in 0..fade {
            cut[n - 1 - i] *= i as f64 / fade as f64;
        }
        let body = samples(0.1).min(n);
        let rms = (cut[..body].iter().map(|v| v * v).sum::<f64>() / body as f64).sqrt();
        if rms > 0.0 {
            cut.iter_mut().for_each(|v| *v *= 0.1 / rms);
        }
        out.push(cut);
    }
    out
}

/// A recording decoded to mono at `SR`, by the runtime's ffmpeg.
fn decode(tools: &Path, file: &str) -> Result<Vec<f64>, String> {
    let args: Vec<String> = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-i",
        file,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        "pipe:1",
    ]
    .iter()
    .map(|a| a.to_string())
    .collect();
    let mut cmd = env::toolchain().remotion(tools, &args)?;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let child = render::spawn_render_process(&mut cmd)
        .map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
    let out = child
        .wait_with_output()
        .map_err(|e| format!("ffmpeg didn't finish: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "Couldn't read {file}: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(media::wav_samples(&out.stdout)
        .iter()
        .map(|&v| v as f64 / 32768.0)
        .collect())
}

/// The steps of the user's recordings for `grounds`: only takes already in the library, never a new
/// one (that spends their credits). A ground without one is said in `warnings`, and made by code.
pub fn takes_for(tools: &Path, grounds: &[Surface], warnings: &mut Vec<String>) -> Takes {
    let mut takes = Takes::default();
    let Ok(dir) = sfx_library::library_dir() else {
        warnings.push("There is no sound library here: the steps were made by code.".into());
        return takes;
    };
    for &g in grounds {
        let kind = take_kind(g);
        let found = sfx_library::recordings_for(&dir, None, &[json!({ "kind": kind })], warnings);
        let Some(Some(rec)) = found.into_iter().next() else {
            warnings.push(format!(
                "{}: no take of {kind} in the sound library, so its steps were made by code (sound_library make records one).",
                g.name()
            ));
            continue;
        };
        match decode(tools, &rec.file).map(|pcm| cut_steps(&pcm)) {
            Ok(cuts) if cuts.len() >= 2 => {
                takes.cuts.insert(g, cuts);
            }
            Ok(_) => warnings.push(format!(
                "{}: the take of {kind} has no clear steps to cut, so its steps were made by code.",
                g.name()
            )),
            Err(e) => warnings.push(format!("{}: {e}; its steps were made by code.", g.name())),
        }
    }
    takes
}

// ---------------------------------------------------------------------------------------------
// One-shots.

/// A generated effect, as `sfx` asks for it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundIn {
    pub key: String,
    pub kind: Kind,
    #[serde(default)]
    pub surface: Option<Surface>,
    #[serde(default = "one_u64")]
    pub seed: u64,
    #[serde(default = "one")]
    pub pitch: f64,
    /// A whoosh's length.
    #[serde(default)]
    pub secs: Option<f64>,
    #[serde(default)]
    pub room: Option<bool>,
}

fn one_u64() -> u64 {
    1
}

/// A one-shot made: its sound and the second of its hit (a whoosh's middle), which lands on the frame.
pub struct Shot {
    pub sound: Stereo,
    pub hit_secs: f64,
    pub lufs: f64,
}

pub fn shot(s: &SoundIn) -> Shot {
    let seed = mix(&[s.seed, s.kind as u64, s.surface.map_or(9, |x| x as u64)]);
    let mut rng = Rng::new(seed);
    let p = s.pitch.clamp(0.25, 4.0);
    let (mut sound, hit_secs) = match s.kind {
        Kind::Step => {
            let mono = step_sound(s.surface.unwrap_or(Surface::Tile), 1.0 / p, seed);
            let mut st = Stereo::silent(mono.len());
            st.put(0, &mono, 1.0, 0.0);
            (st, 0.0)
        }
        Kind::Click => {
            let mut m = vec![0.0; samples(0.25)];
            note(&mut m, 0, 305.0 * p, 1.0, 0.032);
            note(&mut m, 0, 1323.0 * p, 0.35, 0.021);
            add(
                &mut m,
                0,
                &burst(579.0 * p, 4648.0, 0.0009, 0.017, &mut rng),
                0.69,
            );
            let mut st = Stereo::silent(m.len());
            st.put(0, &m, 1.0, 0.0);
            (st, 0.0)
        }
        Kind::Thud => {
            let n = samples(1.8);
            let low = band(n, 32.0, 237.0, &mut rng);
            let mut env = Gate::new(0.0013, 0.264);
            let m: Vec<f64> = chirp(n, 230.0 * p, 49.0 * p, 27.0, 1e-6, 1e6)
                .iter()
                .zip(&low)
                .map(|(a, b)| (a + 0.32 * b) * env.next())
                .collect();
            let mut st = Stereo::silent(n);
            st.put(0, &m, 1.0, 0.0);
            st.put(0, &burst(143.0, 4056.0, 0.001, 0.082, &mut rng), 0.46, 0.0);
            st.put(
                samples(0.11),
                &burst(63.0, 899.0, 0.016, 0.29, &mut rng),
                0.26,
                -0.37,
            );
            st.put(
                samples(0.32),
                &burst(123.0, 1367.0, 0.046, 0.227, &mut rng),
                0.15,
                0.6,
            );
            (st, 0.0)
        }
        Kind::Whoosh => {
            let dur = s.secs.unwrap_or(0.76).clamp(0.2, 3.0);
            let n = samples(dur);
            let pitch = 1124.0 * p;
            let lo = band(n, 90.0, pitch, &mut rng);
            let hi = band(n, pitch, 3900.0, &mut rng);
            let sw = tone(n, |t| (353.0 - 237.0 * t / dur) * p);
            let mut st = Stereo::silent(n);
            for d in [-1.0, 1.0] {
                let m: Vec<f64> = (0..n)
                    .map(|i| {
                        let u = time(i) / dur;
                        let env = (-((u - 0.51) / 0.218).powi(2)).exp();
                        env * (lo[i] * 0.76 + hi[i] * 0.195 + 0.22 * sw[i]) * (0.5 + d * (u - 0.5))
                    })
                    .collect();
                st.put(0, &m, 1.0, d);
            }
            (st, dur * 0.51)
        }
        Kind::Chime => {
            let mut m = vec![0.0; samples(0.6)];
            // Each seed tuned a little apart, so two chimes in a row aren't one sound twice.
            for f in [1643.0, 2537.0, 4813.0] {
                note(&mut m, 0, f * p * rng.range(0.985, 1.015), 1.0, 0.081);
            }
            let mut st = Stereo::silent(m.len());
            st.put(0, &m, 1.0, 0.31 + rng.range(-0.1, 0.1));
            (st, 0.0)
        }
    };
    let indoors = s.surface.is_some_and(Surface::indoors) || s.kind != Kind::Step;
    if s.room.unwrap_or(indoors) {
        same_room(&mut sound);
    }
    let lufs = level(&mut sound, s.kind.level());
    Shot {
        sound,
        hit_secs,
        lufs,
    }
}

// ---------------------------------------------------------------------------------------------
// Steps of a composition's scenes.

/// Where a ground is: in a stretch of frames, an area of the world (x and z, two corners) or for
/// one cast member. The last that fits a step wins.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Zone {
    pub surface: Surface,
    #[serde(default)]
    pub frames: Option<[f64; 2]>,
    #[serde(default)]
    pub area: Option<[[f64; 2]; 2]>,
    #[serde(default)]
    pub who: Option<String>,
}

/// A walk to make, out of what the scenes' cast logged (`review.mjs` `steps`).
#[derive(Debug)]
pub struct Planned {
    pub name: String,
    pub steps: Vec<StepIn>,
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

/// The walks of the scenes' cast: their steps with the ground of each (from `zones`, else `ground`),
/// how hard they land (a run harder), their side of the picture and how near the camera they are. A
/// walker's pause longer than `WALK_GAP_SECS` starts another walk.
pub fn plan(
    walkers: &[Value],
    fps: f64,
    ground: Surface,
    zones: &[Zone],
    who: &[String],
) -> Vec<Planned> {
    let mut out = Vec::new();
    for w in walkers {
        let name = w
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if !who.is_empty() && !who.contains(&name) {
            continue;
        }
        let mut current: Vec<StepIn> = Vec::new();
        for s in w
            .get("steps")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(frame) = num(s, "frame") else {
                continue;
            };
            let at = s.get("at").and_then(Value::as_array).map(|a| {
                [
                    a.first().and_then(Value::as_f64),
                    a.get(1).and_then(Value::as_f64),
                ]
            });
            let surface = zones
                .iter()
                .rev()
                .find(|z| {
                    z.who.as_ref().is_none_or(|n| *n == name)
                        && z.frames.is_none_or(|[a, b]| frame >= a && frame <= b)
                        && z.area.is_none_or(|[p, q]| match at {
                            Some([Some(x), Some(y)]) => {
                                x >= p[0].min(q[0])
                                    && x <= p[0].max(q[0])
                                    && y >= p[1].min(q[1])
                                    && y <= p[1].max(q[1])
                            }
                            _ => false,
                        })
                })
                .map_or(ground, |z| z.surface);
            let speed = num(s, "speed").unwrap_or(1.3);
            let d = num(s, "d").unwrap_or(3.0);
            let side = num(s, "side").unwrap_or(0.0);
            // Out of the picture it is still heard, further off and to its side.
            let seen = if side.abs() > 1.1 { 0.6 } else { 1.0 };
            let step = StepIn {
                frame,
                surface: Some(surface),
                weight: (0.85 + 0.3 * (speed - 1.3)).clamp(0.7, 1.6),
                pan: (side * 0.7).clamp(-0.85, 0.85),
                gain: ((2.5 / d.max(1.0)).clamp(0.2, 1.0) * seen).clamp(0.1, 1.0),
            };
            if current
                .last()
                .is_some_and(|l| (frame - l.frame) / fps > WALK_GAP_SECS)
            {
                out.push(Planned {
                    name: name.clone(),
                    steps: std::mem::take(&mut current),
                });
            }
            current.push(step);
        }
        if !current.is_empty() {
            out.push(Planned {
                name,
                steps: current,
            });
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Into the project.

/// Writes a sound into the project's `media/` and describes it as an asset (no ffprobe: its length
/// is known).
fn keep(dir: &Path, stem: &str, display: &str, sound: &Stereo) -> Result<Value, String> {
    let target: PathBuf = tools::media_target(dir, None, stem, "wav")?;
    let part = target.with_extension("wav.part");
    fs::write(&part, wav_bytes(sound))
        .map_err(|e| format!("Couldn't write {}: {e}", part.display()))?;
    fs::rename(&part, &target).map_err(|e| format!("Couldn't write {}: {e}", target.display()))?;
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let probe = media::Probe {
        duration_secs: Some(sound.secs()),
        ..Default::default()
    };
    let asset = media::asset_from_probe(
        media::new_id("asset"),
        "audio",
        format!("media/{name}"),
        display.to_string(),
        &probe,
    );
    serde_json::to_value(asset).map_err(|e| e.to_string())
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

/// A file-name piece from a cast member's name.
fn stem_of(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let s = s.trim_matches('-');
    if s.is_empty() {
        "walk".into()
    } else {
        s.chars().take(24).collect()
    }
}

fn walk_value(dir: &Path, name: &str, made: &Walk) -> Result<Value, String> {
    let label = if name.is_empty() {
        "Steps".to_string()
    } else {
        format!("Steps {name}")
    };
    let asset = keep(
        dir,
        &format!("steps-{}", stem_of(name)),
        &label,
        &made.sound,
    )?;
    Ok(json!({
        "name": name,
        "startFrame": made.start_frame,
        "steps": made.steps,
        "surfaces": made.surfaces.iter().map(|s| s.name()).collect::<Vec<_>>(),
        "durationSecs": round3(made.sound.secs()),
        "lufs": (made.lufs * 10.0).round() / 10.0,
        "asset": asset,
    }))
}

/// `video_foley`: generated one-shots (`sounds`, answered as `sfx` answers its sounds) and walks
/// given step by step (`walks: [{name?, steps: [{frame, surface?, weight?, pan?, gain?}]}]`).
pub fn make(workspace: &str, slug: &str, fps: f64, request: &Value) -> Result<Value, String> {
    let started = Instant::now();
    let dir = project::project_dir(workspace, slug)?;
    let sounds: Vec<SoundIn> = match request.get("sounds") {
        Some(v) => serde_json::from_value(v.clone()).map_err(|e| format!("sounds: {e}"))?,
        None => vec![],
    };
    if sounds.len() > MAX_SOUNDS {
        return Err(format!(
            "At most {MAX_SOUNDS} generated sounds at once, got {}.",
            sounds.len()
        ));
    }
    let mut shots = Vec::new();
    for s in &sounds {
        let shot = shot(s);
        let stem = match (s.kind, s.surface) {
            (Kind::Step, Some(g)) => format!("gen-step-{}", g.name()),
            (k, _) => format!("gen-{}", k.name()),
        };
        let asset = keep(&dir, &stem, &format!("SFX {}", s.kind.name()), &shot.sound)?;
        shots.push(json!({
            "key": s.key,
            "kind": s.kind.name(),
            "hitSecs": round3(shot.hit_secs),
            "durationSecs": round3(shot.sound.secs()),
            "lufs": (shot.lufs * 10.0).round() / 10.0,
            "asset": asset,
            "source": "generated",
        }));
    }
    let ground = surface_of(request)?;
    let room = request.get("room").and_then(Value::as_bool);
    let mut walks = Vec::new();
    for (i, w) in request
        .get("walks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        let steps: Vec<StepIn> =
            serde_json::from_value(w.get("steps").cloned().unwrap_or(json!([])))
                .map_err(|e| format!("walks[{i}].steps: {e}"))?;
        let name = w.get("name").and_then(Value::as_str).unwrap_or("");
        let seed = w
            .get("seed")
            .and_then(Value::as_u64)
            .unwrap_or(i as u64 + 1);
        let made = walk(&steps, fps, ground, room, seed);
        if made.steps > 0 {
            walks.push(walk_value(&dir, name, &made)?);
        }
    }
    Ok(
        json!({ "sounds": shots, "walks": walks, "elapsedMs": started.elapsed().as_millis() as u64 }),
    )
}

fn surface_of(request: &Value) -> Result<Surface, String> {
    match request.get("surface") {
        None | Some(Value::Null) => Ok(Surface::Tile),
        Some(v) => serde_json::from_value(v.clone()).map_err(|_| {
            format!("surface must be one of grass, gravel, wood, snow, water, tile, got {v}.")
        }),
    }
}

/// `video_footsteps`: a step for every landing of the cast of the composition's directed scenes,
/// read from the scenes themselves (`found`, what `review.mjs` `steps` answered), one file per walk.
pub fn auto_steps(
    workspace: &str,
    slug: &str,
    found: &Value,
    request: &Value,
    tools: &Path,
) -> Result<Value, String> {
    let started = Instant::now();
    let dir = project::project_dir(workspace, slug)?;
    let fps = num(found, "fps").filter(|f| *f > 0.0).unwrap_or(30.0);
    let ground = surface_of(request)?;
    let zones: Vec<Zone> = match request.get("zones") {
        Some(v) if !v.is_null() => {
            serde_json::from_value(v.clone()).map_err(|e| format!("zones: {e}"))?
        }
        _ => vec![],
    };
    let who: Vec<String> = request
        .get("who")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let room = request.get("room").and_then(Value::as_bool);
    let walkers = found
        .get("walkers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let planned = plan(&walkers, fps, ground, &zones, &who);
    // `generated: false`: the user's own recordings, cut into steps, at the same frames.
    let recorded = request.get("generated").and_then(Value::as_bool) == Some(false);
    let mut warnings = Vec::new();
    let takes = recorded.then(|| {
        let mut grounds: Vec<Surface> = planned
            .iter()
            .flat_map(|p| p.steps.iter().filter_map(|s| s.surface))
            .collect();
        grounds.sort_by_key(|g| *g as u8);
        grounds.dedup();
        takes_for(tools, &grounds, &mut warnings)
    });
    let mut walks = Vec::new();
    let mut synth_ms = 0u128;
    for (i, p) in planned.iter().enumerate() {
        let t = Instant::now();
        let seed = mix(&[i as u64 + 1, p.steps.len() as u64]);
        let made = walk_with(&p.steps, fps, ground, room, seed, takes.as_ref());
        synth_ms += t.elapsed().as_millis();
        if made.steps > 0 {
            let mut v = walk_value(&dir, &p.name, &made)?;
            let taken = made
                .surfaces
                .iter()
                .filter(|g| takes.as_ref().is_some_and(|t| t.cuts.contains_key(g)))
                .count();
            v["source"] = json!(match taken {
                0 => "generated",
                n if n == made.surfaces.len() => "recording",
                _ => "mixed",
            });
            walks.push(v);
        }
    }
    Ok(json!({
        "warnings": warnings,
        "walks": walks,
        "scenes": found.get("scenes").cloned().unwrap_or(json!(0)),
        "fps": fps,
        "synthMs": synth_ms as u64,
        "elapsedMs": started.elapsed().as_millis() as u64,
    }))
}

#[cfg(test)]
#[path = "foley_tests.rs"]
mod tests;
