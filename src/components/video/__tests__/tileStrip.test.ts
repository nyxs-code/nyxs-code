import { describe, expect, it } from "vitest";
import type { Asset, VideoClip } from "@/lib/video/timelineSchema";
import { frameStrip } from "../timeline/frameStrip";
import { FINEST_MS, tileStrip } from "../timeline/tileStrip";

/** 4:53 at 30 frames a second. */
const interview: Asset = { id: "a1", kind: "video", src: "media/i.mp4", name: "i.mp4", durationInFrames: 293 * 30, fps: 30 };
const clip = (over: Partial<VideoClip> = {}): VideoClip => ({ id: "c", type: "video", assetId: "a1", from: 0, durationInFrames: 293 * 30, trimStart: 0, ...over });
const plan = (c: VideoClip, zoom: number, over: object = {}) =>
  tileStrip(c, interview, { zoom, tileW: 100, visFrom: 0, visTo: c.durationInFrames * zoom, fps: 30, ...over })!;
const secs = (p: ReturnType<typeof plan>) => p.tiles.map((t) => t.ms / 1000);

describe("the pictures along a clip", () => {
  it("are of what plays there, in a short cut out of a long file", () => {
    // Seconds 20 to 33 of the short play 3:20 to 3:33 of the interview.
    const c = clip({ from: 600, durationInFrames: 13 * 30, trimStart: 200 * 30 });
    const p = plan(c, 1.5);
    expect(p.tiles).toHaveLength(6);
    p.tiles.forEach((t) => {
      const middle = 200 + (t.x + Math.min(t.x + 100, 585)) / 2 / 1.5 / 30;
      expect(Math.abs(t.ms / 1000 - middle)).toBeLessThan(0.8);
    });
    expect(new Set(secs(p)).size).toBe(6);
  });

  it("are different along a long file, however close it is looked at", () => {
    for (const zoom of [0.1, 0.5, 2, 8, 27]) {
      const p = plan(clip(), zoom, { visFrom: 1000, visTo: 2200 });
      expect(new Set(secs(p)).size, `zoom ${zoom}`).toBe(p.tiles.length);
    }
  });

  it("never show what the clip leaves out", () => {
    for (const zoom of [0.2, 1, 5]) {
      for (const [trimStart, durationInFrames] of [[610, 20], [605, 47], [0, 12], [293 * 30 - 25, 25]]) {
        const p = plan(clip({ trimStart, durationInFrames }), zoom);
        for (const t of p.tiles) {
          expect(t.ms).toBeGreaterThanOrEqual(Math.floor((trimStart * 1000) / 30));
          expect(t.ms).toBeLessThan(((trimStart + durationInFrames) * 1000) / 30);
        }
      }
    }
  });

  it("are the same for the same stretch however it scrolls, and close zooms share theirs", () => {
    const at = (visFrom: number) => new Map(plan(clip(), 1, { visFrom, visTo: visFrom + 1200 }).tiles.map((t) => [t.x, t.ms]));
    const [here, there] = [at(1000), at(1437)];
    expect([...there].filter(([x, ms]) => here.has(x) && here.get(x) !== ms)).toEqual([]);
    // Turning the wheel goes over many zooms: each must not ask for a picture of its own everywhere.
    const turned = Array.from({ length: 20 }, (_, i) => secs(plan(clip(), 1 + i * 0.04))).flat();
    expect(new Set(turned).size).toBeLessThan(turned.length / 3);
    const shared = plan(clip({ trimStart: 37, durationInFrames: 3000 }), 2).tiles.filter((t) => t.ms % FINEST_MS === 0);
    expect(shared.length).toBeGreaterThan(50);
  });

  it("follow the speed, also one that changes", () => {
    expect(plan(clip({ durationInFrames: 900, playbackRate: 2 }), 1 / 3).tiles.at(-1)!.ms / 1000).toBeGreaterThan(45);
    const curve = clip({ durationInFrames: 900, speedCurve: { points: [{ frame: 0, speed: 4 }, { frame: 899, speed: 4 }] } as VideoClip["speedCurve"] });
    expect(plan(curve, 1 / 3).tiles.at(-1)!.ms / 1000).toBeGreaterThan(90);
    expect(frameStrip(curve, 40, 0, 200, 30, interview)?.tiles.map((t) => t.frame)).toEqual([0, 4, 8, 12, 16]);
  });

  it("are only the ones on screen, and none without a length", () => {
    expect(plan(clip(), 10, { visFrom: 500, visTo: 900 }).tiles.map((t) => t.x)).toEqual([500, 600, 700, 800]);
    expect(tileStrip(clip(), { ...interview, durationInFrames: undefined }, { zoom: 1, tileW: 100, visFrom: 0, visTo: 900, fps: 30 })).toBeNull();
    expect(tileStrip(clip(), interview, { zoom: 1, tileW: 100, visFrom: 900, visTo: 900, fps: 30 })).toBeNull();
  });
});
