import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { motionAt, musicTable, poseAt, prepareMotion, SmearBudget, smearFolds, smearOf, stillFrame, stillPose, type SoundLevels } from "../motionLook";
import { followedSounds, MOTION_LOOP_KINDS, MOTION_MOVE_KINDS, type AudioClip, type Clip, type ClipMotion, type Composition } from "../timelineSchema";

const ENGINE = "src-tauri/resources/video-template/nyxs/engine";
const COMP = { width: 1920, height: 1080, fps: 30 };
const shape = (motion: ClipMotion | undefined, over: Partial<Clip> = {}): Clip => ({ id: "s", type: "shape", shape: "rect", fill: "#fff", width: 100, height: 100, from: 0, durationInFrames: 90, motion, ...over }) as Clip;
const at = (motion: ClipMotion, frame: number, over: Partial<Clip> = {}) => ({ ...motionAt(prepareMotion(shape(motion, over), COMP)!, frame, null, stillFrame()) });
/** `rate` values a second, as the backend sends them. */
const level = (bytes: number[], rate = 30) => ({ rate, data: btoa(String.fromCharCode(...bytes)) });
const song = (over: Partial<AudioClip> = {}): AudioClip => ({ id: "music-1", type: "audio", assetId: "song", from: 0, durationInFrames: 60, trimStart: 0, ...over });
const withSong = (clip: AudioClip, volume?: number): Composition => ({ id: "Main", name: "Main", ...COMP, durationInFrames: 90, background: "#000", markers: [], tracks: [{ id: "a", name: "", kind: "audio", volume, clips: [clip] }] });

describe("the copies in the runtime", () => {
  it.each(["motionLook.ts", "textParts.ts"])("%s is byte-identical", (file) => {
    expect(readFileSync(`src/lib/video/${file}`).equals(readFileSync(`${ENGINE}/${file}`))).toBe(true);
  });
});

describe("coming in and leaving", () => {
  it("a clip without movement has nothing to work out", () => {
    expect(prepareMotion(shape(undefined), COMP)).toBeNull();
    expect(prepareMotion(shape({}), COMP)).toBeNull();
  });

  it.each(MOTION_MOVE_KINDS)("%s starts and ends unseen, and in the middle the clip is as it was laid", (kind) => {
    const motion = { in: { kind, durationInFrames: 20, strength: 1 }, out: { kind, durationInFrames: 10, strength: 1 } };
    expect(at(motion, 0).opacity).toBe(0);
    expect(at(motion, 90).opacity).toBe(0);
    expect(at(motion, 20)).toEqual(stillFrame());
    expect(at(motion, 80)).toEqual(stillFrame());
    for (const f of [0, 5, 12, 19, 81, 85, 89]) for (const v of Object.values(at(motion, f))) expect(Number.isFinite(v)).toBe(true);
  });

  it("a slide goes on the way it came, and at full strength crosses the whole frame", () => {
    const motion = { in: { kind: "slide-up", durationInFrames: 20, strength: 1 }, out: { kind: "slide-up", durationInFrames: 20, strength: 1 } } as const;
    expect(at(motion, 0).y).toBe(1080);
    expect(at(motion, 90).y).toBe(-1080);
    expect(at({ in: { ...motion.in, strength: 0.5 } }, 0).y).toBe(270);
  });

  it("what doesn't fit in the clip is shortened, not cut", () => {
    const motion = { in: { kind: "fade", durationInFrames: 60 }, out: { kind: "fade", durationInFrames: 30 } } as const;
    const short = { durationInFrames: 30 };
    expect(at(motion, 20, short)).toEqual(stillFrame());
    expect(at(motion, 10, short).opacity).toBeGreaterThan(0);
    expect(at(motion, 25, short).opacity).toBeLessThan(1);
  });
});

describe("loops", () => {
  it.each(MOTION_LOOP_KINDS)("%s moves, and never without end", (kind) => {
    const seen = Array.from({ length: 300 }, (_, f) => at({ loop: { kind, strength: 1 } }, f, { durationInFrames: 300 }));
    expect(new Set(seen.map((m) => JSON.stringify(m))).size).toBeGreaterThan(10);
    for (const m of seen) {
      expect(Math.abs(m.x) + Math.abs(m.y)).toBeLessThan(1080 * 0.2);
      expect(m.scaleX).toBeGreaterThan(0.5);
      expect(m.scaleX).toBeLessThan(1.6);
      expect(m.opacity).toBeGreaterThanOrEqual(0);
    }
  });

  it("a cut in the middle goes on where it was", () => {
    const whole = at({ loop: { kind: "shake", seed: 7 } }, 50);
    expect(at({ loop: { kind: "shake", seed: 7, offset: 40 } }, 10, { id: "other" })).toEqual(whole);
  });

  it("two clips don't shake alike", () => {
    expect(at({ loop: { kind: "shake" } }, 10)).not.toEqual(at({ loop: { kind: "shake" } }, 10, { id: "other" }));
  });
});

describe("with the music", () => {
  const levels: SoundLevels = { song: level(Array.from({ length: 60 }, (_, i) => (i % 15 === 0 ? 255 : 51))) };

  it("is as strong as the song at each frame, whatever its volume", () => {
    const loud = musicTable(withSong(song()), levels);
    const soft = musicTable(withSong(song({ volume: 0.3 }), 0.5), levels, undefined);
    expect(loud.level[15]).toBeCloseTo(1, 5);
    expect(loud.level[16]).toBeCloseTo(0.2, 5);
    expect(soft.level[15]).toBeCloseTo(1, 5);
    // After the song, nothing.
    expect(loud.level[70]).toBe(0);
  });

  it("its fades count, and so does where it starts in the file", () => {
    const faded = musicTable(withSong(song({ fadeOut: 30 })), levels);
    expect(faded.level[45]).toBeCloseTo(0.5, 5);
    const later = musicTable(withSong(song({ from: 10, trimStart: 5 })), levels);
    expect(later.level[20]).toBeCloseTo(1, 5);
  });

  it("is worked out again only when the song changes", () => {
    const comp = withSong(song());
    const first = musicTable(comp, levels);
    expect(musicTable({ ...comp, tracks: comp.tracks.map((t) => ({ ...t })) }, levels)).toBe(first);
    expect(musicTable(withSong(song({ from: 3 })), levels)).not.toBe(first);
  });

  it("the clip stands still until its level is there", () => {
    const p = prepareMotion(shape({ loop: { kind: "pulse", sync: "music", strength: 1 } }), COMP)!;
    expect(motionAt(p, 15, null, stillFrame())).toEqual(stillFrame());
    expect(motionAt(p, 15, musicTable(withSong(song()), levels), stillFrame()).scaleX).toBeCloseTo(1.5, 5);
  });

  it("goes with the same sounds as the backend prepares", () => {
    // The same file as level.rs.
    const cases = JSON.parse(readFileSync("src-tauri/tests/fixtures/followed_sounds.json", "utf8")) as { name: string; assets: string[]; composition: Composition }[];
    for (const { name, assets, composition } of cases) {
      const loops = composition.tracks.flatMap((t) => t.clips).filter((c) => c.motion?.loop?.sync === "music");
      const heard = new Set(loops.flatMap((c) => followedSounds(composition, c.motion?.loop?.sound).map((h) => h.clip.assetId)));
      expect([...heard].sort(), name).toEqual([...assets].sort());
    }
  });
});

describe("motion blur", () => {
  const box = { width: 400, height: 200 };
  const smear = (transform: Parameters<typeof poseAt>[0], frame: number, shutter = 0.5) => {
    const pose = (f: number) => poseAt(transform, COMP, null, null, f, stillPose());
    const out = { dx: 0, dy: 0, sigma: 0 };
    return smearOf(pose(frame - 0.5), pose(frame), pose(frame + 0.5), shutter, box, 1080, out) ? out : null;
  };
  const slide = (easing?: "hold") => ({ x: { keyframes: [{ frame: 0, value: 0, easing }, { frame: 10, value: 1000 }] }, y: 500, scale: 1, rotation: 0 });

  it("is as long as what it moves while the shutter is open", () => {
    expect(smear(slide(), 5)).toMatchObject({ dx: 50, dy: 0, sigma: 0 });
    expect(smear(slide(), 5, 1)).toMatchObject({ dx: 100 });
    // In the clip's own pixels: turned a quarter and twice as big.
    const turned = smear({ ...slide(), scale: 2, rotation: 90 }, 5)!;
    expect(turned.dx).toBeCloseTo(0, 5);
    expect(turned.dy).toBeCloseTo(-25, 5);
  });

  it("a still clip, a jump and a shutter at 0 leave no trail", () => {
    expect(smear({ x: 1, y: 1, scale: 1, rotation: 0 }, 5)).toBeNull();
    expect(smear(slide("hold"), 10)).toBeNull();
    expect(smear(slide(), 5, 0)).toBeNull();
    expect(smear(slide(), 20)).toBeNull();
  });

  it("growing and turning blur it too", () => {
    expect(smear({ x: 0, y: 0, scale: { keyframes: [{ frame: 0, value: 1 }, { frame: 5, value: 3 }] }, rotation: 0 }, 2)!.sigma).toBeGreaterThan(1);
    expect(smear({ x: 0, y: 0, scale: 1, rotation: { keyframes: [{ frame: 0, value: 0 }, { frame: 5, value: 180 }] } }, 2)!.sigma).toBeGreaterThan(1);
  });

  it("a longer trail is folded more, within a limit", () => {
    expect([2, 12, 90, 5000].map(smearFolds)).toEqual([1, 2, 5, 5]);
  });

  it("gives way while the player can't keep up, and comes back with a pause", () => {
    const budget = new SmearBudget();
    let now = 0;
    let frame = 0;
    const play = (n: number, frames: number, ms: number) => Array.from({ length: n }, () => budget.folds((frame += frames), (now += ms))).at(-1);
    expect(play(60, 1, 33)).toBe(5);
    expect(play(6, 2, 66)).toBe(2);
    expect(play(6, 2, 66)).toBe(0);
    expect(play(1, 0, 900)).toBe(0);
    expect(budget.folds(frame + 1, now + 900)).toBe(5);
  });
});
