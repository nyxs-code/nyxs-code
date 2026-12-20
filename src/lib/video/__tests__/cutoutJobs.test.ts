import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CutoutSource } from "../videoApi";
import { cutoutNeeds, type Clip, type Composition, type Timeline } from "../timelineSchema";

const api = vi.hoisted(() => ({
  prepare: vi.fn(),
  ready: vi.fn(),
  attempt: vi.fn(),
  doc: { current: "" },
  tell: { current: null as ((e: { jobId: string; stage: string; progress?: number }) => void) | null },
  cancelled: [] as string[],
}));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => `asset://${p}`, invoke: vi.fn() }));
vi.mock("../videoApi", () => ({
  cutoutPrepare: api.prepare,
  cutouts: api.ready,
  cutoutTry: api.attempt,
  readTimeline: async () => api.doc.current,
  onToolProgress: async (cb: never) => {
    api.tell.current = cb;
    return () => {};
  },
  cancelTool: async (id: string) => void api.cancelled.push(id),
}));

import { aboutSecs, between, blocksOf, closeCutoutTrial, CutoutNeedsDownload, cutoutsForRender, cutoutWants, lackingCutouts, learnPace, msPerFrame, resetCutoutsForTests, stateOf, TimeLeft, tryCutout } from "../cutoutJobs";
import type { PersonClip } from "../cutoutEdits";

const source = (spans: [number, number][]): CutoutSource => ({ path: "p", url: "/cutout/f/people.mp4", spans, width: 1280, height: 720 });
const clip = (id: string, over: object = {}) => ({ id, type: "video", assetId: "film", from: 0, durationInFrames: 150, trimStart: 0, cutout: { behind: "none" }, ...over }) as PersonClip;
const doc = (...clips: Clip[]): Timeline => ({
  version: 1,
  assets: [{ id: "film", kind: "video", src: "media/f.mp4", name: "f", durationInFrames: 3000, fps: 25 }, { id: "photo", kind: "image", src: "media/p.png", name: "p" }],
  compositions: [{ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 900, background: "#000000", tracks: clips.map((c, i) => ({ id: `t${i}`, name: "", kind: "video", clips: [c] })), markers: [] }],
});
const comp = (tl: Timeline) => tl.compositions[0] as Composition;

beforeEach(() => {
  api.ready.mockResolvedValue({ sources: {}, downloadMb: 0 });
  api.prepare.mockResolvedValue(source([[0, 8]]));
});
afterEach(() => {
  resetCutoutsForTests();
  vi.resetAllMocks();
  api.cancelled.length = 0;
});

describe("what is asked for", () => {
  it("counts stretches of four seconds as Rust does", () => {
    expect(blocksOf([0, 4])).toEqual([0]);
    expect(blocksOf([3.9, 4.1])).toEqual([0, 1]);
    expect(blocksOf([8, 8])).toEqual([2]);
  });

  it("asks once for what several clips of a file need, without what is there", () => {
    const tl = doc(clip("a"), clip("b", { trimStart: 90 }), clip("c", { type: "image", assetId: "photo" }));
    expect(cutoutWants(tl, {})).toEqual([{ assetId: "film", blocks: [0, 1], frames: 200 }, { assetId: "photo", blocks: [0], frames: 1 }]);
    expect(cutoutWants(tl, { film: source([[0, 4]]) })[0]).toEqual({ assetId: "film", blocks: [1], frames: 100 });
    expect(cutoutWants(tl, { film: source([[0, 8]]), photo: source([[0, 4]]) })).toEqual([]);
    expect(cutoutWants(tl, {}, "Other")).toEqual([]);
  });

  it("says how each clip is", () => {
    const tl = doc(clip("a"), clip("plain", { cutout: undefined }));
    const all = comp(tl).tracks.flatMap((t) => t.clips);
    const project = { sources: {}, asked: true, downloadMb: 0, making: {}, failed: {} };
    expect(cutoutNeeds(comp(tl))).toHaveLength(1);
    expect(stateOf(project, tl, comp(tl), [all[1]])).toBeNull();
    expect(stateOf(project, tl, comp(tl), all)).toMatchObject({ state: "making", progress: null });
    expect(stateOf({ ...project, sources: { film: source([[0, 8]]) } }, tl, comp(tl), all)).toEqual({ state: "ready" });
    expect(stateOf({ ...project, failed: { "film\n0,1": { state: "failed", error: "no" } } }, tl, comp(tl), all)).toEqual({ state: "failed", error: "no" });
  });
});

describe("how long is left", () => {
  it("says nothing too soon, leaves out the waits, and ends before it said", () => {
    const left = new TimeLeft();
    expect(left.tell(0, true, 0)).toBeNull();
    expect(left.tell(0.01, true, 1000)).toBeNull();
    const at = left.tell(0.1, true, 10_000)!;
    expect(at).toBeGreaterThan(90);
    expect(at).toBeLessThan(110);
    // The player plays for a minute: none of it counts.
    left.tell(0.1, false, 10_000);
    left.tell(0.1, true, 70_000);
    expect(left.tell(0.2, true, 80_000)).toBe(92);
    expect(left.tell(1, true, 160_000)).toBe(0);
  });

  it("counts from where a resumed job starts", () => {
    const left = new TimeLeft();
    left.tell(0.5, true, 0);
    expect(left.tell(0.75, true, 10_000)).toBe(12);
  });

  it("promises what the trial says, and learns from how long the jobs take", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    const each = msPerFrame({ msPerLook: 100, msPerFrame: 20, looks: 0.6 });
    expect(each).toBe(94);
    expect(aboutSecs(9000, each)).toBe(934);
    // The last one took half as long again as its trial said: the next goes some of the way there.
    learnPace(141, 94, 3000);
    expect(aboutSecs(9000, each)).toBe(1050);
    // One of a moment, or one while the computer slept, doesn't count as it is.
    learnPace(900, 94, 60);
    expect(aboutSecs(9000, each)).toBe(1050);
    learnPace(9000, 94, 3000);
    expect(aboutSecs(9000, each)).toBeLessThan(1600);
    vi.unstubAllGlobals();
  });

  it("says two times when other programs are using the computer", () => {
    expect(between(600, 0.1)).toEqual([600, 600]);
    expect(between(1800, 0.7)).toEqual([797, 1800]);
  });

  it("knows how long all of a job took once half of it was seen, without the waits", () => {
    const left = new TimeLeft();
    left.tell(0.2, true, 0);
    left.tell(0.4, true, 10_000);
    expect(left.whole()).toBeNull();
    left.tell(0.4, false, 10_000);
    left.tell(0.4, true, 70_000);
    left.tell(1, true, 100_000);
    expect(left.whole()).toBeCloseTo(50_000);
  });
});

describe("the trial", () => {
  const attempt = (people: number) => api.attempt.mockResolvedValue({ output: "C:/t.png", people, msPerLook: 100, msPerFrame: 10, looks: 0.7, others: 0 });

  it("tells nobody from hardly anybody, and the time of the whole clip", async () => {
    const tl = doc(clip("a", { cutout: undefined }));
    const run = () => tryCutout("/w", "s", tl, comp(tl), comp(tl).tracks[0].clips[0] as PersonClip, 60);
    attempt(0.001);
    expect(await run()).toMatchObject({ seen: "nobody", url: null });
    attempt(0.01);
    expect(await run()).toMatchObject({ seen: "hardly", url: "asset://C:/t.png" });
    attempt(0.3);
    // Two stretches of four seconds at 25 frames a second.
    expect(await run()).toMatchObject({ seen: "well", secs: aboutSecs(200, 87) });
    expect(api.attempt.mock.lastCall!.slice(0, 4)).toEqual(["/w", "s", "film", 2]);
    closeCutoutTrial();
  });

  it("asks before it downloads", async () => {
    api.attempt.mockRejectedValue("What finds the people isn't on this computer (36 MB to download).");
    const tl = doc(clip("a"));
    await expect(tryCutout("/w", "s", tl, comp(tl), comp(tl).tracks[0].clips[0] as PersonClip, 0)).rejects.toMatchObject({ name: "CutoutNeedsDownload", mb: 36 });
  });
});

describe("an export", () => {
  it("waits for what is lacking, telling how far all of it is", async () => {
    api.doc.current = JSON.stringify(doc(clip("a"), clip("c", { type: "image", assetId: "photo" })));
    const said: number[] = [];
    api.prepare.mockImplementation(async (_w, _s, asset: string, _b, jobId: string) => {
      if (asset === "film") api.tell.current!({ jobId, stage: "cutout", progress: 0.5 });
      return source([[0, 8]]);
    });
    await cutoutsForRender("/w", "s", "Main", undefined, (p) => said.push(Math.round(p * 100)));
    expect(api.prepare.mock.calls.map((c) => [c[2], c[3]])).toEqual([["film", [[0, 4], [4, 8]]], ["photo", [[0, 4]]]]);
    expect(said).toContain(50);
    expect(Math.max(...said)).toBeGreaterThanOrEqual(99);
  });

  it("doesn't go on without one: it stops with the reason", async () => {
    api.doc.current = JSON.stringify(doc(clip("a")));
    api.prepare.mockRejectedValue(new Error("What finds the people isn't on this computer (36 MB to download)."));
    await expect(cutoutsForRender("/w", "s", "Main", undefined, () => {})).rejects.toBeInstanceOf(CutoutNeedsDownload);
  });

  it("stops the work with it", async () => {
    api.doc.current = JSON.stringify(doc(clip("a")));
    const stop = new AbortController();
    api.prepare.mockImplementation(async () => {
      stop.abort();
      throw new Error("Cancelled.");
    });
    await expect(cutoutsForRender("/w", "s", "Main", stop.signal, () => {})).rejects.toMatchObject({ name: "JobCancelled" });
    expect(api.cancelled).toHaveLength(1);
  });

  it("asks nothing when no clip needs it, and names the ones that lack it to who only looks", async () => {
    api.doc.current = JSON.stringify(doc(clip("a", { cutout: undefined })));
    await cutoutsForRender("/w", "s", "Main", undefined, () => {});
    expect(api.ready).not.toHaveBeenCalled();
    expect(await lackingCutouts("/w", "s", doc(clip("a"), clip("b", { durationInFrames: 60 })), "Main")).toEqual(["a", "b"]);
    api.ready.mockResolvedValue({ sources: { film: source([[0, 4]]) }, downloadMb: 0 });
    expect(await lackingCutouts("/w", "s", doc(clip("a"), clip("b", { durationInFrames: 60 })), "Main")).toEqual(["a"]);
  });
});
