// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let found: Record<string, string> = {};
const asked: string[][] = [];
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  unreadableSounds: async (_w: string, _s: string, ids: string[]) => {
    asked.push(ids);
    return Object.fromEntries(ids.filter((id) => found[id]).map((id) => [id, found[id]]));
  },
}));
vi.mock("../timeline/mediaCache", () => ({ useImageThumbnail: () => undefined, useWaveform: () => [0.5, 0.6], useFrames: () => new Map() }));

import { getTranslations, setLanguage } from "@/lib/i18n";
import { isUnreadable, resetSoundFormatsForTests, silentIn, soundTrouble } from "@/lib/video/soundFormat";
import type { Asset, Clip, Timeline } from "@/lib/video/timelineSchema";
import { openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import { SoundSection } from "../inspector/SoundSection";
import { RenderDialog } from "../render/RenderDialog";
import { SilentNotice } from "../SilentNotice";
import { TimelineClip, type TimelineClipProps } from "../timeline/TimelineClip";

const tr = getTranslations("en-US");
const t = tr.videoPanel;
const asset = (id: string, kind: "video" | "audio"): Asset => ({ id, kind, src: `media/${id}`, name: `${id}.mkv`, durationInFrames: 300, fps: 30 });
const clip = (id: string, assetId: string, type: "video" | "audio", extra: object = {}): Clip => ({ id, type, assetId, from: 0, durationInFrames: 300, trimStart: 0, ...extra }) as Clip;
const doc: Timeline = {
  version: 1,
  assets: [asset("movie", "video"), asset("voice", "audio"), asset("fine", "video")],
  compositions: [
    {
      id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 300, background: "#000", markers: [],
      tracks: [
        { id: "t1", name: "V", kind: "video", clips: [clip("a", "movie", "video")] },
        { id: "t2", name: "A", kind: "audio", clips: [clip("b", "voice", "audio")] },
        { id: "t3", name: "Off", kind: "video", muted: true, clips: [clip("c", "fine", "video")] },
      ],
    },
  ],
};
const comp = doc.compositions[0];

beforeEach(() => {
  setLanguage("en-US");
  localStorage.clear();
  asked.length = 0;
  found = { movie: "E-AC-3" };
  setTimelineIo({ read: async () => JSON.stringify(doc), write: async () => {}, watch: () => () => {} });
});
afterEach(() => {
  cleanup();
  resetSoundFormatsForTests();
  resetTimelineStoreForTests();
  setTimelineIo();
});

const open = async () => {
  await openTimeline("ws", "p");
  const view = render(<SilentNotice workspace="ws" slug="p" />);
  await act(async () => {});
  return view;
};
const strip = (c: Clip): TimelineClipProps =>
  ({ clip: c, asset: doc.assets.find((a) => "assetId" in c && a.id === c.assetId), project: { workspace: "ws", slug: "p" }, fps: 30, zoom: 2, height: 60, selected: false, locked: false, dimmed: false, viewLeft: 0, viewRight: 900, typeLabel: "", transitionNames: {}, onPointerDown() {}, onContextMenu() {} }) as unknown as TimelineClipProps;

describe("a file whose sound can't be read", () => {
  it("is told once, in plain words, and another one is told when it comes", async () => {
    const { unmount } = await open();
    expect(screen.getByRole("status").textContent).toContain(t.soundUnreadableOne.replace("{name}", "movie.mkv"));
    fireEvent.click(screen.getByRole("button", { name: t.dismiss }));
    expect(screen.queryByRole("status")).toBeNull();
    unmount();
    resetTimelineStoreForTests();
    await open();
    expect(screen.queryByRole("status")).toBeNull();

    found.voice = "ALAC";
    await act(async () => void timelineActions.apply((tl) => ({ ...tl, assets: [...tl.assets, asset("new", "video")] })));
    expect(screen.getByRole("status").textContent).toContain("voice.mkv");
    expect(screen.getByRole("status").textContent).not.toContain("movie.mkv");
  });

  it("says so on its clip, without a wave, and leaves the others as they are", async () => {
    found = { voice: "ALAC" };
    await open();
    const { container, rerender } = render(<TimelineClip {...strip(clip("b", "voice", "audio"))} />);
    expect(container.querySelector("path[d^=M]")?.closest("svg[aria-hidden]")?.querySelector("path[stroke-width='1.6']") ?? null).toBeNull();
    expect(screen.getByRole("img", { name: t.soundCantRead })).toBeTruthy();
    rerender(<TimelineClip {...strip(clip("a", "movie", "video"))} />);
    expect(screen.queryByRole("img", { name: t.soundCantRead })).toBeNull();
  });

  it("has an explanation where its sound would be improved", async () => {
    await open();
    render(<SoundSection clip={clip("a", "movie", "video")} comp={comp} workspace="ws" slug="p" t={t} />);
    expect(screen.getByText(new RegExp(t.soundCantRead.replace(/[.]/g, "\\.")))).toBeTruthy();
    expect(screen.queryByText(t.soundClean)).toBeNull();
  });

  it("is told before exporting, only when it would be heard", async () => {
    await open();
    const dialog = (c: typeof comp) => <RenderDialog open onClose={() => {}} workspace="ws" slug="p" comp={c} inPoint={null} outPoint={null} onStarted={() => {}} />;
    const { rerender } = render(dialog(comp));
    await act(async () => {});
    const said = () => screen.queryAllByRole("status").filter((s) => s.closest("[role=dialog]"));
    expect(said().map((s) => s.textContent)).toEqual([t.soundUnreadableOne.replace("{name}", "movie.mkv")]);
    rerender(dialog({ ...comp, tracks: comp.tracks.map((tk) => ({ ...tk, muted: true })) }));
    expect(said()).toEqual([]);
  });
});

describe("the error of one of them", () => {
  const error = new Error('The sound of "movie.mkv" is in a format Nyxs can\'t read (E-AC-3), so it plays and exports without sound.');
  it("is told from any other failure with a sound", () => {
    expect(soundTrouble(error, tr)).toBe(t.soundCantRead);
    expect(soundTrouble(new Error(`Couldn't read the sound: ${error.message}`), tr)).toBe(t.soundCantRead);
    // A damaged or missing file keeps its own.
    for (const other of ["ffmpeg couldn't read the audio of movie.mkv: Invalid data", "No such file"]) {
      expect(isUnreadable(new Error(other))).toBe(false);
      expect(soundTrouble(new Error(other), tr)).toContain(other);
    }
  });
  it("counts only what a composition would be heard from", () => {
    const all = { movie: "DTS", voice: "ALAC", fine: "MP2" };
    expect(silentIn(comp, doc, all).map((a) => a.id)).toEqual(["movie", "voice"]);
    expect(silentIn({ ...comp, tracks: [{ ...comp.tracks[0], clips: [clip("a", "movie", "video", { volume: 0 })] }] }, doc, all)).toEqual([]);
  });
});
