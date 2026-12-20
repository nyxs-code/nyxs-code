// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Loud } from "../recordCapture";

const api = vi.hoisted(() => ({
  recordStart: vi.fn(),
  recordWrite: vi.fn(),
  recordNote: vi.fn(),
  recordFinish: vi.fn(),
  recordDiscard: vi.fn(),
  readTimeline: vi.fn(),
  writeTimeline: vi.fn(),
}));
vi.mock("@/lib/video/videoApi", async (real) => ({ ...(await real<object>()), ...api }));
vi.mock("@/lib/audioDevices", () => ({ chosenDeviceId: async () => undefined }));
const capture = vi.hoisted(() => ({ captureVoice: vi.fn(), captureVideo: vi.fn(), canRecordVideo: () => true }));
vi.mock("@/lib/video/recordCapture", async (real) => ({ ...(await real<object>()), ...capture }));

import { openMic } from "@/lib/micAccess";
import { EDITOR_COMMANDS, type CommandEnv } from "../commands";
import * as rec from "../recorder";
import { emptyTimeline, type Timeline } from "../timelineSchema";
import { closeTimeline, getPlayhead, getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "../timelineStore";
import { registerEditorShell, registerLivePlayer, type EditorShell, type LivePlayer } from "../videoControl";

const RATE = 48_000;
const OPTS = { silence: true, countdown: false, mic: true, system: false };

/** The microphone: 100 ms blocks for as long as the clock runs. */
let mic: { onSamples: ((s: Float32Array) => void) | null; onLoud: (l: Loud) => void; clock: { at: number; now: number }[]; at: number; stopped: boolean } | null;
let timer: ReturnType<typeof setInterval>;
const getUserMedia = vi.fn();
const stream = () => {
  const track = { readyState: "live", stop() { this.readyState = "ended"; }, addEventListener: vi.fn() };
  return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
};

let shown = true;
/** The player: it starts 180 ms after it is told to, and draws a frame every 1/30 s. */
const player = {
  ready: true, playing: false, loop: true, rate: 2, muted: false, volume: 1, zoom: "fit" as const, safeAreas: false, grid: false,
  sceneError: null, sceneIssues: [], startError: null, timedOut: false, url: null,
  frame: 0, calls: [] as string[], startsAt: 0, from: 0,
};
let drawing: ReturnType<typeof setInterval> | undefined;
const actions = {
  play: () => {
    player.calls.push("play");
    player.startsAt = Date.now() + 180;
    player.from = player.frame;
    clearInterval(drawing);
    drawing = setInterval(() => {
      if (Date.now() < player.startsAt) return;
      player.playing = true;
      player.frame = Math.min(599, player.from + Math.floor(((Date.now() - player.startsAt) / 1000) * 30));
      timelineActions.setPlayhead(player.frame);
      rec.notePlayerFrame(player.frame, true, Date.now());
    }, 10);
  },
  pause: () => {
    clearInterval(drawing);
    player.calls.push("pause");
    player.playing = false;
    rec.notePlayerFrame(player.frame, false, Date.now());
  },
  seek: (f: number) => {
    player.calls.push(`seek ${f}`);
    player.frame = f;
    if (player.playing) Object.assign(player, { from: f, startsAt: Date.now() });
  },
  setRate: (r: number) => void (player.rate = r),
  setLoop: (l: boolean) => void (player.loop = l),
  setMuted: (m: boolean) => void (player.muted = m),
};

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Without a countdown it only waits for the picture to be on its frame. */
const start = (opts = OPTS) => Promise.all([rec.startRecording("voice", opts), wait(200)]);
const clips = () => getTimelineState().timeline!.compositions[0].tracks.flatMap((t) => t.clips);
let written: number;

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.clearAllMocks();
  rec.resetRecorderForTests();
  resetTimelineStoreForTests();
  mic = null;
  shown = true;
  written = 0;
  Object.assign(player, { ready: true, playing: false, loop: true, rate: 2, muted: false, frame: 0, calls: [] });
  vi.stubGlobal("AudioWorkletNode", class {});
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  getUserMedia.mockImplementation(async () => stream());
  capture.captureVoice.mockImplementation(async (s: MediaStream, onSamples, onLoud) => {
    const mine = { onSamples, onLoud, clock: [] as { at: number; now: number }[], at: 0, stopped: false };
    mic = mine;
    timer = setInterval(() => {
      mine.clock.push({ at: mine.at, now: Date.now() - 100 });
      mine.at += RATE / 10;
      mine.onSamples?.(new Float32Array(RATE / 10).fill(0.25));
      mine.onLoud({ peak: 0.25, secs: 0.1 });
    }, 100);
    return {
      rate: RATE, clock: mine.clock, latency: 0.01,
      stop: async () => {
        clearInterval(timer);
        mine.stopped = true;
        s.getTracks().forEach((t) => t.stop());
      },
    };
  });
  let info: object;
  api.recordStart.mockImplementation(async (_w, _s, i) => {
    info = i;
    return "rec-1";
  });
  api.recordWrite.mockImplementation(async (_w, _s, _id, bytes: Uint8Array) => {
    written += bytes.length;
    return "fine";
  });
  api.recordNote.mockImplementation(async (_w, _s, _id, frame: number, skip: number) => void Object.assign(info, { frame, skip }));
  api.recordFinish.mockImplementation(async () => ({ info, asset: { id: "asset-1", kind: "audio", src: "media/voice.m4a", name: "voice", durationInFrames: 90, fps: 30 } }));
  api.recordDiscard.mockResolvedValue(undefined);

  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 600 });
  setTimelineIo({ read: async () => JSON.stringify(tl), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
  timelineActions.setPlayhead(60);
  player.frame = 60;
  registerLivePlayer({ workspace: "ws", slug: "p", state: () => player, actions: () => actions } as unknown as LivePlayer);
  registerEditorShell({ workspace: "ws", slug: "p", visible: () => shown } as unknown as EditorShell);
});
afterEach(() => {
  clearInterval(timer);
  clearInterval(drawing);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("recording a voice", () => {
  it("places it where it was said, whatever the microphone and the player took to start", async () => {
    const started = rec.startRecording("voice", { ...OPTS, countdown: true });
    await wait(50);
    expect(rec.getRecorder()).toMatchObject({ phase: "counting", count: 3, frame: 60 });
    expect(player).toMatchObject({ rate: 1, loop: false, muted: true });
    await wait(3000);
    await started;
    expect(rec.getRecorder().phase).toBe("recording");
    await wait(5000);
    await Promise.all([rec.stopRecording(), wait(1500)]);
    // The microphone came first, then 3 s of countdown and 0.18 until the picture moved.
    const [, , , frame, skip] = api.recordNote.mock.calls.at(-1)!;
    expect(frame).toBe(60);
    // 20 ms of the device's way.
    expect(Math.abs(skip / RATE - 3.2)).toBeLessThan(0.04);
    expect(written).toBeGreaterThan(8 * RATE * 2 * 0.95);
    expect(clips().map((c) => [c.from, c.name])).toEqual([[60, "Voice"]]);
    expect(getTimelineState().selection.clipIds).toEqual([clips()[0].id]);
    // As it was before, and back at the start to hear it.
    expect(player).toMatchObject({ rate: 2, loop: true, muted: false, playing: false });
    expect(getPlayhead()).toBe(60);
    expect(mic!.stopped).toBe(true);
    timelineActions.undo();
    expect(clips()).toEqual([]);
  });

  it("ends when the user pauses, but goes on past the end of the video and out of sight", async () => {
    await start();
    await wait(3000);
    shown = false;
    actions.pause();
    await wait(2000);
    expect(rec.getRecorder().phase).toBe("recording");
    shown = true;
    rec.resumePlayer();
    // Where the voice is by now.
    expect(player.calls.at(-1)).toBe("play");
    expect(Math.abs(player.frame - (60 + 4.82 * 30))).toBeLessThan(3);
    await wait(1000);
    actions.pause();
    await wait(1500);
    expect(rec.getRecorder().phase).toBe("idle");
    expect(clips()).toHaveLength(1);

    timelineActions.setPlayhead(560);
    player.frame = 560;
    await start();
    await wait(1400);
    actions.pause();
    await wait(2000);
    expect(rec.getRecorder().phase).toBe("recording");
    await Promise.all([rec.cancelRecording(), wait(100)]);
  });

  it("puts the picture back where the voice is when it falls behind", async () => {
    await start();
    await wait(3000);
    player.calls = [];
    player.startsAt += 600;
    await wait(100);
    expect(player.calls).toHaveLength(1);
    expect(player.calls[0]).toMatch(/^seek 14\d$/);
  });

  it("saves and lets go of the microphone when dictation wants it, and doesn't start over it", async () => {
    await start();
    await wait(2000);
    const dictation = await openMic();
    await wait(1500);
    expect(mic!.stopped).toBe(true);
    expect(rec.getRecorder()).toMatchObject({ phase: "idle", notice: "mic-wanted" });
    expect(clips()).toHaveLength(1);
    await start();
    expect(rec.getRecorder()).toMatchObject({ phase: "idle", problem: { why: "busy" } });
    dictation.getTracks().forEach((t) => t.stop());
    await start();
    expect(rec.getRecorder().phase).toBe("recording");
    await Promise.all([rec.cancelRecording(), wait(100)]);
  });

  it("stops and saves before the disk is full, and warns first", async () => {
    await start();
    api.recordWrite.mockResolvedValueOnce("low");
    await wait(1200);
    expect(rec.getRecorder()).toMatchObject({ phase: "recording", notice: "low" });
    api.recordWrite.mockResolvedValue("full");
    await wait(3000);
    expect(rec.getRecorder()).toMatchObject({ phase: "idle", notice: "full" });
    expect(clips()).toHaveLength(1);
  });

  it("says why it can't start, and leaves nothing open", async () => {
    api.recordStart.mockRejectedValue("DISK_FULL");
    await start();
    expect(rec.getRecorder()).toMatchObject({ phase: "idle", problem: { why: "disk-full" } });
    expect(mic!.stopped).toBe(true);
    getUserMedia.mockRejectedValue(Object.assign(new Error("no"), { name: "NotFoundError" }));
    await start();
    expect(rec.getRecorder()).toMatchObject({ phase: "idle", problem: { why: "no-mic" } });
  });

  it("keeps a discarded one until the next, and nothing of one cancelled while counting", async () => {
    await start();
    await wait(2500);
    await Promise.all([rec.cancelRecording(), wait(100)]);
    expect(clips()).toEqual([]);
    expect(rec.getRecorder().thrown).toMatchObject({ id: "rec-1", kind: "voice" });
    expect(api.recordDiscard).not.toHaveBeenCalled();
    await rec.recoverRecording("ws", "p", "rec-1", "voice");
    expect(clips()).toHaveLength(1);
    const starting = rec.startRecording("voice", { ...OPTS, countdown: true });
    await wait(1100);
    await Promise.all([rec.cancelRecording(), starting, wait(1500)]);
    expect(api.recordDiscard).toHaveBeenCalledWith("ws", "p", "rec-1");
    expect(rec.getRecorder()).toMatchObject({ phase: "idle", thrown: null });
    expect(clips()).toHaveLength(1);
  });

  it("saves into the project also when it was closed meanwhile", async () => {
    await start();
    await wait(2000);
    api.readTimeline.mockResolvedValue(JSON.stringify(emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 600 })));
    const ending = rec.stopRecording();
    await closeTimeline();
    await wait(1500);
    await ending;
    const saved = JSON.parse(api.writeTimeline.mock.calls[0][2] as string) as Timeline;
    expect(saved.compositions[0].tracks.flatMap((t) => t.clips.map((c) => c.from))).toEqual([60]);
    expect(saved.assets.map((a) => a.name)).toEqual(["Voice"]);
  });
});

describe("the agent", () => {
  it("only opens the panel: no device is opened and nothing is recorded", async () => {
    const shell = { workspace: "ws", slug: "p", visible: () => true, panels: () => ({ bin: true, inspector: true }), togglePanel: vi.fn() };
    const command = EDITOR_COMMANDS.find((c) => c.id === "record.open")!;
    const run = (input: Record<string, unknown>) => command.run!({ input, shell, ctx: {}, host: {} } as unknown as CommandEnv);
    expect(await run({ kind: "camera" })).toMatch(/Nothing is being recorded/);
    await expect(run({ kind: "website" })).rejects.toThrow(/voice, screen or camera/);
    await wait(1000);
    expect(rec.getRecorder().phase).toBe("idle");
    expect(getUserMedia).not.toHaveBeenCalled();
  });
});

describe("recording the camera", () => {
  it("goes to the media, with nothing new on the timeline, and ends if the camera does", async () => {
    let end: (e?: string) => void = () => {};
    const stop = vi.fn(async () => {});
    capture.captureVideo.mockReturnValue({ format: "mp4", free: vi.fn(), stop, start: (onPiece: (b: Blob) => void, onEnd: typeof end) => { end = onEnd; onPiece(Object.assign(new Blob(["x"]), { arrayBuffer: async () => new ArrayBuffer(1) })); } });
    api.recordFinish.mockResolvedValue({ info: { kind: "camera" }, asset: { id: "cam", kind: "video", src: "media/camera.mp4", name: "camera", durationInFrames: 90, fps: 30, width: 1920, height: 1080 } });
    await rec.startRecording("camera", { ...OPTS, mic: false });
    expect(rec.getRecorder()).toMatchObject({ phase: "recording", problem: null });
    expect(rec.getRecorder().picture).not.toBeNull();
    await wait(1000);
    end();
    await wait(100);
    expect(stop).toHaveBeenCalled();
    expect(rec.getRecorder()).toMatchObject({ phase: "idle", notice: "device-gone", picture: null, saved: { asset: { name: "Camera" } } });
    expect(getTimelineState().timeline!.assets.map((a) => a.name)).toEqual(["Camera"]);
    expect(clips()).toEqual([]);
  });
});
