// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ findBeats: vi.fn(), cancelTool: vi.fn(async () => {}), onToolProgress: vi.fn() }));
vi.mock("@/lib/video/videoApi", async (real) => ({ ...(await real<object>()), ...api }));

import { getTranslations } from "@/lib/i18n";
import { resetBeatsForTests } from "@/lib/video/beatStore";
import { emptyTimeline, type Clip, type Timeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions, useTimeline } from "@/lib/video/timelineStore";
import { BeatButton } from "../timeline/BeatButton";

const t = getTranslations("en-US").videoTimeline;
const beats = Array.from({ length: 60 }, (_, i) => i * 0.5);
const SONG = { bpm: 120, meter: 4, beats, places: beats.map((_, i) => i % 4), clear: true, by: "network" };
const clips = () => getTimelineState().timeline!.compositions[0].tracks.flatMap((x) => x.clips);
const clip = (id: string) => clips().find((c) => c.id === id)!;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r)); });
const press = async (name: string) => {
  fireEvent.click(screen.getByText(name));
  await flush();
};

function Bar() {
  return <BeatButton workspace="ws" slug="p" comp={useTimeline()!.compositions[0]} />;
}

async function open(tracks: object[]) {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 600 });
  tl.assets.push({ id: "song", kind: "audio", src: "media/s.mp3", name: "Horizon", durationInFrames: 900, fps: 30 }, { id: "film", kind: "video", src: "media/f.mp4", name: "Film", durationInFrames: 900, fps: 30 });
  tl.compositions[0].tracks = tracks as Timeline["compositions"][number]["tracks"];
  setTimelineIo({ read: async () => JSON.stringify(tl), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
  render(<Bar />);
}
const film = (id: string, from: number, n: number) => ({ id, type: "video", assetId: "film", from, durationInFrames: n, trimStart: 0 }) as Clip;
const VIDEO = { id: "v", name: "Video", kind: "video", clips: [film("a", 0, 100), film("b", 100, 100)] };
const MUSIC = { id: "m", name: "Music", kind: "audio", clips: [{ id: "music-1", type: "audio", assetId: "song", from: 0, durationInFrames: 600, trimStart: 0 }] };

beforeEach(() => {
  vi.clearAllMocks();
  resetTimelineStoreForTests();
  resetBeatsForTests();
  api.onToolProgress.mockResolvedValue(() => {});
});
afterEach(cleanup);

describe("Cut to the beat", () => {
  it("asks for the download first, finds the beats and lays the clips out in one step", async () => {
    api.findBeats.mockImplementation(async (_w: string, _s: string, _a: string, o: { onlyKept?: boolean; download?: boolean }) => {
      if (o.onlyKept) return null;
      if (!o.download) throw "The beat finder isn't on this computer (11 MB to download).";
      return SONG;
    });
    await open([MUSIC, VIDEO]);
    await press(t.beatCut);
    expect(screen.getByText(t.beatAsk.replace("{n}", "11"))).toBeTruthy();
    expect(clip("music-1")).not.toHaveProperty("beats");
    await press(t.beatDownload);
    expect(clip("music-1")).toMatchObject({ beats: {} });
    expect(screen.getByText(t.beatBpm.replace("{n}", "120"))).toBeTruthy();
    // 100 frames are closest to 8 beats of 15; with 4, the montage gets much shorter and says where the picture ends.
    expect(document.body.textContent).toContain(t.beatLength.replace("{to}", "0:08").replace("{from}", "0:07"));
    fireEvent.click(within(screen.getByRole("radiogroup", { name: t.beatEvery })).getByText("4"));
    expect(document.body.textContent).toContain(t.beatLength.replace("{to}", "0:04").replace("{from}", "0:07"));
    expect(screen.getByText(t.beatEnds.replace("{end}", "0:04").replace("{total}", "0:20"))).toBeTruthy();
    await press(t.beatApply.replace("{n}", "2"));
    expect([clip("a"), clip("b")].map((c) => [c.from, c.durationInFrames])).toEqual([[0, 60], [60, 60]]);
    act(() => timelineActions.undo());
    expect([clip("a"), clip("b")].map((c) => [c.from, c.durationInFrames])).toEqual([[0, 100], [100, 100]]);
    expect(clip("music-1")).toMatchObject({ beats: {} });
  });

  it("goes on without the download when the user prefers it", async () => {
    api.findBeats.mockImplementation(async (_w: string, _s: string, _a: string, o: { onlyKept?: boolean; by: string }) => {
      if (o.onlyKept) return null;
      if (o.by === "network") throw "The beat finder isn't on this computer (11 MB to download).";
      return { ...SONG, by: "ear" };
    });
    await open([MUSIC, VIDEO]);
    await press(t.beatCut);
    await press(t.beatWithout);
    expect(screen.getByText(t.beatBpm.replace("{n}", "120"))).toBeTruthy();
  });

  it("changes nothing when there is no clear beat, and says it without a song", async () => {
    api.findBeats.mockResolvedValue({ ...SONG, clear: false });
    await open([MUSIC, VIDEO]);
    await press(t.beatCut);
    expect(screen.getByText(t.beatUnclear)).toBeTruthy();
    expect(screen.queryByText(t.beatApply.replace("{n}", "2"))).toBeNull();
    expect(clip("music-1")).not.toHaveProperty("beats");
    cleanup();
    resetTimelineStoreForTests();
    await open([VIDEO]);
    await press(t.beatCut);
    expect(screen.getByText(t.beatNoSong)).toBeTruthy();
  });

  it("names once what can't follow the clips", async () => {
    api.findBeats.mockResolvedValue(SONG);
    const voice = (id: string, from: number) => ({ id, type: "audio", assetId: "song", from, durationInFrames: 60, trimStart: 0, name: "Voice" });
    await open([MUSIC, { id: "n", name: "Narration", kind: "audio", clips: [voice("x", 70), voice("y", 150)] }, { ...VIDEO, clips: [film("a", 0, 100), film("b", 100, 100), film("c", 200, 100)] }]);
    await press(t.beatCut);
    expect(screen.getByText(t.beatStays.replace("{names}", "Voice (2)"))).toBeTruthy();
  });
});
