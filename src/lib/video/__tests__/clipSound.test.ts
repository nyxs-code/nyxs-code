import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  measureSound: vi.fn(),
  prepareSounds: vi.fn(),
  cancelTool: vi.fn(async () => {}),
  onToolProgress: vi.fn(async () => () => {}),
  readTimeline: vi.fn(),
}));
vi.mock("@/lib/video/videoApi", () => api);
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => `asset://${p}` }));

import { applySounds, canImprove, improveSounds, relevelSound, SoundCancelled, SoundNeedsDownload, trackOf, type SoundClip } from "@/lib/video/clipSound";
import { acceptSoundDownload, rememberSounds, resetSoundsForTests, soundsForRender, soundUrls, soundWants } from "@/lib/video/soundSources";
import { detachAudio, splitAt } from "@/lib/video/timelineOps";
import { emptyTimeline, soundKey, soundSpan, validateTimeline, type AudioClip, type Clip, type Timeline, type VideoClip } from "@/lib/video/timelineSchema";
import cases from "../../../../src-tauri/tests/fixtures/clip_sound.json";

const audio = (id: string, extra: Partial<AudioClip> = {}): AudioClip => ({ id, type: "audio", assetId: "voice", from: 0, durationInFrames: 300, trimStart: 0, ...extra });

function project(clips: Clip[], extra: object = {}): Timeline {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 900 });
  tl.assets.push({ id: "voice", kind: "audio", src: "media/v.wav", name: "v", durationInFrames: 9000, fps: 30 });
  tl.assets.push({ id: "film", kind: "video", src: "media/f.mp4", name: "f", durationInFrames: 9000, fps: 30 });
  tl.compositions[0].tracks = [{ id: "a", name: "Voice", kind: "audio", clips, ...extra }];
  return tl;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetSoundsForTests();
  api.prepareSounds.mockResolvedValue({});
  api.measureSound.mockResolvedValue({ lufs: -22, peakDb: -9, gainDb: 6 });
});

describe("what names a clip's sound", () => {
  // The backend names the files with the same cases (src-tauri/src/video/sound.rs).
  it.each(cases)("$name", ({ clip, fps, key, span }) => {
    expect(soundKey(clip as unknown as SoundClip)).toBe(key);
    const [from, to] = soundSpan(clip as unknown as SoundClip, fps);
    expect(from).toBeCloseTo(span[0]);
    expect(to).toBeCloseTo(span[1]);
  });
});

describe("the document", () => {
  it("takes a sound and refuses one out of range", () => {
    expect(validateTimeline(project([audio("c", { sound: { clean: 0.85, gainDb: -4 } })])).ok).toBe(true);
    const bad = validateTimeline(project([audio("c", { sound: { clean: 2, gainDb: 90 } })]));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.map((e) => e.split(":")[0].split(".").slice(-2).join("."))).toEqual(["sound.clean", "sound.gainDb"]);
  });

  it("keeps it in both parts of a cut, and moves it with the sound taken out of a video", () => {
    const sound = { clean: 0.5, gainDb: 3 };
    const cut = splitAt(project([audio("c", { sound })]), "Main", 100).timeline.compositions[0].tracks[0].clips as AudioClip[];
    expect(cut.map((c) => c.sound)).toEqual([sound, sound]);
    const film: VideoClip = { id: "v", type: "video", assetId: "film", from: 0, durationInFrames: 90, trimStart: 0, pan: -0.5, sound };
    const tl = project([], {});
    tl.compositions[0].tracks.push({ id: "v", name: "Video", kind: "video", clips: [film] });
    const { timeline, audioClipId } = detachAudio(tl, "Main", "v");
    const clips = timeline.compositions[0].tracks.flatMap((t) => t.clips);
    expect(clips.find((c) => c.id === audioClipId)).toMatchObject({ sound, pan: -0.5 });
    const left = clips.find((c) => c.id === "v")!;
    expect(left).toMatchObject({ volume: 0 });
    expect(left).not.toHaveProperty("sound");
  });
});

describe("improving", () => {
  it("measures the clean voice, has its sound ready and says what to leave in the clip", async () => {
    const clip = audio("c", { trimStart: 60 });
    const [change] = await improveSounds("ws", "p", [clip], 30, { clean: 0.85, level: true });
    expect(api.measureSound).toHaveBeenCalledWith("ws", "p", "voice", [2, 12], true, expect.any(String), false);
    expect(change).toMatchObject({ clipId: "c", sound: { clean: 0.85, gainDb: 6 }, quiet: false });
    const asked = api.prepareSounds.mock.calls[0][2] as Timeline;
    expect(asked.compositions[0].tracks[0].clips[0]).toMatchObject({ assetId: "voice", sound: { clean: 0.85, gainDb: 6 } });
  });

  it("leaves alone what wasn't said, and measures again when the noise goes or comes back", async () => {
    const clip = audio("c", { sound: { clean: 0.4, gainDb: 1 } });
    const [off] = await improveSounds("ws", "p", [clip], 30, { clean: 0 });
    expect(api.measureSound.mock.calls[0][4]).toBe(false);
    expect(off.sound).toEqual({ gainDb: 6 });
    const [same] = await improveSounds("ws", "p", [clip], 30, { level: false });
    expect(same.sound).toEqual({ clean: 0.4 });
    const [none] = await improveSounds("ws", "p", [audio("d", { sound: { gainDb: 2 } })], 30, { level: false });
    expect(none.sound).toBeUndefined();
  });

  it("measures a very short clip with what is around it, and doesn't raise silence", async () => {
    api.measureSound.mockResolvedValue({ lufs: -70, peakDb: -80, gainDb: null });
    const [change] = await improveSounds("ws", "p", [audio("c", { trimStart: 300, durationInFrames: 30 })], 30, { level: true });
    expect(api.measureSound.mock.calls[0][3]).toEqual([9, 12]);
    expect(change).toMatchObject({ sound: undefined, quiet: true });
  });

  it("stops where it is when cancelled, without a change", async () => {
    const abort = new AbortController();
    api.measureSound.mockImplementation(async () => {
      abort.abort();
      throw new Error("Cancelled.");
    });
    await expect(improveSounds("ws", "p", [audio("c")], 30, { level: true }, { signal: abort.signal })).rejects.toBeInstanceOf(SoundCancelled);
    expect(api.cancelTool).toHaveBeenCalledTimes(1);
    expect(api.prepareSounds).not.toHaveBeenCalled();
  });

  it("says what the first cleaning downloads instead of downloading it", async () => {
    api.prepareSounds.mockRejectedValue("The voice cleaner isn't on this computer (24 MB to download).");
    const error = await improveSounds("ws", "p", [audio("c")], 30, { clean: 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SoundNeedsDownload);
    expect((error as SoundNeedsDownload).mb).toBe(24);
    expect(api.prepareSounds.mock.calls[0][5]).toBe(false);
    api.prepareSounds.mockResolvedValue({});
    await improveSounds("ws", "p", [audio("c")], 30, { clean: 1 }, { download: true });
    expect(api.prepareSounds.mock.calls[1][5]).toBe(true);
  });

  it("only touches the clips that still play the same file", () => {
    const tl = project([audio("a"), audio("b", { from: 400, assetId: "voice" })]);
    const change = { sound: { clean: 1 }, quiet: false, files: {} };
    const next = applySounds(tl, "Main", [
      { ...change, clipId: "a", assetId: "voice" },
      { ...change, clipId: "b", assetId: "another" },
      { ...change, clipId: "gone", assetId: "voice" },
    ]);
    expect((next.compositions[0].tracks[0].clips as AudioClip[]).map((c) => c.sound)).toEqual([{ clean: 1 }, undefined]);
  });

  it("measures a replaced file again only if the clip was leveled", async () => {
    expect(await relevelSound("ws", "p", audio("c", { sound: { clean: 0.5 } }), 30)).toEqual({ clean: 0.5 });
    expect(api.measureSound).not.toHaveBeenCalled();
    expect(await relevelSound("ws", "p", audio("c", { sound: { clean: 0.5, gainDb: -9 } }), 30)).toEqual({ clean: 0.5, gainDb: 6 });
  });

  it("leaves music out", () => {
    const tl = project([audio("a"), audio("music-1", { from: 400 })]);
    expect(canImprove(audio("music-1"))).toBe(false);
    expect(trackOf(tl.compositions[0], "a")?.clips.map((c) => c.id)).toEqual(["a"]);
  });
});

describe("having the sounds ready", () => {
  it("asks once for clips that share a sound, and not for what isn't heard", () => {
    const sound = { clean: 0.85 };
    const tl = project([audio("a", { sound }), audio("b", { from: 300, sound }), audio("c", { from: 600, sound, volume: 0 })]);
    expect(soundWants(tl)).toHaveLength(1);
    expect(soundWants(project([audio("a", { sound })], { muted: true }))).toEqual([]);
    expect(soundWants(project([audio("a")]))).toEqual([]);
  });

  it("gives the player addresses it can load", () => {
    rememberSounds("ws", "p", { voice: { "85_0_0": { path: "C:/x.m4a", spans: [[0, 30]] } } });
    rememberSounds("ws", "p", { voice: { "50_0_0": { path: "C:/y.m4a", spans: [[0, 30]] } } });
    expect(soundUrls("ws", "p").voice).toEqual({ "85_0_0": { url: "asset://C:/x.m4a", spans: [[0, 30]] }, "50_0_0": { url: "asset://C:/y.m4a", spans: [[0, 30]] } });
    expect(soundUrls("ws", "other")).toEqual({});
  });

  it("makes a render wait for them, pans included, and fails with it", async () => {
    const go = () => soundsForRender("ws", "p", "Main", new AbortController().signal, () => {});
    api.readTimeline.mockResolvedValue(JSON.stringify(project([audio("a")])));
    await go();
    expect(api.prepareSounds).not.toHaveBeenCalled();
    api.readTimeline.mockResolvedValue(JSON.stringify(project([audio("a", { pan: -1 })])));
    await go();
    expect(api.prepareSounds).toHaveBeenCalledTimes(1);
    expect(api.prepareSounds.mock.calls[0][5]).toBe(false);
    acceptSoundDownload();
    await go();
    expect(api.prepareSounds.mock.calls[1][5]).toBe(true);
    api.prepareSounds.mockRejectedValue(new Error("no disk"));
    await expect(go()).rejects.toThrow("no disk");
  });
});
