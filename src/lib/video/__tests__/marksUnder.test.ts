import { describe, expect, it } from "vitest";
import { drawingText, sentShape, withDrawingPictures, type SentMark, type VideoDrawing } from "../drawing";
import { boxOf, markSamples, markShape, type VideoMark } from "../marks";
import { clipsUnder } from "../marksUnder";
import type { ClipQuad } from "../playerProtocol";
import { emptyTimeline, type Clip, type Timeline } from "../timelineSchema";

const style = { fontFamily: "Inter", fontSize: 40, fontWeight: 600, color: "#ffffff", align: "center" as const };
const film = (over: object = {}) => ({ id: "film", type: "video", assetId: "f", from: 0, durationInFrames: 300, trimStart: 0, ...over }) as Clip;
const title: Clip = { id: "title", type: "text", from: 0, durationInFrames: 300, text: "Hola a todos", style };

function doc(bottom: Clip[], top: Clip[] = []): Timeline {
  const tl = emptyTimeline({ width: 1000, height: 1000, fps: 30, durationInFrames: 300 });
  tl.assets = [{ id: "f", kind: "video", src: "media/plano.mp4", name: "plano.mp4", width: 1600, height: 800 }];
  tl.compositions[0].tracks = [
    { id: "v", name: "v", kind: "video", clips: bottom },
    { id: "t", name: "t", kind: "text", clips: top },
  ];
  return tl;
}
/** A box as it is on screen, `k` times its own size. */
const upright = (id: string, x: number, y: number, width: number, height: number, k = 1): ClipQuad => ({ id, width: width / k, height: height / k, quad: [{ x, y }, { x: x + width, y }, { x, y: y + height }] });
const whole = (id: string) => upright(id, 0, 0, 1000, 1000);
const mark = (tool: VideoMark["tool"], points: [number, number][]) => ({ tool, points: points.map(([x, y]) => ({ x, y })) });

function under(tl: Timeline, clips: ClipQuad[], m: ReturnType<typeof mark>, frame = 10) {
  const comp = tl.compositions[0];
  const shape = markShape(m, comp);
  return clipsUnder(tl, comp, { frame, clips }, shape, markSamples(shape, comp));
}

describe("the clips under a mark", () => {
  it("go from the top one down, with how much of each is inside", () => {
    const tl = doc([film({ fit: "cover" })], [title]);
    const found = under(tl, [whole("film"), upright("title", 300, 450, 400, 100, 2)], mark("rect", [[280, 430], [720, 570]]));
    expect(found.map((c) => c.id)).toEqual(["title", "film"]);
    expect(found[0]).toMatchObject({ label: "Hola a todos", trackId: "t", part: { x: 0, y: 0, width: 1, height: 1 } });
    expect(found[0].covers).toBeGreaterThan(0.8);
    expect(found[1].covers).toBeLessThan(0.1);
    expect(found[1].share).toBe(1);
  });

  it("say the part of the picture, not of the box: a wide film in a square has bands", () => {
    // 1600x800 whole in 1000x1000: from y 250 to 750.
    const tl = doc([film()]);
    expect(under(tl, [whole("film")], mark("number", [[500, 100]]))).toEqual([]);
    expect(under(tl, [whole("film")], mark("number", [[250, 375]]))[0].part).toEqual({ x: 0.25, y: 0.25, width: 0, height: 0 });
  });

  it("leave out what a crop took away and what can't be seen", () => {
    const cropped = doc([film({ fit: "fill", crop: { left: 0.5 } })]);
    expect(under(cropped, [whole("film")], mark("number", [[200, 500]]))).toEqual([]);
    expect(under(cropped, [whole("film")], mark("number", [[800, 500]]))).toHaveLength(1);
    expect(under(doc([film({ opacity: 0 })]), [whole("film")], mark("number", [[500, 500]]))).toEqual([]);
    const hidden = doc([film()]);
    hidden.compositions[0].tracks[0].hidden = true;
    expect(under(hidden, [whole("film")], mark("number", [[500, 500]]))).toEqual([]);
  });

  it("follow a turned box", () => {
    // Turned a quarter: its left is up on the screen.
    const turned: ClipQuad = { id: "title", width: 400, height: 100, quad: [{ x: 550, y: 300 }, { x: 550, y: 700 }, { x: 450, y: 300 }] };
    expect(under(doc([], [title]), [turned], mark("number", [[500, 320]]))[0].part).toEqual({ x: 0.05, y: 0.5, width: 0, height: 0 });
    expect(under(doc([], [title]), [turned], mark("number", [[700, 500]]))).toEqual([]);
  });

  it("a scene counts only where it paints something", () => {
    const scene: Clip = { id: "s", type: "scene", from: 0, durationInFrames: 300, file: "Lower.tsx", exportName: "Lower" };
    const m = mark("number", [[500, 200]]);
    const all = [0, 1, 2, 3, 4, 5, 6];
    expect(under(doc([scene]), [{ ...whole("s"), empty: all }], m)).toEqual([]);
    expect(under(doc([scene]), [{ ...whole("s"), empty: all.slice(0, 3) }], m)[0]).toMatchObject({ id: "s", near: true, share: 0 });
    expect(under(doc([scene]), [{ ...whole("s"), empty: [] }], m)[0]).toMatchObject({ share: 1 });
  });

  it("an arrow that stops just short of something says it's beside it", () => {
    const found = under(doc([film({ fit: "cover" })], [title]), [whole("film"), upright("title", 520, 450, 300, 100)], mark("arrow", [[100, 500], [500, 500]]));
    expect(found.map((c) => [c.id, c.near ?? false])).toEqual([["title", true], ["film", false]]);
  });
});

describe("what the agent reads", () => {
  const comp = { width: 1000, height: 1000 };
  const sent = (n: number, m: ReturnType<typeof mark>, color: string, frame: number, clips: SentMark["clips"]): SentMark => ({ n, tool: m.tool, color, frame, shape: sentShape(markShape(m, comp), boxOf), clips });
  const picture = (frame: number, marks: number[]) => ({ frame, width: 640, height: 640, dataUrl: `data:image/jpeg;base64,${frame}`, view: { x: 0, y: 0, ...comp }, marks });

  it("is a line for each mark, with its frame, its place and what is under it", () => {
    const d: VideoDrawing = {
      ...comp,
      marks: [
        sent(1, mark("circle", [[280, 430], [720, 570]]), "#e5342b", 45, [{ id: "title", type: "text", trackId: "t", label: "Hola", share: 0.8, part: { x: 0, y: 0, width: 1, height: 1 }, covers: 0.9 }]),
        sent(2, mark("arrow", [[10, 20], [300, 400]]), "#2f7cf6", 90, []),
        sent(3, mark("number", [[7, 8]]), "#ffffff", 90, null),
      ],
      pictures: [picture(45, [1]), picture(90, [2, 3])],
    };
    expect(drawingText(d, 30).split("\n")).toEqual([
      "Drawn over the video: marks of the user's to point at things (they aren't part of it). Points are pixels of the 1000×1000 composition; parts are shares of each clip's own picture or box.",
      "Pictures of the marks: attached, drawing-1.jpg, frame 45 (1.50 s), mark 1; drawing-2.jpg, frame 90 (3.00 s), marks 2, 3.",
      'Mark 1: red #e5342b closed area (ellipse), x 280–720, y 430–570, on frame 45 (1.50 s). Under it, from the top: title text "Hola" on track t: all of it (x 0–1, y 0–1), 90% of it inside, under 80% of the mark.',
      "Mark 2: blue #2f7cf6 arrow from (10, 20), its tip at (300, 400), on frame 90 (3.00 s). No clip under it: only the background.",
      "Mark 3: white #ffffff point at (7, 8), on frame 90 (3.00 s). Clips under it: unknown.",
    ]);
    expect(withDrawingPictures(undefined, d)!.map((i) => i.name)).toEqual(["drawing-1.jpg", "drawing-2.jpg"]);
  });

  it("without its picture, says how to see it", () => {
    const d: VideoDrawing = { ...comp, marks: [sent(1, mark("number", [[7, 8]]), "#000000", 0, [])], pictures: [] };
    expect(drawingText(d, 30)).toContain("none could be taken");
    expect(withDrawingPictures(undefined, d)).toBeUndefined();
  });
});
