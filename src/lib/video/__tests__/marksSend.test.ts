import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shots: Record<string, unknown>[] = [];
let shoot: () => Promise<unknown>;
vi.mock("@/lib/ipc", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd !== "video_marks_picture") return undefined;
    shots.push(args);
    return shoot();
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
const shown: number[] = [];
vi.mock("../tools/capture", () => ({
  showFrame: vi.fn(async (t: { setPlayhead(f: number): void }, _player: unknown, _comp: unknown, frame: number) => {
    shown.push(frame);
    t.setPlayhead(frame);
  }),
}));

import type { MarkTool } from "../marks";
import { drawMark, withDrawing } from "../marksSend";
import { getBackdrops, getMarks, giveBackMarks, marksPlace, removeMarks, resetMarksForTests } from "../marksStore";
import type { UnderAnswer } from "../playerProtocol";
import { setStage } from "../stage";
import { emptyTimeline } from "../timelineSchema";
import { getPlayhead, openTimeline, resetTimelineStoreForTests, setPlayhead, setTimelineIo, viewVersion } from "../timelineStore";
import { registerLivePlayer, resetVideoControlForTests, type LivePlayer } from "../videoControl";

let answer: () => Promise<UnderAnswer | null>;
const player = {
  workspace: "/w",
  slug: "trip",
  iframe: () => ({ getBoundingClientRect: () => ({ left: 200, top: 50, width: 800, height: 450 }) }) as unknown as HTMLIFrameElement,
  state: () => ({ ready: true, playing: false }),
  actions: () => ({ pause: vi.fn() }),
  cleanOverlay: (run: () => Promise<unknown>) => run(),
  lookUnder: () => answer(),
} as unknown as LivePlayer;

function doc() {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  tl.compositions[0].tracks = [{ id: "t", name: "t", kind: "overlay", clips: [{ id: "box", type: "shape", shape: "rect", fill: "#fff", width: 400, height: 200, from: 0, durationInFrames: 300 }] }];
  return tl;
}
const draw = (id: string, tool: MarkTool, points: [number, number][], frame = 0) => drawMark({ id, tool, color: "#e5342b", frame, points: points.map(([x, y]) => ({ x, y })) });

beforeEach(async () => {
  setTimelineIo({ read: async () => JSON.stringify(doc()), write: async () => undefined, watch: () => () => undefined });
  await openTimeline("/w", "trip");
  registerLivePlayer(player);
  setStage({ left: 0, top: 0, width: 800, height: 450 });
  answer = async () => ({ frame: 0, clips: [{ id: "box", width: 400, height: 200, quad: [{ x: 760, y: 440 }, { x: 1160, y: 440 }, { x: 760, y: 640 }] }] });
  shoot = async () => ({ data: "AA", width: 800, height: 450, captureMs: 5, drawMs: 2 });
  shots.length = shown.length = 0;
});

afterEach(() => {
  resetMarksForTests();
  resetTimelineStoreForTests();
  resetVideoControlForTests();
  setTimelineIo();
  setStage(null);
});

describe("the marks on their way to the agent", () => {
  it("go with what is under each and the frame, and nothing drawn changes nothing", async () => {
    expect(await withDrawing(undefined)).toBeUndefined();
    expect(draw("a", "rect", [[700, 400], [1200, 700]])).toBe(true);
    const video = (await withDrawing(undefined))!;
    expect(video).toMatchObject({ slug: "trip", compositionId: "Main", playhead: 0 });
    const [mark] = video.drawing!.marks;
    expect(mark).toMatchObject({ n: 1, frame: 0, shape: { kind: "zone" }, clips: [{ id: "box" }] });
    expect(mark.clips![0].covers).toBeGreaterThan(0.9);
    expect(video.drawing!.pictures).toEqual([{ frame: 0, width: 800, height: 450, dataUrl: "data:image/jpeg;base64,AA", view: { x: 0, y: 0, width: 1920, height: 1080 }, marks: [1] }]);
    expect(shots[0]).toMatchObject({ area: { x: 200, y: 50, width: 800, height: 450 }, view: { x: 0, y: 0, width: 1920, height: 1080 }, marks: [{ tool: "rect", color: "#e5342b" }] });
    // One alone has no number on it.
    expect((shots[0].marks as { label?: number }[])[0].label).toBeUndefined();
    // They are the chat's to take off, once the message has gone.
    expect(getMarks()).toHaveLength(1);
  });

  it("zoomed in, the picture is the part of the video on screen", async () => {
    setStage({ left: -400, top: -225, width: 1600, height: 900 });
    draw("a", "number", [[960, 540]]);
    await withDrawing(undefined);
    expect(shots[0]).toMatchObject({ area: { x: 200, y: 50, width: 800, height: 450 }, view: { x: 480, y: 270, width: 960, height: 540 }, marks: [{ label: 1 }] });
  });

  it("on several frames there is a picture of each, and the video ends where it was", async () => {
    setPlayhead(90);
    draw("a", "arrow", [[10, 10], [300, 300]], 30);
    draw("b", "pen", [[10, 10], [300, 10]], 90);
    draw("c", "number", [[50, 50]], 30);
    const { drawing } = (await withDrawing(undefined))!;
    expect(shown).toEqual([30]);
    expect(drawing!.pictures.map((p) => [p.frame, p.marks])).toEqual([[30, [1, 3]], [90, [2]]]);
    expect((shots[1].marks as { label?: number }[]).map((m) => m.label)).toEqual([1, 3]);
    expect(getPlayhead()).toBe(90);
  });

  it("a player that doesn't answer or a picture that fails don't hold the message", async () => {
    answer = async () => null;
    shoot = () => Promise.reject(new Error("no picture"));
    draw("a", "number", [[50, 50]]);
    expect((await withDrawing(undefined))!.drawing).toMatchObject({ marks: [{ clips: null }], pictures: [] });
  });

  it("one taken off while its clips are asked for doesn't come back", async () => {
    let tell: (a: UnderAnswer | null) => void = () => undefined;
    answer = () => new Promise((r) => (tell = r));
    draw("a", "number", [[50, 50]]);
    removeMarks(["a"]);
    tell({ frame: 0, clips: [] });
    await Promise.resolve();
    expect(getMarks()).toEqual([]);
    expect(await withDrawing(undefined)).toBeUndefined();
  });

  it("the first mark of a frame takes its small picture, without marks, and only that one", async () => {
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0));
    draw("a", "number", [[50, 50]]);
    await vi.waitFor(() => expect(getBackdrops().get(0)).toMatchObject({ src: "data:image/jpeg;base64,AA", view: { width: 1920 } }));
    expect(shots).toHaveLength(1);
    expect(shots[0]).toMatchObject({ marks: [], max: 192 });
    draw("b", "number", [[90, 50]]);
    await new Promise((r) => setTimeout(r, 5));
    expect(shots).toHaveLength(1);
    // Without marks there is nothing to show it for.
    removeMarks(["a", "b"]);
    expect(getBackdrops().size).toBe(0);
    vi.unstubAllGlobals();
  });

  it("marks of a message that didn't go come back before the ones made meanwhile", () => {
    draw("a", "number", [[50, 50]]);
    const [place, held] = [marksPlace()!, getMarks()];
    removeMarks(["a"]);
    draw("b", "number", [[90, 50]]);
    giveBackMarks(place, held, new Map());
    expect(getMarks().map((m) => m.id)).toEqual(["a", "b"]);
    // Another video is open by then: they aren't of it.
    giveBackMarks("other", held, new Map());
    expect(getMarks().map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("nothing is drawn on an old version", () => {
    viewVersion({ id: "v1", timeline: doc() });
    expect(draw("a", "number", [[50, 50]])).toBe(false);
  });
});
