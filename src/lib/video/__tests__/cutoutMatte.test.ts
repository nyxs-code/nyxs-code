import { describe, expect, it } from "vitest";
import { alike, between, enlarge, fillBetween, looksFor, matteOf, median, netInput, netSize, packSize, share, stack, steady, strideOf, withoutSpecks } from "../../../../src-tauri/resources/video-template/nyxs/lib/matte.mjs";
import { rawHeader, rawPictures } from "../../../../src-tauri/resources/video-template/nyxs/lib/rawVideo.mjs";

/** A matte with a person from one column to another, over its whole height. */
const person = (from: number, to: number, size = 100) => Uint8Array.from({ length: size * size }, (_, i) => (i % size >= from && i % size < to ? 255 : 0));

describe("the sizes", () => {
  it("keep the shape, in the network's steps and in even pixels", () => {
    expect(netSize(1920, 1080)).toEqual({ width: 512, height: 288 });
    expect(netSize(1080, 1920)).toEqual({ width: 288, height: 512 });
    expect(netSize(4000, 500).width).toBe(640);
    expect(packSize(1920, 1080, 720)).toEqual({ width: 1280, height: 720 });
    expect(packSize(641, 361, 720)).toEqual({ width: 642, height: 362 });
    expect([24, 30, 60].map(strideOf)).toEqual([2, 2, 4]);
  });
});

describe("the network's picture", () => {
  it("is black at -1 and white at 1, whatever its size", () => {
    const yuv = (y: number) => Buffer.concat([Buffer.alloc(64 * 64, y), Buffer.alloc(32 * 32 * 2, 128)]);
    const net = { width: 32, height: 32 };
    expect(netInput(yuv(16), 64, 64, net)[0]).toBeCloseTo(-1);
    expect(netInput(yuv(235), 64, 64, net)[500]).toBeCloseTo(1, 1);
  });
});

describe("the mattes", () => {
  it("lose the loose specks and keep what touches a person", () => {
    const m = person(20, 60);
    m[5 * 100 + 90] = 255;
    m[50 * 100 + 60] = 255;
    withoutSpecks(m, { width: 100, height: 100 });
    expect(m[5 * 100 + 90]).toBe(0);
    expect(m[50 * 100 + 60]).toBe(255);
    expect(share(m)).toBeCloseTo(0.4, 2);
  });

  it("are guessed while the person is still and looked at when it moves", async () => {
    expect(alike(person(20, 60), person(20, 61))).toBe(true);
    expect(alike(person(20, 60), person(25, 65))).toBe(false);
    const looked: number[] = [];
    const run = async (last: Uint8Array) => {
      looked.length = 0;
      const out = new Map<number, Uint8Array>();
      await fillBetween(0, 4, person(20, 60), last, async (i: number) => (looked.push(i), person(20 + i * 5, 60 + i * 5)), out);
      return [...out.keys()].sort();
    };
    expect(await run(person(20, 60))).toEqual([1, 2, 3]);
    expect(looked).toEqual([]);
    expect(await run(person(40, 80))).toEqual([1, 2, 3]);
    expect(looked).toEqual([2, 1, 3]);
  });

  it("say how many frames will need a look from a few places, leaning on what is usual", () => {
    expect(looksFor([], 2)).toBeCloseTo(0.65);
    expect(looksFor([false, false, false], 2)).toBeCloseTo(0.56);
    expect(looksFor([true, true, true], 2)).toBeCloseTo(0.86);
    expect(median([9, 1, 100])).toBe(9);
  });

  it("don't flicker for one frame, and do move", () => {
    const on = Uint8Array.of(250, 10);
    expect([...steady(on, Uint8Array.of(0, 12), on)]).toEqual([250, 12]);
    expect([...steady(Uint8Array.of(0), Uint8Array.of(250), Uint8Array.of(250))]).toEqual([250]);
    expect([...between(Uint8Array.of(0), Uint8Array.of(200), 0.5)]).toEqual([100]);
    expect([...matteOf(Float32Array.of(-0.1, 0.5, 1.2))]).toEqual([0, 128, 255]);
  });

  it("go under the picture as its own luma, full where the person is", () => {
    const matte = new Uint8Array(32 * 32).fill(255);
    const yuv = Buffer.alloc(64 * 64 * 1.5, 77);
    const out = stack(yuv, 64, 64, matte, { width: 32, height: 32 }, Buffer.alloc(64 * 128 * 1.5));
    expect(out[0]).toBe(77);
    expect(out[64 * 64]).toBe(235);
    expect([...enlarge(matte, { width: 32, height: 32 }, 3, 2)]).toEqual(Array(6).fill(255));
  });
});

describe("the pictures for ffmpeg", () => {
  it("carry each one's own time, with a new cluster when it no longer fits", () => {
    expect(rawHeader(64, 64).subarray(0, 4).toString("hex")).toBe("1a45dfa3");
    const next = rawPictures();
    const cluster = "1f43b675";
    expect(next(1, 10).toString("hex")).toContain(cluster);
    const second = next(1.02, 10);
    expect(second.toString("hex")).not.toContain(cluster);
    expect(second.readInt16BE(second.length - 3)).toBe(20_000);
    expect(next(1.04, 10).toString("hex")).toContain(cluster);
  });
});
