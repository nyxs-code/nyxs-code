import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ findBeats: vi.fn(), cancelTool: vi.fn(async () => {}), onToolProgress: vi.fn(async () => () => {}) }));
vi.mock("@/lib/video/videoApi", async (real) => ({ ...(await real<object>()), ...api }));

import { clipsToCut, cutToBeats, nearestStep, type BeatCut } from "@/lib/video/beatCut";
import { beatsOfClip, beatsThatFit, songOf, tempoOf, type Beat, type SongBeats } from "@/lib/video/beats";
import { beatSnapFrames, BeatsNeedDownload, cancelSearch, keptSong, resetBeatsForTests, searchSong } from "@/lib/video/beatStore";
import { JobCancelled } from "@/lib/video/toolJob";
import { closeTimeline, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import { emptyTimeline, validateTimeline, type AudioClip, type Clip, type Timeline, type VideoClip } from "@/lib/video/timelineSchema";

/** A beat every half second, from 0.2 s. */
const song = (over: Partial<SongBeats> = {}): SongBeats => {
  const beats = Array.from({ length: 80 }, (_, i) => 0.2 + i * 0.5);
  return { bpm: 120, meter: 4, beats, places: beats.map((_, i) => i % 4), clear: true, by: "network", ...over };
};
const music = (extra: Partial<AudioClip> = {}): AudioClip => ({ id: "music-1", type: "audio", assetId: "song", from: 0, durationInFrames: 900, trimStart: 0, ...extra });
const film = (id: string, from: number, frames: number, extra: Partial<VideoClip> = {}): VideoClip => ({ id, type: "video", assetId: "film", from, durationInFrames: frames, trimStart: 30, ...extra });
const frames = (beats: Beat[], n = 5) => beats.slice(0, n).map((b) => Math.round(b.frame));

function project(tracks: { id: string; kind?: string; locked?: boolean; clips: Clip[] }[]): Timeline {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 900 });
  tl.assets.push({ id: "song", kind: "audio", src: "media/s.mp3", name: "Song", durationInFrames: 3000, fps: 30 });
  tl.assets.push({ id: "film", kind: "video", src: "media/f.mp4", name: "Film", durationInFrames: 3000, fps: 30 });
  tl.assets.push({ id: "bit", kind: "video", src: "media/b.mp4", name: "Bit", durationInFrames: 70, fps: 30 });
  tl.assets.push({ id: "pop", kind: "audio", src: "media/p.wav", name: "Pop", durationInFrames: 12, fps: 30 });
  tl.compositions[0].tracks = tracks.map((t) => ({ name: t.id, kind: "video", ...t })) as Timeline["compositions"][number]["tracks"];
  return tl;
}

const clipsOf = (tl: Timeline) => tl.compositions[0].tracks.flatMap((t) => t.clips);
const spans = (tl: Timeline, ...ids: string[]) => ids.map((id) => clipsOf(tl).find((c) => c.id === id)!).map((c) => [c.from, c.from + c.durationInFrames]);
const cut = (tl: Timeline, ids: string[], every = 4) => {
  const r = cutToBeats(tl, "Main", { clipIds: ids, songId: "music-1", beats: beatsOfClip(clipsOf(tl).find((c) => c.id === "music-1") as AudioClip, song(), 30), every });
  expect(typeof r).toBe("object");
  const done = r as BeatCut;
  const valid = validateTimeline(done.timeline);
  expect(valid.ok ? [] : valid.errors).toEqual([]);
  return done;
};

describe("where the beats fall", () => {
  it("follows the clip when it moves, is trimmed or plays faster", () => {
    expect(frames(beatsOfClip(music(), song(), 30))).toEqual([6, 21, 36, 51, 66]);
    expect(frames(beatsOfClip(music({ from: 100 }), song(), 30), 2)).toEqual([106, 121]);
    // Trimmed by a second, the third beat is the first one heard, and still the third of its bar.
    const trimmed = beatsOfClip(music({ trimStart: 30 }), song(), 30);
    expect(frames(trimmed, 3)).toEqual([6, 21, 36]);
    expect(trimmed.slice(0, 3).map((b) => b.strong)).toEqual([false, false, true]);
    const fast = film("v", 0, 300, { assetId: "film", trimStart: 0, playbackRate: 2, beats: {} });
    expect(frames(beatsOfClip(fast, song(), 30), 3)).toEqual([3, 11, 18]);
    const curve = film("v", 0, 90, { trimStart: 0, speedCurve: { points: [{ frame: 0, speed: 1 }, { frame: 30, speed: 1 }, { frame: 31, speed: 2 }] } });
    const [a, b, c, d] = beatsOfClip(curve, song(), 30).map((x) => x.frame);
    expect(b - a).toBeCloseTo(15, 0);
    expect(d - c).toBeCloseTo(7.5, 0);
  });

  it("counts at half or twice the tempo, from the beat the user calls strong", () => {
    const strong = (extra: AudioClip["beats"]) => beatsOfClip(music({ beats: extra }), song(), 30).filter((b) => b.strong);
    expect(frames(strong({}), 2)).toEqual([6, 66]);
    expect(frames(strong({ strong: 2 }), 2)).toEqual([36, 96]);
    expect(frames(strong({ tempo: 0.5 }), 2)).toEqual([6, 126]);
    expect(frames(strong({ tempo: 2 }), 2)).toEqual([6, 36]);
    expect(tempoOf(song(), { tempo: 2 })).toBe(240);
  });

  it("keeps the strong beats strong after a bar cut short", () => {
    const beats = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((s) => s / 2);
    const odd = song({ beats, places: [0, 1, 2, 3, 0, 1, 0, 1, 2, 3] });
    expect(beatsOfClip(music(), odd, 30).filter((b) => b.strong).map((b) => b.frame)).toEqual([0, 60, 90]);
  });

  it("shows only what can be told apart", () => {
    const beats = beatsOfClip(music(), song(), 30);
    expect(beatsThatFit(beats, 1)).toHaveLength(beats.length);
    expect(beatsThatFit(beats, 0.2).every((b) => b.strong)).toBe(true);
    expect(beatsThatFit(beats, 0.05)).toEqual([]);
  });

  it("guesses the song: the chosen sound, then the one with beats, then the music bed", () => {
    const voice: AudioClip = { ...music(), id: "voice", durationInFrames: 2000 };
    const tl = project([{ id: "v", clips: [film("a", 0, 60)] }, { id: "x", kind: "audio", clips: [voice] }, { id: "m", kind: "audio", clips: [music()] }]);
    const comp = tl.compositions[0];
    expect(songOf(comp, ["a"])?.id).toBe("music-1");
    expect(songOf(comp, ["voice"])?.id).toBe("voice");
    expect(songOf(project([{ id: "v", clips: [film("a", 0, 60)] }]).compositions[0], [])).toBeNull();
  });
});

describe("laying clips out on the beats", () => {
  const song1 = { id: "m", kind: "audio", clips: [music()] };

  it("cuts on every fourth beat, keeping where each clip's footage starts and its speed", () => {
    const tl = project([song1, { id: "v", clips: [film("a", 0, 100), film("b", 100, 20, { trimStart: 400, playbackRate: 1.5 }), film("c", 130, 90)] }]);
    const r = cut(tl, ["a", "b", "c"]);
    // Strong beats at 6, 66, 126, 186: the first clip stays at 0 and skips the sliver before 6.
    expect(spans(r.timeline, "a", "b", "c")).toEqual([[0, 66], [66, 126], [126, 186]]);
    expect(clipsOf(r.timeline).find((c) => c.id === "b")).toMatchObject({ trimStart: 400, playbackRate: 1.5 });
    expect(spans(cut(tl, ["a", "b", "c"], 1).timeline, "a", "b", "c")).toEqual([[0, 21], [21, 36], [36, 51]]);
  });

  it("gives a clip without footage the beats it can, and says so", () => {
    const tl = project([song1, { id: "v", clips: [film("a", 0, 60, { assetId: "bit", trimStart: 20 }), film("b", 60, 60)] }]);
    const r = cut(tl, ["a", "b"]);
    expect(r.short).toEqual(["a"]);
    expect(spans(r.timeline, "a", "b")).toEqual([[0, 36], [36, 66]]);
  });

  it("leaves the length of the clips the song doesn't reach", () => {
    const tl = project([{ ...song1, clips: [music({ durationInFrames: 100 })] }, { id: "v", clips: [film("a", 0, 90), film("b", 90, 90), film("c", 180, 45)] }]);
    const r = cut(tl, ["a", "b", "c"]);
    expect(r.past).toEqual(["b", "c"]);
    expect(spans(r.timeline, "a", "b", "c")).toEqual([[0, 66], [66, 156], [156, 201]]);
  });

  it("takes along what goes with each clip, and leaves the rest", () => {
    const text = (id: string, from: number, n: number): Clip => ({ id, type: "text", from, durationInFrames: n, text: id, style: { fontFamily: "Inter", fontSize: 60, fontWeight: 700, color: "#fff", align: "center" } });
    const tl = project([
      song1,
      { id: "d", kind: "audio", clips: [{ id: "b-sound", type: "audio", assetId: "film", from: 100, durationInFrames: 100, trimStart: 30 }, { id: "pop-c", type: "audio", assetId: "pop", from: 210, durationInFrames: 12, trimStart: 0 }] },
      { id: "v", clips: [film("a", 0, 100), film("b", 100, 100), film("c", 200, 100), film("later", 320, 50)] },
      { id: "t", kind: "text", clips: [text("over-b", 100, 100), text("in-c", 220, 30), text("with-later", 330, 10), text("far", 700, 20)] },
    ]);
    const r = cut(tl, ["a", "b", "c"]);
    expect(spans(r.timeline, "b", "b-sound", "over-b")).toEqual([[66, 126], [66, 126], [66, 126]]);
    expect(spans(r.timeline, "c", "pop-c", "in-c")).toEqual([[126, 186], [136, 148], [146, 176]]);
    // The clip after them keeps its distance, with its title.
    expect(spans(r.timeline, "later", "with-later", "far")).toEqual([[206, 256], [216, 226], [700, 720]]);
    expect(r.stays).toEqual([]);
  });

  it("says what can't follow, and leaves its track whole", () => {
    const across: Clip = { id: "voice", type: "audio", assetId: "song", from: 50, durationInFrames: 120, trimStart: 0, name: "Narration" };
    const tl = project([song1, { id: "n", kind: "audio", clips: [across] }, { id: "v", clips: [film("a", 0, 100), film("b", 100, 100)] }, { id: "l", locked: true, clips: [film("pip", 110, 20)] }]);
    const r = cut(tl, ["a", "b"]);
    expect(r.stays.map((x) => x.name)).toEqual(["Narration", "Film"]);
    expect(spans(r.timeline, "voice", "pip")).toEqual([[50, 170], [110, 130]]);
  });

  it("works out the clips: the chosen ones with those between, or the fullest video track", () => {
    const tl = project([song1, { id: "v", clips: [film("a", 0, 60), film("b", 60, 60), film("c", 120, 60)] }, { id: "w", clips: [film("x", 0, 60)] }]);
    const ids = (chosen: string[]) => clipsToCut(tl.compositions[0], chosen, "music-1")?.clips.map((c) => c.id);
    expect(ids(["a", "c"])).toEqual(["a", "b", "c"]);
    expect(ids(["x", "music-1"])).toEqual(["x"]);
    expect(ids([])).toEqual(["a", "b", "c"]);
    expect(clipsToCut(project([song1]).compositions[0], [], "music-1")).toBeNull();
  });

  it("starts from the beats closest to what the clips last, so the montage keeps its length", () => {
    const beats = beatsOfClip(music(), song(), 30);
    const step = (n: number, meter = 4) => nearestStep([film("a", 0, n), film("b", n, n)], beats, meter);
    // 15 frames a beat.
    expect([12, 50, 110, 240, 2000].map((n) => step(n))).toEqual([1, 4, 8, 16, 16]);
    expect([50, 110].map((n) => step(n, 3))).toEqual([3, 6]);
  });

  it("says when the picture ends before the video, and leaves the video's length", () => {
    const tl = project([song1, { id: "v", clips: [film("a", 0, 450), film("b", 450, 450)] }]);
    const r = cut(tl, ["a", "b"], 4);
    expect(r.ends).toEqual({ picture: 126, video: 900 });
    expect(r.timeline.compositions[0].durationInFrames).toBe(900);
    // Something else on screen until the end: nothing to say.
    const still: Clip = { id: "bg", type: "video", assetId: "film", from: 0, durationInFrames: 900, trimStart: 0 };
    expect(cut(project([song1, { id: "v", clips: [film("a", 0, 450)] }, { id: "w", clips: [still] }]), ["a"], 4).ends).toBeNull();
  });

  it("refuses a locked track", () => {
    const tl = project([song1, { id: "v", locked: true, clips: [film("a", 0, 60)] }]);
    expect(cutToBeats(tl, "Main", { clipIds: ["a"], songId: "music-1", beats: beatsOfClip(music(), song(), 30), every: 4 })).toBe("locked");
  });
});

describe("looking for the beats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetBeatsForTests();
  });

  it("listens once per song", async () => {
    api.findBeats.mockResolvedValue(song());
    const [a, b] = await Promise.all([searchSong("w", "p", "song", { by: "network" }), searchSong("w", "p", "song", { by: "network" })]);
    expect(a).toBe(b);
    expect(await keptSong("w", "p", "song")).toBe(a);
    expect(api.findBeats).toHaveBeenCalledTimes(1);
  });

  it("gives the magnet the beats on show, but not those of a song being moved", async () => {
    const tl = project([{ id: "m", kind: "audio", clips: [music({ beats: {} })] }]);
    resetTimelineStoreForTests();
    setTimelineIo({ read: async () => JSON.stringify(tl), write: async () => {}, watch: () => () => {} });
    await openTimeline("w", "p");
    timelineActions.setZoom(1);
    const comp = tl.compositions[0];
    expect(beatSnapFrames(comp, new Set())).toEqual([]);
    api.findBeats.mockResolvedValue(song());
    await searchSong("w", "p", "song", { by: "any" });
    expect(beatSnapFrames(comp, new Set()).slice(0, 3)).toEqual([6, 21, 36]);
    timelineActions.setZoom(0.2);
    expect(beatSnapFrames(comp, new Set()).slice(0, 3)).toEqual([6, 66, 126]);
    expect(beatSnapFrames(comp, new Set(["music-1"]))).toEqual([]);
    expect(beatSnapFrames(project([{ id: "m", kind: "audio", clips: [music()] }]).compositions[0], new Set())).toEqual([]);
    await closeTimeline();
  });

  it("says what there is to download, and stops when asked", async () => {
    api.findBeats.mockRejectedValue("The beat finder isn't on this computer (26 MB to download).");
    const error = await searchSong("w", "p", "song", { by: "network" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BeatsNeedDownload);
    expect((error as BeatsNeedDownload).mb).toBe(26);

    let fail: (e: Error) => void = () => {};
    api.findBeats.mockImplementation(() => new Promise((_, no) => { fail = no; }));
    const running = searchSong("w", "p", "song", { by: "ear" });
    await vi.waitFor(() => expect(api.findBeats).toHaveBeenCalledTimes(2));
    cancelSearch("w", "p", "song");
    expect(api.cancelTool).toHaveBeenCalledTimes(1);
    fail(new Error("Cancelled."));
    await expect(running).rejects.toBeInstanceOf(JobCancelled);
  });
});
