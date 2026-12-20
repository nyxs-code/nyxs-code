// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  notes: {} as Record<string, string>,
  looked: { downloadMb: 228, ready: [] as string[] },
  moments: [] as { id: string; secs: number; score: number }[],
  calls: [] as string[],
  transcribe: async (_id: string, _signal?: AbortSignal): Promise<unknown> => undefined,
  look: async (): Promise<unknown> => ({ failed: [] }),
  shots: { cuts: [] as number[], fades: [] as number[] },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<object>()),
  thumbnails: async () => [],
  assetFrame: async () => "frame.jpg",
  onToolProgress: async () => () => undefined,
  cancelTool: async () => undefined,
  readTranscriptNote: async (_w: string, _s: string, id: string) => fake.notes[id] ?? null,
  lookedAt: async () => fake.looked,
  lookAtFootage: async () => {
    fake.calls.push("look");
    return fake.look();
  },
  findPictures: async (_w: string, _s: string, words: string) => {
    fake.calls.push(`find ${words}`);
    return fake.moments;
  },
  findShots: async () => fake.shots,
}));
vi.mock("@/lib/video/assetTranscript", async (original) => ({
  ...(await original<object>()),
  transcribeAsset: (o: { asset: { id: string }; signal?: AbortSignal }) => {
    fake.calls.push(`hear ${o.asset.id}`);
    return fake.transcribe(o.asset.id, o.signal);
  },
}));

import { MediaBin } from "../MediaBin";
import { QUIET_MS, resetSearchJobsForTests, stopHearing } from "../search/searchJobs";
import { ShotsPopover } from "../search/ShotsPopover";
import { closeShots, openShots } from "../search/shotsPanel";
import { getTranslations, setLanguage } from "@/lib/i18n";
import { TranscriptError } from "@/lib/video/assetTranscript";
import { emptyTimeline, type Asset, type Timeline, type VideoClip } from "@/lib/video/timelineSchema";
import { getPlayhead, getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";

const t = getTranslations("en-US").videoPanel;
const note = (text: string, at = 0) => JSON.stringify({ version: 1, durationMs: 60_000, doneMs: 60_000, words: text.split(" ").map((w, i) => [w, at + i * 500, at + i * 500 + 400]) });
const asset = (id: string, name: string, over: Partial<Asset> = {}): Asset => ({ id, kind: "video", src: `media/${id}.mp4`, name, fps: 30, durationInFrames: 1800, ...over });

async function open(assets: Asset[]): Promise<void> {
  const tl: Timeline = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 900 });
  tl.assets = assets;
  if (assets.some((a) => a.id === "talk")) tl.compositions[0].tracks = [{ id: "1", name: "1", kind: "video", clips: [{ id: "v", type: "video", assetId: "talk", from: 30, durationInFrames: 600, trimStart: 0 }] }] as Timeline["compositions"][0]["tracks"];
  let json = JSON.stringify(tl);
  setTimelineIo({ read: async () => json, write: async (_w, _s, next) => void (json = next), watch: () => () => undefined });
  await openTimeline("/w", "p");
  render(<><MediaBin workspace="/w" slug="p" /><ShotsPopover /></>);
}
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const field = () => screen.getByRole("textbox", { name: t.filterPlaceholder }) as HTMLInputElement;
async function search(words: string): Promise<void> {
  fireEvent.change(field(), { target: { value: words } });
  await pass(300);
}
const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  await setLanguage("en-US");
  Object.assign(fake, { notes: { talk: note("Then we bought the boat without knowing how to row.", 2000) }, looked: { downloadMb: 228, ready: [] }, moments: [], transcribe: async () => undefined, look: async () => ({ failed: [] }), shots: { cuts: [], fades: [] } });
  fake.calls.length = 0;
});
afterEach(() => {
  cleanup();
  closeShots();
  resetSearchJobsForTests();
  resetTimelineStoreForTests();
  vi.useRealTimers();
});

describe("the Media tab's search", () => {
  it("shows where it's said and the files with that name, and a click goes there", async () => {
    await open([asset("talk", "Studio talk.mp4"), asset("trip", "Boat trip.mov")]);
    fireEvent.change(field(), { target: { value: "boat" } });
    // Nothing is searched until the typing stops.
    expect(screen.queryByText(t.searchSaid)).toBeNull();
    await pass(300);
    const said = document.querySelector("[data-said]") as HTMLElement;
    expect(within(said).getByText("boat").tagName).toBe("MARK");
    expect(said.textContent).toContain("Studio talk.mp4 · 0:04");
    expect(document.querySelectorAll("[data-file]")).toHaveLength(1);
    fireEvent.click(said);
    // Where "boat" is said, four words into the sentence.
    expect(getPlayhead()).toBe(150);
    expect(getTimelineState().selection.clipIds).toEqual(["v"]);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field().value).toBe("");
    expect(document.querySelector("[data-said]")).toBeNull();
    expect(fake.calls).toEqual([]);
  });

  it("adds just that piece of a file, and one deleted has no results", async () => {
    fake.notes.trip = note("The boat was painted green.", 10_000);
    await open([asset("talk", "Studio talk.mp4"), asset("trip", "Trip.mov")]);
    await search("painted");
    await act(async () => void fireEvent.click(within(document.querySelector("[data-said]") as HTMLElement).getByRole("button", { name: t.addToTimeline })));
    const clips = () => getTimelineState().timeline!.compositions[0].tracks.flatMap((x) => x.clips) as VideoClip[];
    expect(clips().find((c) => c.assetId === "trip")).toMatchObject({ trimStart: 340, durationInFrames: 41 });
    await act(async () => timelineActions.apply((tl) => ({ ...tl, assets: tl.assets.filter((a) => a.id !== "trip"), compositions: tl.compositions.map((c) => ({ ...c, tracks: c.tracks.map((x) => ({ ...x, clips: x.clips.filter((k) => !("assetId" in k) || k.assetId !== "trip") })) })) })));
    await pass(50);
    expect(document.querySelector("[data-said]")).toBeNull();
    expect(screen.getByText(t.searchNothing)).toBeTruthy();
  });

  it("transcribes only when asked, the files chosen, and shows what is said in them", async () => {
    await open([asset("talk", "Studio talk.mp4"), asset("a", "A.mp4"), asset("b", "B.mp4"), asset("song", "Song.mp3", { kind: "audio" })]);
    await search("carpet");
    expect(screen.getByText(t.searchUnheard.replace("{n}", "2"))).toBeTruthy();
    expect(screen.getByText(new RegExp(t.soundSentNote))).toBeTruthy();
    expect(fake.calls).toEqual([]);
    await click(t.searchChoose);
    expect(screen.getAllByRole("checkbox").map((c) => c.getAttribute("aria-checked"))).toEqual(["true", "true", "false"]);
    fireEvent.click(screen.getByRole("checkbox", { name: /A\.mp4/ }));
    fake.transcribe = async (id) => void (fake.notes[id] = note("Put down a carpet first."));
    await click(t.searchHearOne);
    await pass(50);
    expect(fake.calls).toEqual(["hear b"]);
    expect(document.querySelector("[data-said]")?.textContent).toContain("carpet");
  });

  it("says that the service isn't answering and doesn't offer it again for a while", async () => {
    await open([asset("a", "A.mp4"), asset("b", "B.mp4")]);
    await search("carpet");
    fake.transcribe = () => Promise.reject(new TranscriptError("unavailable", "HTTP 502"));
    const all = t.searchHearAll.replace("{n}", "2");
    await click(all);
    await pass(50);
    expect(fake.calls).toEqual(["hear a"]);
    expect(screen.getByRole("alert").textContent).toBe(t.shortsServiceDown);
    expect(screen.queryByRole("button", { name: all })).toBeNull();
    await pass(QUIET_MS + 100);
    expect(screen.getByRole("button", { name: all })).toBeTruthy();
  });

  it("stops the listening and leaves it as it was", async () => {
    await open([asset("a", "A.mp4")]);
    await search("carpet");
    fake.transcribe = (_id, signal) => new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));
    await click(t.searchHearOne);
    expect(screen.getByRole("progressbar", { name: t.searchHearing.replace("{name}", "A.mp4") })).toBeTruthy();
    await act(async () => stopHearing("/w", "p"));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("searches by picture once the user accepts, and by itself from then on", async () => {
    await open([asset("talk", "Studio talk.mp4")]);
    await search("a boat");
    expect(screen.getByText(new RegExp(t.searchSeenDownload.replace("{n}", "228")))).toBeTruthy();
    expect(fake.calls).toEqual([]);
    fake.look = async () => {
      fake.looked = { downloadMb: 0, ready: ["talk"] };
      return { failed: [] };
    };
    fake.moments = [{ id: "talk", secs: 4, score: 0.3 }];
    await click(t.searchSeenGo);
    await pass(50);
    expect(fake.calls).toEqual(["look", "find a boat"]);
    const tile = document.querySelector("[data-alike]") as HTMLElement;
    expect(tile.textContent).toContain("0:04");
    fireEvent.click(tile);
    expect(getPlayhead()).toBe(150);
    expect(screen.queryByRole("button", { name: t.searchSeenGo })).toBeNull();
    fake.moments = [];
    await search("a whale");
    await pass(1000);
    expect(fake.calls).toEqual(["look", "find a boat", "find a whale"]);
    expect(screen.getByText(t.searchSeenNothing.replace("{words}", "a whale"))).toBeTruthy();
  });

  it("says why it couldn't look, and stays ready to try again", async () => {
    await open([asset("talk", "Studio talk.mp4")]);
    await search("a boat");
    fake.look = () => Promise.reject(new Error("no disk left"));
    await click(t.searchSeenGo);
    await pass(50);
    expect(screen.getByRole("alert").textContent).toContain("no disk left");
    expect(screen.getByRole("button", { name: t.searchSeenGo })).toBeTruthy();
  });
});

describe("Split into shots…", () => {
  const show = async () => {
    await open([asset("talk", "Studio talk.mp4")]);
    await act(async () => openShots("v", 10, 10));
    await pass(50);
  };
  const clips = () => getTimelineState().timeline!.compositions[0].tracks[0].clips.map((c) => c.from);

  it("counts the shots and cuts on them in one undo step", async () => {
    fake.shots = { cuts: [5, 10], fades: [15] };
    await show();
    expect(screen.getByText(t.shotsCount.replace("{n}", "3"))).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: t.shotsFades }));
    await click(t.shotsApply.replace("{n}", "4"));
    expect(clips()).toEqual([30, 180, 330, 480]);
    await act(async () => timelineActions.undo());
    expect(clips()).toEqual([30]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers nothing for a single shot, and counts the fades when there is nothing else", async () => {
    await show();
    expect(screen.getByRole("status").textContent).toBe(t.shotsOne);
    expect(screen.getAllByRole("button", { name: t.shotsClose })).toHaveLength(1);
    expect(screen.queryByRole("switch")).toBeNull();
    fake.shots = { cuts: [], fades: [8] };
    await act(async () => closeShots());
    await act(async () => openShots("v", 10, 10));
    await pass(50);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: t.shotsApply.replace("{n}", "2") })).toBeTruthy();
  });
});
