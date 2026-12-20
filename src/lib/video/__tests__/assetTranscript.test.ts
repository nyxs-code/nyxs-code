import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ note: null as string | null, pieces: [] as [number, number][], fail: null as string | null, quiet: false, token: "t" as string | null, writes: 0, length: 0 }));
const RATE = 16000;
vi.mock("@/lib/auth", () => ({ AUTH_BASE: "", checkSession: vi.fn(), getToken: async () => disk.token }));
vi.mock("@/lib/video/videoApi", () => ({
  assetLength: async () => disk.length,
  readTranscriptNote: async () => disk.note,
  writeTranscriptNote: async (_w: string, _s: string, _a: string, _k: string, json: string) => {
    disk.note = json;
    disk.writes++;
  },
  takeAudio: async (_w: string, _s: string, _a: string, from: number, to: number) => {
    disk.pieces.push([Math.round(from), Math.round(to)]);
    if (disk.fail) throw new Error(disk.fail);
    // 4 s of voice and 1 of silence, over and over.
    const n = Math.round(((to - from) / 1000) * RATE);
    const wav = new Int16Array(22 + n);
    const head = new DataView(wav.buffer);
    [..."RIFF____WAVEfmt "].forEach((c, i) => head.setUint8(i, c.charCodeAt(0)));
    head.setUint32(16, 16, true);
    head.setUint32(20, 1 | (1 << 16), true);
    head.setUint32(24, RATE, true);
    head.setUint32(32, 2 | (16 << 16), true);
    [..."data"].forEach((c, i) => head.setUint8(36 + i, c.charCodeAt(0)));
    head.setUint32(40, n * 2, true);
    if (!disk.quiet) for (let i = 0; i < n; i++) if ((from / 1000 + i / RATE) % 5 < 4) wav[22 + i] = i % 40 < 20 ? 9000 : -9000;
    return wav.buffer;
  },
}));

import { CaptionsError, type ChunkTranscriber } from "@/lib/video/captions";
import { estimateMinutes, isWhole, readAssetTranscript, resetTranscriptionsForTests, stopTranscription, transcribeAsset, transcriptionOf } from "@/lib/video/assetTranscript";
import type { Asset } from "@/lib/video/timelineSchema";

const asset = (minutes: number): Asset => ({ id: "a", kind: "video", src: "media/a.mp4", name: "charla", fps: 30, durationInFrames: minutes * 1800 });
/** Says how many seconds it heard. */
const heard: ChunkTranscriber = async (wav) => ({ text: `Oí ${Math.round((wav.length * 0.75 - 44) / 32000)} segundos.`, words: null });
const run = (minutes: number, transcribe: ChunkTranscriber = heard, signal?: AbortSignal) => transcribeAsset({ workspace: "/w", slug: "p", asset: asset(minutes), transcribe, signal });
/** Lets the waits between requests pass at once. */
const through = async <T,>(p: Promise<T>): Promise<T> => {
  let settled = false;
  const done = p.finally(() => void (settled = true));
  done.catch(() => undefined);
  while (!settled) await vi.advanceTimersByTimeAsync(1000);
  return done;
};

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  Object.assign(disk, { note: null, fail: null, quiet: false, token: "t", writes: 0 });
  disk.pieces.length = 0;
  resetTranscriptionsForTests();
});
afterEach(() => void vi.useRealTimers());

describe("transcribeAsset", () => {
  it("listens to a long file in pieces, in order, without holes or repeats", async () => {
    const asked: number[] = [];
    const t = await through(run(9, async (wav, l, s) => {
      asked.push(Date.now());
      return heard(wav, l, s);
    }));
    expect(t.doneMs).toBe(540_000);
    const seconds = t.words.filter((w) => /^\d+$/.test(w.text)).reduce((n, w) => n + Number(w.text), 0);
    expect(Math.abs(seconds - 540)).toBeLessThan(asked.length);
    t.words.forEach((w, i) => i && expect(w.startMs).toBeGreaterThanOrEqual(t.words[i - 1].startMs));
    // Each piece starts where the last whole chunk ended.
    expect(disk.pieces.every(([a, b]) => b - a <= 300_000)).toBe(true);
    expect(disk.pieces.length).toBe(2);
    expect(disk.pieces[1][0]).toBeLessThan(300_000);
    expect((await readAssetTranscript("/w", "p", "a"))?.words).toEqual(t.words.map((w) => ({ text: w.text, startMs: w.startMs, endMs: w.endMs })).map((w) => ({ ...w, startMs: Math.round(w.startMs), endMs: Math.round(w.endMs) })));
  });

  it("doesn't listen twice to a file it knows", async () => {
    await through(run(1));
    disk.pieces.length = 0;
    await through(run(1));
    expect(disk.pieces).toEqual([]);
  });

  it("keeps what it had when it's stopped, and goes on from there", async () => {
    let asked = 0;
    const first = run(9, async (wav, l, s) => {
      if (++asked === 8) stopTranscription("/w", "p", "a");
      return heard(wav, l, s);
    });
    await expect(through(first)).rejects.toMatchObject({ name: "AbortError" });
    const half = (await readAssetTranscript("/w", "p", "a"))!;
    expect(half.doneMs).toBeGreaterThan(60_000);
    expect(half.doneMs).toBeLessThan(540_000);
    expect(transcriptionOf("/w", "p", "a")).toBeNull();
    disk.pieces.length = 0;
    const whole = await through(run(9));
    expect(disk.pieces[0][0]).toBe(Math.round(half.doneMs));
    expect(whole.words.slice(0, half.words.length)).toEqual(half.words);
    expect(whole.doneMs).toBe(540_000);
  });

  it("is one work for two who ask at the same time", async () => {
    let asked = 0;
    const slow: ChunkTranscriber = async (...a) => (asked++, heard(...a));
    const [a, b] = await through(Promise.all([run(2, slow), run(2, slow)]));
    expect(a).toBe(b);
    expect(asked).toBeLessThan(8);
  });

  it("waits when the service is busy, and tries a failure again", async () => {
    const answers = [429, 429, 502, 0];
    const t = await through(run(0.5, async (...a) => {
      const status = answers.shift();
      if (status) throw new CaptionsError(status === 502 ? "unavailable" : "failed", `HTTP ${status}`, status);
      return heard(...a);
    }));
    expect(answers).toEqual([]);
    expect(t.words.length).toBeGreaterThan(0);
  });

  it("halves a piece the service can't take", async () => {
    const t = await through(run(0.8, async (wav, l, s) => {
      if (wav.length > 1_200_000) throw new CaptionsError("unavailable", "HTTP 502", 502);
      return heard(wav, l, s);
    }));
    expect(t.words.filter((w) => w.text === "Oí")).toHaveLength(2);
    expect(t.words.at(-1)!.endMs).toBeGreaterThan(40_000);
  });

  it("gives up after a while with what it has kept, and says why", async () => {
    let asked = 0;
    const failing = run(6, async (...a) => {
      if (asked++ > 3) throw new CaptionsError("unavailable", "HTTP 502", 502);
      return heard(...a);
    });
    await expect(through(failing)).rejects.toMatchObject({ reason: "unavailable" });
    expect((await readAssetTranscript("/w", "p", "a"))!.doneMs).toBeGreaterThan(0);
  });

  it("stops after the first pieces of a long file when the service never answers", async () => {
    const down = vi.fn<ChunkTranscriber>(async () => {
      throw new CaptionsError("unavailable", "HTTP 502", 502);
    });
    await expect(through(run(73, down))).rejects.toMatchObject({ reason: "unavailable" });
    expect(down.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it.each([
    ["29.97", 8785, 29.97],
    ["30000/1001", 5395, 30000 / 1001],
    ["23.976", 4321, 24000 / 1001],
  ])("knows a file at %s a second as whole once it's back from the disk", async (_, durationInFrames, fps) => {
    const odd = { ...asset(1), durationInFrames, fps };
    const ask = vi.fn(heard);
    const go = () => through(transcribeAsset({ workspace: "/w", slug: "p", asset: odd, transcribe: ask }));
    const words = (await go()).words.length;
    const asked = ask.mock.calls.length;
    const kept = await readAssetTranscript("/w", "p", "a");
    expect(isWhole(kept)).toBe(true);
    disk.fail = "Empty audio range 293126-293126 ms.";
    expect((await go()).words).toHaveLength(words);
    expect(ask).toHaveBeenCalledTimes(asked);
    // As it was written before: the length with its decimals and what was heard without them.
    const note = JSON.parse(disk.note!);
    disk.note = JSON.stringify({ ...note, durationMs: (durationInFrames / fps) * 1000, doneMs: Math.floor((durationInFrames / fps) * 1000) });
    expect((await go()).words).toHaveLength(words);
  });

  it("ends well when the sound is over before the picture", async () => {
    await through(run(6));
    const note = JSON.parse(disk.note!);
    disk.note = JSON.stringify({ ...note, doneMs: 350_000 });
    for (const answer of ["Empty audio range 350000-350000 ms.", "ffmpeg couldn't extract the audio: Output file does not contain any stream", "Output file is empty, nothing was encoded"]) {
      disk.fail = answer;
      const t = await through(run(6));
      expect(t.words).toHaveLength(note.words.length);
      expect(isWhole(await readAssetTranscript("/w", "p", "a"))).toBe(true);
      disk.note = JSON.stringify({ ...note, doneMs: 350_000 });
    }
    // Any other failure there is still one.
    disk.fail = "the disk is gone";
    await expect(through(run(6))).rejects.toMatchObject({ reason: "failed" });
  });

  it("says what is wrong before sending anything", async () => {
    const ask = vi.fn(heard);
    await expect(through(run(181, ask))).rejects.toMatchObject({ reason: "too-long" });
    disk.token = null;
    await expect(through(run(1, ask))).rejects.toMatchObject({ reason: "not-signed-in" });
    disk.token = "t";
    disk.fail = "ffmpeg couldn't extract the audio: Output file does not contain any stream";
    await expect(through(run(1, ask))).rejects.toMatchObject({ reason: "no-audio" });
    disk.fail = null;
    disk.quiet = true;
    expect((await through(run(1, ask))).words).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("measures a file that doesn't say how long it is, and never takes it for one where nobody speaks", async () => {
    const unknown = { ...asset(1), durationInFrames: undefined };
    const ask = vi.fn(heard);
    const go = () => through(transcribeAsset({ workspace: "/w", slug: "p", asset: unknown, transcribe: ask }));
    disk.length = 0;
    disk.note = '{"version":1,"durationMs":0,"doneMs":0,"words":[]}';
    await expect(go()).rejects.toMatchObject({ reason: "no-length" });
    expect(ask).not.toHaveBeenCalled();
    disk.length = 30_000;
    const t = await go();
    expect(t.doneMs).toBe(30_000);
    expect(t.words.length).toBeGreaterThan(0);
  });

  it("starts over with a note it can't read", async () => {
    disk.note = '{"version":1,"words":[["a"';
    expect((await through(run(0.5))).words.length).toBeGreaterThan(0);
  });
});

it("says about how long it will take", () => {
  expect([1, 30, 72, 180].map((m) => estimateMinutes(m * 60_000))).toEqual([1, 2, 5, 13]);
});
