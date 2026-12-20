import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test, expect, type Page } from "@playwright/test";
import { PictureFrame } from "../../src-tauri/resources/video-template/nyxs/engine/pictureFrame";
import { applyReframe, planReframe, repairOldReframes, REFRAME_DEFAULTS, type ReframeAnalysis } from "../../src/lib/video/reframe";
import { resolveTransform, type Composition, type Timeline, type VideoClip } from "../../src/lib/video/timelineSchema";

// A vertical reframe as it is drawn: the engine's own elements, with a picture whose edges have a color
// each, over a background that must never show. The sums were right while the frame came out black.

const FILM = { width: 1920, height: 1080 };
const EDGE = 24;
const PICTURE = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' width='1920' height='1080'><rect width='1920' height='1080' fill='#808080'/><rect width='${EDGE}' height='1080' fill='#f00'/><rect x='${1920 - EDGE}' width='${EDGE}' height='1080' fill='#00f'/><rect width='1920' height='${EDGE}' fill='#ff0'/><rect y='${1080 - EDGE}' width='1920' height='${EDGE}' fill='#0f0'/></svg>`,
)}`;
const K = 0.25;

const footage = (): Timeline => ({
  version: 1,
  assets: [{ id: "f", kind: "video", src: "media/f.mp4", name: "f", durationInFrames: 300, fps: 30, ...FILM }],
  compositions: [{ id: "Main", name: "Main", ...FILM, fps: 30, durationInFrames: 120, background: "#ff00ff", markers: [], tracks: [{ id: "v", name: "v", kind: "video", clips: [{ id: "a", type: "video", assetId: "f", from: 0, durationInFrames: 120, trimStart: 0 }] }] }],
});

/** A face that stays in one place of the picture. */
const faceAt = (x: number, y: number): ReframeAnalysis => ({
  ...FILM, sampleFps: 4, fromMs: 0, toMs: 4000,
  frames: Array.from({ length: 17 }, (_, i) => ({ ms: i * 250, faces: [{ x: x - 100, y: y - 100, w: 200, h: 200, score: 0.95 }] })),
});
const reframed = (x: number, y: number, zoom: number): Timeline => {
  const plan = planReframe(footage(), "Main", { ...REFRAME_DEFAULTS, zoom, clipIds: ["a"] }, new Map([["f", faceAt(x, y)]]));
  return applyReframe(footage(), "Main", plan!);
};

/** Each point of the drawn frame, as red, green and blue. */
async function drawn(page: Page, tl: Timeline, frame: number) {
  const comp: Composition = tl.compositions[0];
  const clip = comp.tracks[0].clips[0] as VideoClip;
  const asset = tl.assets[0];
  const t = resolveTransform(clip.transform, frame, comp);
  const img = createElement("img", { src: PICTURE, style: { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: clip.fit } });
  const inside = createElement(PictureFrame as never, { clip, asset, composition: comp, frame } as never, img);
  const box = createElement("div", { style: { position: "absolute", left: t.x, top: t.y, width: comp.width, height: comp.height, transform: `translate(-50%, -50%) rotate(${t.rotation}deg) scale(${t.scale})`, overflow: "hidden" } }, inside);
  const size = { width: comp.width * K, height: comp.height * K };
  await page.setViewportSize(size);
  await page.setContent(`<body style="margin:0;overflow:hidden;background:${comp.background}"><div style="position:relative;width:${comp.width}px;height:${comp.height}px;overflow:hidden;transform:scale(${K});transform-origin:0 0">${renderToStaticMarkup(box)}</div>`);
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  const png = (await page.screenshot({ type: "png" })).toString("base64");
  return page.evaluate(async (data) => {
    const i = new Image();
    i.src = `data:image/png;base64,${data}`;
    await i.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [i.width, i.height];
    const x = c.getContext("2d")!;
    x.drawImage(i, 0, 0);
    const points = x.getImageData(0, 0, c.width, c.height).data;
    // The background has no green and as much red as blue: nothing of the picture does.
    let behind = 0;
    for (let p = 0; p < points.length; p += 4) if (points[p] > points[p + 1] + 24 && points[p + 2] > points[p + 1] + 24) behind++;
    const at = (px: number, py: number) => {
      const p = (Math.round(py * (c.height - 1)) * c.width + Math.round(px * (c.width - 1))) * 4;
      return [points[p], points[p + 1], points[p + 2]];
    };
    return { behind, all: c.width * c.height, edges: { left: at(0, 0.5), right: at(1, 0.5), top: at(0.5, 0), bottom: at(0.5, 1) } };
  }, png);
}
const near = (got: number[], want: readonly number[]) => got.every((v, i) => Math.abs(v - want[i]) < 40);

const PLACES = [
  ["left", 0, 540, [255, 0, 0]],
  ["right", 1920, 540, [0, 0, 255]],
  ["top", 960, 0, [255, 255, 0]],
  ["bottom", 960, 1080, [0, 255, 0]],
] as const;

for (const zoom of [100, 110, 140]) {
  for (const [name, x, y, color] of PLACES) {
    test(`a face at the ${name}, at ${zoom} %, shows that edge and nothing behind`, async ({ page }) => {
      const tl = reframed(x, y, zoom);
      for (const frame of [0, 70, 119]) {
        const pic = await drawn(page, tl, frame);
        expect(pic.behind).toBe(0);
        expect(near(pic.edges[name], color), `${name}: ${pic.edges[name]}`).toBe(true);
      }
    });
  }
}

test("a document reframed before the fix had the frame empty, and opens right", async ({ page }) => {
  const old = footage();
  Object.assign(old.compositions[0], { width: 1080, height: 1920 });
  // As v0.9.19 wrote it for a face at the right.
  const along = (value: number) => ({ keyframes: [0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 119].map((frame) => ({ frame, value })) });
  Object.assign(old.compositions[0].tracks[0].clips[0], { fit: "cover", transform: { x: along(-797), y: along(960), scale: 1.1, rotation: 0, anchor: "center" } });
  const before = await drawn(page, old, 60);
  expect(before.behind).toBe(before.all);
  const pic = await drawn(page, repairOldReframes(old), 60);
  expect(pic.behind).toBe(0);
});
