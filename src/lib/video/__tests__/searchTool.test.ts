import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ timeline: "", notes: {} as Record<string, string>, downloadMb: 228, ready: [] as string[], looked: [] as boolean[], shots: { cuts: [5, 10], fades: [15] } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@/lib/ipc", () => ({
  describeError: (e: unknown) => String(e),
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "video_list_projects") return [{ slug: "p", name: "p", kind: "nyxs", path: "", compositions: [], installed: true, updatedAt: 0 }];
    if (cmd === "video_read_timeline") return fake.timeline;
    if (cmd === "video_write_timeline") return void (fake.timeline = args.json as string);
    if (cmd === "video_runtime_status") return { installed: true };
    if (cmd === "video_read_transcript") return fake.notes[args.assetId as string] ?? null;
    if (cmd === "video_looked") return { downloadMb: fake.downloadMb, ready: fake.ready };
    if (cmd === "video_look") return fake.looked.push(args.download as boolean) && { failed: [{ id: "broken", error: "no picture" }] };
    if (cmd === "video_find_pictures") return [{ id: "talk", secs: 4, score: 0.3 }, { id: "photo", secs: 0, score: 0.28 }];
    if (cmd === "video_shots") return fake.shots;
    throw new Error(`unexpected command ${cmd}`);
  }),
}));

import { SEARCH_TOOLS } from "@/lib/video/tools/search";
import { emptyTimeline, type Timeline } from "@/lib/video/timelineSchema";
import { resetTimelineStoreForTests, setTimelineIo } from "@/lib/video/timelineStore";
import { resetVideoControlForTests, targetFor } from "@/lib/video/videoControl";

const ctx = { chat: "c", workspace: "/w" };
const run = (name: string, input: Record<string, unknown>) => SEARCH_TOOLS.find((d) => d.name === name)!.run(input, ctx).then((r) => r.text);
const froms = () => (JSON.parse(fake.timeline) as Timeline).compositions[0].tracks[0].clips.map((c) => c.from);

beforeEach(() => {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 900 });
  const base = { fps: 30, durationInFrames: 1800 };
  tl.assets = [
    { id: "talk", kind: "video", src: "media/t.mp4", name: "Charla", ...base },
    { id: "broken", kind: "video", src: "media/b.mp4", name: "Rota", ...base },
    { id: "photo", kind: "image", src: "media/f.png", name: "Foto de la barca" },
  ];
  tl.compositions[0].tracks = [{ id: "1", name: "1", kind: "video", clips: [{ id: "v", type: "video", assetId: "talk", from: 30, durationInFrames: 600, trimStart: 0 }] }] as Timeline["compositions"][0]["tracks"];
  const words = "Y entonces compramos la barca sin saber remar.".split(" ").map((w, i) => [w, 2000 + i * 500, 2400 + i * 500]);
  Object.assign(fake, { timeline: JSON.stringify(tl), notes: { talk: JSON.stringify({ version: 1, durationMs: 60_000, doneMs: 60_000, words }) }, downloadMb: 228, ready: [] });
  fake.looked.length = 0;
  resetVideoControlForTests();
  resetTimelineStoreForTests();
  setTimelineIo();
});

describe("search_footage", () => {
  it("says where it's said, how to take that piece, and what it couldn't search", async () => {
    const text = await run("search_footage", { query: "barca" });
    expect(text).toContain('- talk ("Charla") at 0:04: "Y entonces compramos la barca sin saber remar.". in the composition at frame 150 (clip v); that piece: trimStart 115, durationInFrames 71');
    expect(text).toContain('Files with it in their name: photo ("Foto de la barca")');
    expect(text).toMatch(/Not transcribed yet.*broken \("Rota", 1:00\)/);
    await expect(run("search_footage", { query: " " })).rejects.toThrow(/Pass query/);
  });

  it("asks before downloading, and then finds what is seen", async () => {
    await expect(run("search_footage", { query: "a boat", by: "picture" })).rejects.toThrow(/228 MB.*download: true/);
    expect(fake.looked).toEqual([]);
    const text = await run("search_footage", { query: "a boat", by: "picture", download: true });
    expect(fake.looked).toEqual([true]);
    expect(text).toMatch(/- talk \("Charla"\) at 0:04, 0\.3, in the composition at frame 150.*trimStart 90, durationInFrames 150/);
    expect(text).toMatch(/- photo .* a photo/);
    expect(text).toContain("broken (no picture)");
    Object.assign(fake, { downloadMb: 0, ready: ["talk", "broken", "photo"] });
    await run("search_footage", { query: "a boat", by: "picture" });
    expect(fake.looked).toHaveLength(1);
  });
});

describe("split_shots", () => {
  it("says the shots, and cuts on them in one undo step", async () => {
    const before = fake.timeline;
    expect(await run("split_shots", { clip_id: "v", preview: true })).toMatch(/3 shots; new ones start at frames 180, 330\. Nothing changed\. There are also 1 fade/);
    expect(fake.timeline).toBe(before);
    expect(await run("split_shots", { clip_id: "v", fades: true })).toMatch(/is now 4 clips/);
    expect(froms()).toEqual([30, 180, 330, 480]);
    await (await targetFor(ctx)).undo();
    expect(froms()).toEqual([30]);
  });

  it("leaves a single shot alone", async () => {
    fake.shots = { cuts: [], fades: [] };
    expect(await run("split_shots", { clip_id: "v" })).toMatch(/is a single shot/);
    expect(froms()).toEqual([30]);
    await expect(run("split_shots", { clip_id: "zz" })).rejects.toThrow(/No clip "zz"/);
  });
});
