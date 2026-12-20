// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  measureSound: vi.fn(),
  prepareSounds: vi.fn(),
  cancelTool: vi.fn(async () => {}),
  onToolProgress: vi.fn(),
}));
vi.mock("@/lib/video/videoApi", async (real) => ({ ...(await real<object>()), ...api }));

import { getTranslations, useTranslations } from "@/lib/i18n";
import { originalClip, resetSoundJobsForTests } from "@/lib/video/soundJobs";
import { resetSoundsForTests } from "@/lib/video/soundSources";
import { emptyTimeline, soundKey, type AudioClip, type Timeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions, useTimeline } from "@/lib/video/timelineStore";
import { SoundSection } from "../inspector/SoundSection";

const t = getTranslations("en-US").videoPanel;
const clips = (): AudioClip[] => ["a", "b"].map((id, i) => ({ id, type: "audio", assetId: "v", from: i * 300, durationInFrames: 300, trimStart: i * 300 }));
const clipNow = (id: string) => getTimelineState().timeline!.compositions[0].tracks[0].clips.find((c) => c.id === id) as AudioClip;

function Panel({ id }: { id: string }) {
  const texts = useTranslations().videoPanel;
  const comp = useTimeline()!.compositions[0];
  return <SoundSection clip={comp.tracks[0].clips.find((c) => c.id === id)!} comp={comp} workspace="ws" slug="p" t={texts} />;
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r)); });
let tell: (p: object) => void;
let finishMeasure: (v: object) => void;

beforeEach(async () => {
  vi.clearAllMocks();
  resetTimelineStoreForTests();
  resetSoundsForTests();
  resetSoundJobsForTests();
  api.onToolProgress.mockImplementation(async (cb: (p: object) => void) => {
    tell = cb;
    return () => {};
  });
  api.measureSound.mockImplementation(() => new Promise((r) => { finishMeasure = r; }));
  api.prepareSounds.mockImplementation(async (_w: string, _s: string, doc: Timeline) => {
    const c = doc.compositions[0].tracks[0].clips[0] as AudioClip;
    const key = soundKey(c);
    return key ? { [c.assetId]: { [key]: { path: "/x.m4a", spans: [[0, 60]] } } } : {};
  });
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 600 });
  tl.assets.push({ id: "v", kind: "audio", src: "media/v.wav", name: "v", durationInFrames: 900, fps: 30 });
  tl.compositions[0].tracks = [{ id: "voice", name: "Voice", kind: "audio", clips: clips() }];
  setTimelineIo({ read: async () => JSON.stringify(tl), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
});
afterEach(cleanup);

describe("Improve the sound", () => {
  it("shows how far it is and changes the clip once, at the end", async () => {
    render(<Panel id="a" />);
    expect(screen.getByText(t.soundHint)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: t.soundLevel }));
    await flush();
    const jobId = api.measureSound.mock.calls[0][5];
    act(() => tell({ jobId, stage: "clean", progress: 0.42 }));
    expect(screen.getByRole("status").textContent).toContain(`${t.soundCleaning} 42 %`);
    act(() => tell({ jobId: "another", stage: "mix", progress: 0.9 }));
    expect(screen.getByRole("status").textContent).toContain("42 %");
    expect(clipNow("a").sound).toBeUndefined();
    finishMeasure({ lufs: -22, peakDb: -9, gainDb: 6 });
    await flush();
    expect(clipNow("a").sound).toEqual({ gainDb: 6 });
    expect(screen.getByText(t.soundRaised.replace("{n}", "6"))).toBeTruthy();
    act(() => timelineActions.undo());
    expect(clipNow("a").sound).toBeUndefined();
  });

  it("leaves the clip as it was when cancelled or when it fails", async () => {
    render(<Panel id="a" />);
    const on = () => screen.getByRole("switch", { name: t.soundLevel }).getAttribute("aria-checked");
    fireEvent.click(screen.getByRole("switch", { name: t.soundLevel }));
    await flush();
    // On from the press, though the clip doesn't have it yet.
    expect(on()).toBe("true");
    fireEvent.click(screen.getByText(t.soundCancel));
    expect(api.cancelTool).toHaveBeenCalledTimes(1);
    finishMeasure({ lufs: -22, peakDb: -9, gainDb: 6 });
    await flush();
    expect(clipNow("a").sound).toBeUndefined();
    expect(on()).toBe("false");
    expect(screen.getByText(t.soundHint)).toBeTruthy();

    api.measureSound.mockRejectedValue(new Error("no sound here"));
    fireEvent.click(screen.getByRole("switch", { name: t.soundLevel }));
    await flush();
    expect(screen.getByText(t.soundFailed.replace("{error}", "no sound here"))).toBeTruthy();
    expect(on()).toBe("false");
    expect(clipNow("a").sound).toBeUndefined();
  });

  it("asks before the first download, with its size, and then does what was asked", async () => {
    const working = api.prepareSounds.getMockImplementation()!;
    api.prepareSounds.mockImplementation(async (...args: unknown[]) => {
      if (!args[5]) throw "The voice cleaner isn't on this computer (24 MB to download).";
      return working(...args);
    });
    render(<Panel id="a" />);
    fireEvent.click(screen.getByRole("switch", { name: t.soundClean }));
    await flush();
    expect(screen.getByText(t.soundAskDownload.replace("{n}", "24"))).toBeTruthy();
    fireEvent.click(screen.getByText(t.soundNotNow));
    expect(screen.getByText(t.soundHint)).toBeTruthy();
    expect(clipNow("a").sound).toBeUndefined();

    fireEvent.click(screen.getByRole("switch", { name: t.soundClean }));
    await flush();
    fireEvent.click(screen.getByText(t.soundDownload));
    await flush();
    expect(clipNow("a").sound).toEqual({ clean: 0.85 });
  });

  it("compares with the original, and takes the same to the whole track", async () => {
    render(<Panel id="a" />);
    fireEvent.click(screen.getByRole("switch", { name: t.soundClean }));
    await flush();
    expect(clipNow("a").sound).toEqual({ clean: 0.85 });
    fireEvent.click(screen.getByRole("radio", { name: t.soundBefore }));
    expect(originalClip()).toBe("a");
    fireEvent.click(screen.getByRole("radio", { name: t.soundAfter }));
    expect(originalClip()).toBeNull();
    fireEvent.click(screen.getByText(t.soundApplyTrack.replace("{name}", "Voice")));
    await flush();
    expect(clipNow("b").sound).toEqual({ clean: 0.85 });
    expect(api.measureSound).not.toHaveBeenCalled();
  });

  it("isn't there for a clip with no sound of its own", () => {
    act(() => void timelineActions.updateClip("a", { volume: 0 }));
    const { container } = render(<Panel id="a" />);
    expect(container.textContent).toBe("");
  });
});
