import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ timeline: "", written: new Map<string, string>(), files: new Map<string, Uint8Array>(), prompts: [] as string[], answer: (_p: string) => "" as string, audio: false }));

vi.mock("@/lib/ipc", () => ({
  describeError: (e: unknown) => String(e),
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "video_list_projects") return [{ slug: "p", name: "p", kind: "nyxs", path: "", compositions: [], installed: true, updatedAt: 0 }];
    if (cmd === "video_read_timeline") return disk.timeline;
    if (cmd === "video_write_timeline") return void (disk.timeline = args.json as string);
    if (cmd === "video_runtime_status") return { installed: true };
    if (cmd === "video_write_subtitles") return void disk.written.set(args.path as string, args.content as string);
    if (cmd === "video_read_subtitles") {
      const bytes = disk.files.get(args.path as string);
      if (!bytes) throw new Error(`Couldn't read ${String(args.path)}`);
      return bytes.buffer;
    }
    throw new Error(`unexpected command ${cmd}`);
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@/lib/ai", () => ({
  askModelOnce: async (_id: string, _s: unknown, prompt: string) => {
    disk.prompts.push(prompt);
    return disk.answer(prompt);
  },
}));
vi.mock("@/lib/models", async (original) => ({ ...(await original<object>()), getModel: (id: string) => (id === "m" ? { id, name: "Modelo", provider: "openai", apiModel: "m" } : undefined) }));

import { SUBTITLE_TOOLS } from "@/lib/video/tools/subtitles";
import { emptyTimeline, type CaptionsClip, type Timeline } from "@/lib/video/timelineSchema";
import { resetVideoControlForTests, targetFor } from "@/lib/video/videoControl";
import { noteWorkingChat, setVideoModelSource } from "@/lib/video/videoChats";
import { resetTimelineStoreForTests, setTimelineIo } from "@/lib/video/timelineStore";

const SRT = "1\r\n00:00:01,000 --> 00:00:03,000\r\nHola a todos\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\n¿Qué tal estáis?\r\n";
const ctx = { chat: "c", workspace: "/w" };
const run = (input: Record<string, unknown>) => SUBTITLE_TOOLS[0].run(input, ctx).then((r) => r.text);
const now = () => JSON.parse(disk.timeline) as Timeline;
const clips = () => now().compositions[0].tracks.flatMap((t) => t.clips).filter((c): c is CaptionsClip => c.type === "captions");
const undo = async () => (await targetFor(ctx)).undo();
const translateAll = (p: string) => [...p.split("Subtitles:")[1].matchAll(/^(\d+)\|/gm)].map((m) => `${m[1]}| Line ${m[1]}`).join("\n");

beforeEach(() => {
  disk.timeline = JSON.stringify(emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 }));
  disk.written.clear();
  disk.files.clear();
  disk.prompts.length = 0;
  disk.answer = translateAll;
  disk.files.set("/w/a.srt", new TextEncoder().encode(SRT));
  resetVideoControlForTests();
  resetTimelineStoreForTests();
  setTimelineIo();
  setVideoModelSource(() => ({ modelId: "m", settings: {} as never }));
});

describe("subtitles", () => {
  it("imports a file as captions of their own, in one undo step", async () => {
    const before = now();
    expect(await run({ action: "import", path: "a.srt" })).toContain("Imported 2 phrases in es");
    const [clip] = clips();
    expect(clip).toMatchObject({ from: 0, durationInFrames: 300, language: "es", mode: "line" });
    expect(clip.style.fontFamily).toBe("Montserrat");
    expect(clip.captions.filter((c) => c.phraseEnd).map((c) => c.endMs)).toEqual([3000, 6000]);
    await undo();
    expect(now().compositions[0].tracks).toEqual(before.compositions[0].tracks);
  });

  it("asks what a second file is for, and takes it as the second language or instead", async () => {
    await run({ action: "import", path: "a.srt" });
    await expect(run({ action: "import", path: "a.srt" })).rejects.toThrow(/pass as "second"/);
    disk.files.set("/w/b.vtt", new TextEncoder().encode("WEBVTT\n\n00:01.000 --> 00:03.000\nHello to you all, and welcome to the show\n"));
    await run({ action: "import", path: "b.vtt", as: "second" });
    expect(clips()).toHaveLength(1);
    expect(clips()[0].second).toMatchObject({ language: "en", captions: [{ text: "Hello to you all, and welcome to the show", startMs: 1000, endMs: 3000 }] });
    await run({ action: "import", path: "b.vtt", as: "replace" });
    expect(clips()).toHaveLength(1);
    expect(clips()[0].second).toBeUndefined();
    expect(clips()[0].language).toBe("en");
  });

  it("says when an old file's letters are a guess, and reads it as told", async () => {
    disk.files.set("/w/old.srt", Uint8Array.from(SRT, (c) => c.charCodeAt(0)));
    expect(await run({ action: "import", path: "old.srt" })).toMatch(/read as windows-1252.*¿Qué tal estáis\?/s);
    expect(await run({ action: "import", path: "old.srt", as: "replace", encoding: "windows-1251", language: "es" })).not.toContain("¿Qué");
  });

  it("refuses what isn't subtitles, leaving everything as it was", async () => {
    const before = disk.timeline;
    disk.files.set("/w/x.srt", new TextEncoder().encode("hello"));
    await expect(run({ action: "import", path: "x.srt" })).rejects.toThrow(/no subtitle times/);
    await expect(run({ action: "import", path: "x.txt" })).rejects.toThrow(/isn't a \.srt/);
    await expect(run({ action: "import", path: "gone.srt" })).rejects.toThrow(/Couldn't read/);
    expect(disk.timeline).toBe(before);
  });

  it("translates every phrase with the chat's model, reads them and corrects one", async () => {
    await run({ action: "import", path: "a.srt" });
    expect(await run({ action: "translate", language: "English" })).toContain("Translated 2 phrases into en with Modelo");
    expect(disk.prompts).toHaveLength(1);
    expect(disk.prompts[0]).toContain("into English");
    expect(await run({ action: "read" })).toMatch(/1\. 0:01 \(2\.0 s\) Hola a todos => Line 1\n2\. 0:04 .* => Line 2/);
    await run({ action: "set_translation", language: "en", lines: [{ n: 2, text: "How are you?" }] });
    expect(clips()[0].second?.captions.map((c) => c.text)).toEqual(["Line 1", "How are you?"]);
    await undo();
    expect(clips()[0].second?.captions.map((c) => c.text)).toEqual(["Line 1", "Line 2"]);
  });

  it("changes nothing when there is no model, or it leaves phrases out", async () => {
    await run({ action: "import", path: "a.srt" });
    const before = disk.timeline;
    setVideoModelSource(() => null);
    await expect(run({ action: "translate", language: "en" })).rejects.toThrow(/no model chosen.*Nothing was changed.*yourself/s);
    setVideoModelSource(() => ({ modelId: "m", settings: {} as never }));
    disk.answer = () => "1| Only one";
    await expect(run({ action: "translate", language: "en" })).rejects.toThrow(/left 1 of 2.*set_translation/s);
    await expect(run({ action: "translate", language: "Klingonese??" })).rejects.toThrow(/Pass language/);
    expect(disk.timeline).toBe(before);
  });

  it("translates with the model its chat is working with, where no window says which one is chosen", async () => {
    await run({ action: "import", path: "a.srt" });
    setVideoModelSource(() => null);
    const ended = noteWorkingChat("c", { modelId: "m", settings: {} as never });
    expect(await run({ action: "translate", language: "en" })).toContain("Modelo");
    ended();
    await expect(run({ action: "translate", language: "fr" })).rejects.toThrow(/no model chosen/);
  });

  it("exports each language or both, to the project's folder or where it's told", async () => {
    await run({ action: "import", path: "a.srt" });
    await expect(run({ action: "export", languages: "both" })).rejects.toThrow(/no second language/);
    await run({ action: "translate", language: "en" });
    expect(await run({ action: "export" })).toContain("/w/videos/p/out/p.es.srt");
    expect(disk.written.get("/w/videos/p/out/p.es.srt")).toBe(SRT);
    await run({ action: "export", languages: "both", path: "subs/all.vtt" });
    expect(disk.written.get("/w/subs/all.vtt")).toContain("00:00:01.000 --> 00:00:03.000\nHola a todos\nLine 1\n");
  });

  it("changes the second language's look, its place as the main one, and takes it off", async () => {
    await run({ action: "import", path: "a.srt" });
    await expect(run({ action: "look", size: 1 })).rejects.toThrow(/no second language/);
    await run({ action: "translate", language: "en" });
    await run({ action: "look", size: 0.5, position: "above" });
    expect(clips()[0].second).toMatchObject({ size: 0.5, position: "above" });
    await run({ action: "swap" });
    expect(clips()[0]).toMatchObject({ language: "en", second: { language: "es", size: 0.5 } });
    await run({ action: "remove_second" });
    expect(clips()[0].second).toBeUndefined();
    expect(await run({ action: "read" })).toContain("1. 0:01 (2.0 s) Line 1");
  });
});
