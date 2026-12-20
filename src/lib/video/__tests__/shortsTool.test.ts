import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ timeline: "", notes: {} as Record<string, string>, answers: [] as string[], prompts: [] as string[], asked: 0, slow: false, signedIn: true, faces: 0 }));
const RATE = 16000;
vi.mock("@/lib/auth", () => ({ AUTH_BASE: "", checkSession: vi.fn(), getToken: async () => (fake.signedIn ? "t" : null) }));
vi.mock("@/lib/ai", () => ({
  askModelOnce: async (_i: string, _s: unknown, prompt: string) => {
    fake.prompts.push(prompt);
    return fake.answers.shift() ?? "none";
  },
}));
vi.mock("@/lib/models", async (original) => ({ ...(await original<object>()), getModel: (id: string) => (id === "m" ? { id, name: "Modelo" } : undefined) }));
vi.mock("@/lib/video/captions", async (original) => ({
  ...(await original<object>()),
  transcribeChunk: async (_wav: string, _l: string, signal?: AbortSignal) => {
    fake.asked++;
    if (fake.slow) await new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));
    return { text: "Esto es una frase entera que dura lo suyo. Y esta es la que viene después de la otra. Aquí se acaba lo que quería contar hoy.", words: null };
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@/lib/ipc", () => ({
  describeError: (e: unknown) => String(e),
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "video_list_projects") return [{ slug: "p", name: "p", kind: "nyxs", path: "", compositions: [], installed: true, updatedAt: 0 }];
    if (cmd === "video_read_timeline") return fake.timeline;
    if (cmd === "video_write_timeline") return void (fake.timeline = args.json as string);
    if (cmd === "video_runtime_status") return { installed: true };
    if (cmd === "video_read_transcript") return fake.notes[args.kind as string] ?? null;
    if (cmd === "video_write_transcript") return void (fake.notes[args.kind as string] = args.json as string);
    if (cmd === "video_reframe_detect") {
      fake.faces++;
      const { fromMs, toMs } = args.request as { fromMs: number; toMs: number };
      return { width: 1920, height: 1080, sampleFps: 4, fromMs, toMs, frames: Array.from({ length: 200 }, (_, i) => ({ ms: fromMs + i * 250, faces: [{ x: 200, y: 200, w: 200, h: 200, score: 0.9 }] })) };
    }
    if (cmd === "video_take_audio") {
      const n = Math.round((((args.endMs as number) - (args.startMs as number)) / 1000) * RATE);
      const wav = new Int16Array(22 + n);
      const head = new DataView(wav.buffer);
      [..."RIFF____WAVEfmt "].forEach((c, i) => head.setUint8(i, c.charCodeAt(0)));
      head.setUint32(16, 16, true);
      head.setUint32(20, 1 | (1 << 16), true);
      head.setUint32(24, RATE, true);
      head.setUint32(32, 2 | (16 << 16), true);
      [..."data"].forEach((c, i) => head.setUint8(36 + i, c.charCodeAt(0)));
      head.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) if ((i / RATE) % 10 < 9) wav[22 + i] = i % 40 < 20 ? 9000 : -9000;
      return wav.buffer;
    }
    throw new Error(`unexpected command ${cmd}`);
  }),
}));

import { SHORTS_TOOLS } from "@/lib/video/tools/shorts";
import { resetTranscriptionsForTests } from "@/lib/video/assetTranscript";
import { emptyTimeline, type Timeline } from "@/lib/video/timelineSchema";
import { resetVideoControlForTests, targetFor } from "@/lib/video/videoControl";
import { setVideoModelSource } from "@/lib/video/videoChats";
import { resetTimelineStoreForTests, setTimelineIo } from "@/lib/video/timelineStore";

const ctx = { chat: "c", workspace: "/w" };
const run = async (input: Record<string, unknown>): Promise<string> => {
  let done = false;
  const p = SHORTS_TOOLS[0].run(input, ctx).finally(() => void (done = true));
  p.catch(() => undefined);
  while (!done) await vi.advanceTimersByTimeAsync(500);
  return (await p).text;
};
const comps = () => (JSON.parse(fake.timeline) as Timeline).compositions;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  tl.assets = [{ id: "talk", kind: "video", src: "media/t.mp4", name: "charla", durationInFrames: 3600, fps: 30, width: 1920, height: 1080 }];
  Object.assign(fake, { timeline: JSON.stringify(tl), notes: {}, asked: 0, slow: false, signedIn: true, faces: 0 });
  fake.answers.length = fake.prompts.length = 0;
  resetTranscriptionsForTests();
  resetVideoControlForTests();
  resetTimelineStoreForTests();
  setTimelineIo();
  setVideoModelSource(() => ({ modelId: "m", settings: {} as never }));
});
afterEach(() => void vi.useRealTimers());

describe("shorts", () => {
  it("goes from the video to its shorts", async () => {
    expect(await run({ action: "transcribe" })).toMatch(/is transcribed: \d+ words in \d+ sentences/);
    expect(await run({ action: "read" })).toMatch(/^\d+ sentences of "charla"[\s\S]*\n1\. 0:00 .* Esto es una frase/);
    fake.answers.push("1-3 | 9 | Lo que quería contar | It closes the idea.");
    expect(await run({ action: "propose", length: "15-30", about: "ideas" })).toMatch(/Modelo proposes 1 moment.*\n1\. "Lo que quería contar".*sentences 1–3.*It closes/s);
    expect(fake.prompts[0]).toContain("15 to 30 seconds");
    const text = await run({ action: "create", moments: [{ n: 1 }, { first: 2, last: 3, title: "Otro" }] });
    expect(text).toContain("Made 2 short(s)");
    expect(text).toContain("following the face");
    expect(comps().map((c) => c.name)).toEqual([expect.any(String), "Lo que quería contar", "Otro"]);
    expect((await targetFor(ctx)).compositionId()).toBe("Main");
    await (await targetFor(ctx)).undo();
    expect(comps()).toHaveLength(1);
    // Asking again costs nothing: it's all kept.
    const before = fake.asked;
    await run({ action: "transcribe" });
    expect(fake.asked).toBe(before);
  });

  it("gives the reasons in the app's language, also when no window is open", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "es-ES" });
    await run({ action: "transcribe" });
    fake.answers.push("S1-S3 | 9 | Lo que quería contar | Cierra la idea.");
    await run({ action: "propose", length: "15-30" });
    expect(fake.prompts[0]).toMatch(/one short sentence in (European )?Spanish/);
    vi.unstubAllGlobals();
  });

  it("answers while a long transcription goes on, and stops it when asked", async () => {
    fake.slow = true;
    expect(await run({ action: "transcribe" })).toMatch(/Still transcribing "charla": 0:00 of 2:00.*call this again/);
    expect(await run({ action: "stop" })).toContain("Stopped");
    await expect(run({ action: "read" })).rejects.toThrow(/isn't transcribed yet/);
  });

  it("says what is missing before using anything", async () => {
    setVideoModelSource(() => null);
    await expect(run({ action: "propose" })).rejects.toThrow(/no model chosen/);
    fake.signedIn = false;
    await expect(run({ action: "transcribe" })).rejects.toThrow(/Sign in to Nyxs/);
    expect(fake.asked).toBe(0);
  });

  it("refuses moments that don't exist, leaving the project as it was", async () => {
    await run({ action: "transcribe" });
    const before = fake.timeline;
    await expect(run({ action: "create", moments: [{ n: 4 }] })).rejects.toThrow(/There is no proposal 4/);
    await expect(run({ action: "create", moments: [{ first: 3, last: 900, title: "x" }] })).rejects.toThrow(/sentences from 1 to/);
    await expect(run({ action: "create", moments: [{ first: 1, last: 2 }] })).rejects.toThrow(/Give a title/);
    await expect(run({ action: "create", moments: [{ first: 1, last: 2, title: "x" }], style: "nope" })).rejects.toThrow(/Unknown caption style/);
    await expect(run({ action: "read", asset_id: "zz" })).rejects.toThrow(/There is no video asset/);
    expect(fake.timeline).toBe(before);
  });
});
