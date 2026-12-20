// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recorder = vi.hoisted(() => {
  let state = {} as Record<string, unknown>;
  const listeners = new Set<() => void>();
  return {
    set: (patch: object) => {
      state = { ...state, ...patch };
      listeners.forEach((l) => l());
    },
    get: () => state,
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    startRecording: vi.fn(async () => {}),
    stopRecording: vi.fn(async () => {}),
    cancelRecording: vi.fn(async () => {}),
    recoverRecording: vi.fn(async () => {}),
    openMeter: vi.fn(async () => {}),
    closeMeter: vi.fn(),
    leavePanel: vi.fn(),
    resumePlayer: vi.fn(),
    canRecord: vi.fn((_: string) => true),
  };
});
vi.mock("@/lib/video/recorder", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...recorder,
    getRecorder: recorder.get,
    useRecorder: () => useSyncExternalStore(recorder.subscribe, recorder.get),
    isRecording: () => recorder.get().phase !== "idle",
    liveRecording: () => null,
    dismissRecord: vi.fn(),
    micLevel: () => 0,
    subscribeLevel: () => () => {},
    notePlayerFrame: vi.fn(),
    voicePeaks: () => [],
    PEAKS_PER_SEC: 20,
  };
});
const mic = vi.hoisted(() => ({ allowed: false, openMicSettings: vi.fn() }));
vi.mock("@/lib/micAccess", async (real) => ({ ...(await real<object>()), deviceAllowed: async () => mic.allowed, openMicSettings: mic.openMicSettings }));
vi.mock("@/lib/audioDevices", async (real) => ({ ...(await real<object>()), useAudioDevices: () => ({ devices: [], value: "default", refresh, choose: vi.fn() }) }));
const refresh = async () => {};
const api = vi.hoisted(() => ({ recordingsLeft: vi.fn(), recordDiscard: vi.fn(async () => {}) }));
vi.mock("@/lib/video/videoApi", async (real) => ({ ...(await real<object>()), ...api }));

const press = vi.hoisted(() => ({ real: true }));
vi.mock("@/lib/video/userPress", () => ({ isUserPress: () => press.real }));

import { getTranslations } from "@/lib/i18n";
import { emptyTimeline } from "@/lib/video/timelineSchema";
import { openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import { RecordChip, RecordHost } from "../record/RecordHost";
import { RecordPanel } from "../record/RecordPanel";
import { closeRecordPanel, openRecordPanel, showRecordKind } from "../record/recordPanelState";

const t = getTranslations("en-US").videoRecord;
const IDLE = { phase: "idle", kind: "voice", project: null, compositionId: null, frame: 0, count: 0, since: 0, problem: null, notice: null, placed: null, saved: null, thrown: null, picture: null };
const open = async () => {
  await act(async () => void render(<RecordPanel workspace="ws" slug="p" />));
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  recorder.set(IDLE);
  recorder.canRecord.mockReturnValue(true);
  api.recordingsLeft.mockResolvedValue([]);
  mic.allowed = false;
  press.real = true;
  showRecordKind("voice");
  resetTimelineStoreForTests();
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 900 });
  setTimelineIo({ read: async () => JSON.stringify(tl), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
  timelineActions.setPlayhead(630);
});
afterEach(cleanup);

describe("the recorder's panel", () => {
  it("only records when the user presses, from the playhead and with what they chose", async () => {
    await open();
    expect(recorder.startRecording).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(t.permissionHint);
    fireEvent.click(screen.getByRole("switch", { name: t.silence }));
    expect(screen.getByText(new RegExp(t.headphones.slice(0, 20)))).toBeTruthy();
    // A script's press isn't the user's.
    press.real = false;
    fireEvent.click(button(t.startAt.replace("{time}", "0:21")));
    expect(recorder.startRecording).not.toHaveBeenCalled();
    press.real = true;
    fireEvent.click(button(t.startAt.replace("{time}", "0:21")));
    expect(recorder.startRecording).toHaveBeenCalledWith("voice", { silence: false, countdown: true, mic: true, system: false });
    cleanup();
    await open();
    expect(screen.getByRole("switch", { name: t.silence }).getAttribute("aria-checked")).toBe("false");
  });

  it("lets go of the microphone when it's closed or another tab is opened", async () => {
    await open();
    expect(recorder.openMeter).toHaveBeenCalled();
    cleanup();
    expect(recorder.leavePanel).toHaveBeenCalled();
  });

  it("shows the time with Discard and Stop while recording, and saves when it's closed", async () => {
    recorder.set({ phase: "recording", since: Date.now() - 7_400 });
    vi.useFakeTimers({ now: Date.now(), toFake: ["setInterval", "Date"] });
    await open();
    act(() => void vi.advanceTimersByTime(300));
    expect(screen.getByRole("timer").textContent).toBe("0:07");
    vi.useRealTimers();
    fireEvent.click(button(t.discard));
    expect(recorder.cancelRecording).toHaveBeenCalled();
    fireEvent.click(button(t.stop));
    fireEvent.click(button(t.close));
    expect(recorder.stopRecording).toHaveBeenCalledTimes(2);
  });

  it("offers what a crash left", async () => {
    api.recordingsLeft.mockResolvedValue([{ id: "rec-9", kind: "voice", started: 0, secs: 72 }]);
    await open();
    expect(document.body.textContent).toContain("1:12");
    fireEvent.click(button(t.recover));
    expect(recorder.recoverRecording).toHaveBeenCalledWith("ws", "p", "rec-9", "voice");
    fireEvent.click(button(t.discard));
    expect(api.recordDiscard).toHaveBeenCalledWith("ws", "p", "rec-9");
    expect(screen.queryByText(t.leftTitle)).toBeNull();
  });

  it("says what is wrong, with the way to fix it, and what this system can't do", async () => {
    recorder.set({ problem: { why: "mic-blocked" } });
    await open();
    fireEvent.click(button(t.openSettings));
    expect(mic.openMicSettings).toHaveBeenCalled();
    recorder.canRecord.mockImplementation((k: string) => k !== "screen");
    fireEvent.click(screen.getByRole("tab", { name: t.screen }));
    expect(screen.getByText(t.notHere)).toBeTruthy();
    expect(screen.queryByRole("button", { name: t.chooseAndRecord })).toBeNull();
    // Asked for what it can't do, it opens on the voice.
    act(() => openRecordPanel("screen"));
    expect(screen.getByRole("tab", { name: t.voice }).getAttribute("aria-selected")).toBe("true");
    act(() => closeRecordPanel());
  });
});

describe("the red dot", () => {
  it("is in the header, and over everything when the editor is out of sight", async () => {
    recorder.set({ phase: "recording", since: Date.now() });
    const host = (visible: boolean) => (
      <div data-testid="editor">
        <RecordChip />
        <RecordHost workspace="ws" slug="p" visible={visible} />
      </div>
    );
    const { rerender } = render(host(true));
    expect(screen.getAllByRole("button", { name: t.stop })).toHaveLength(1);
    rerender(host(false));
    const floating = screen.getAllByRole("button", { name: t.stop }).find((b) => !screen.getByTestId("editor").contains(b))!;
    expect(floating.closest("[data-webview-hole]")).not.toBeNull();
    expect(document.body.textContent).toContain(t.recording);
    expect(recorder.stopRecording).not.toHaveBeenCalled();
    rerender(host(true));
    expect(recorder.resumePlayer).toHaveBeenCalled();
  });

  it("goes with the recording, which is saved, when the video is closed or another is opened", () => {
    recorder.set({ phase: "recording", since: Date.now() });
    const { rerender, unmount } = render(<RecordHost workspace="ws" slug="p" visible />);
    expect(recorder.stopRecording).not.toHaveBeenCalled();
    rerender(<RecordHost workspace="ws" slug="other" visible />);
    expect(recorder.stopRecording).toHaveBeenCalledTimes(1);
    unmount();
    expect(recorder.stopRecording).toHaveBeenCalledTimes(2);
    expect(recorder.closeMeter).toHaveBeenCalled();
  });
});
