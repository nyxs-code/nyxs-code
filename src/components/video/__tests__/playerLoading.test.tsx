// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../playerClient", () => ({ acquirePlayer: async () => ({ url: "http://127.0.0.1:9/" }), releasePlayer: () => {}, resetPlayer: async () => {} }));
vi.mock("@/lib/video/soundSources", () => ({ soundUrls: () => ({}), subscribeSounds: () => () => {}, useClipSounds: () => {} }));

import { getTranslations } from "@/lib/i18n";
import { lightCopyChanged, resetLightCopiesForTests } from "@/lib/video/lightCopies";
import { PLAYER_MESSAGE_SOURCE, type FromPlayerMessage } from "@/lib/video/playerProtocol";
import { closeTimeline, getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo } from "@/lib/video/timelineStore";
import type { Timeline, VideoClip } from "@/lib/video/timelineSchema";
import { playerOf, type VideoTarget } from "@/lib/video/videoControl";
import { LoadingNotice } from "../LoadingNotice";
import { usePlayer } from "../usePlayer";

const t = getTranslations("en-US").videoPanel;
const doc: Timeline = {
  version: 1,
  assets: [{ id: "f", kind: "video", src: "media/f.mp4", name: "f", durationInFrames: 900, fps: 30, width: 7680, height: 4320 }],
  compositions: [{ id: "Main", name: "Main", width: 1080, height: 1920, fps: 30, durationInFrames: 300, background: "#000", markers: [], tracks: [{ id: "v", name: "v", kind: "video", clips: [{ id: "a", type: "video", assetId: "f", from: 0, durationInFrames: 300, trimStart: 0, fit: "cover", focus: { x: 0.5, y: 0.5 } }] }] }],
};
const sent: { type: string }[] = [];
/** The page inside the iframe: what it is told is kept, and it talks as the real one does. */
const page = { postMessage: (m: { type: string }) => void sent.push(m) };

const live = () => playerOf({ kind: "live", workspace: "ws", slug: "p" } as VideoTarget);
const now = () => live().state();

function Player() {
  const { iframeRef, state } = usePlayer("ws", "p");
  return (
    <>
      <iframe title="p" ref={iframeRef} />
      {state.playing && <LoadingNotice comp={doc.compositions[0]} loading={state.loading} />}
    </>
  );
}
const say = (msg: FromPlayerMessage) =>
  act(() => void window.dispatchEvent(new MessageEvent("message", { data: { ...msg, source: PLAYER_MESSAGE_SOURCE }, source: page as unknown as Window })));
const frame = (n: number, playing: boolean) => say({ type: "frame", frame: n, playing });
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const last = (...types: string[]) => sent.filter((m) => types.includes(m.type)).at(-1)?.type;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockReturnValue(page as unknown as Window);
  resetTimelineStoreForTests();
  setTimelineIo({ read: async () => JSON.stringify(doc), write: async () => {}, watch: () => () => {} });
  await openTimeline("ws", "p");
  render(<Player />);
  await pass(10);
  say({ type: "ready", remotionVersion: "4" });
  sent.length = 0;
});
afterEach(() => {
  cleanup();
  void closeTimeline();
  resetLightCopiesForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a video that takes long to start", () => {
  it("stays playing while it loads, and says what it waits for", async () => {
    act(() => live().actions().toggle());
    expect(last("play", "pause", "toggle")).toBe("play");
    // What the page was doing when the press arrived.
    frame(0, false);
    expect(now()).toMatchObject({ playing: true, loading: true });
    expect(screen.queryByRole("status")).toBeNull();
    await pass(500);
    expect(screen.getByRole("status").textContent).toBe(t.playerLoading);
    act(() => lightCopyChanged({ workspace: "ws", slug: "p", assetId: "f", state: "making", progress: 0.42 }));
    expect(screen.getByRole("status").textContent).toBe(`${t.playerLoading} ${t.playerCopyMaking.replace("{percent}", "42")}`);
    frame(1, true);
    expect(now()).toMatchObject({ playing: true, loading: false });
    expect(screen.getByRole("status").textContent).toBe(t.playerCopyMaking.replace("{percent}", "42"));
  });

  it("says when it stops halfway for lack of data, and a press pauses it", async () => {
    act(() => live().actions().play());
    frame(1, true);
    say({ type: "loading", loading: true });
    expect(now()).toMatchObject({ playing: true, loading: true });
    say({ type: "loading", loading: false });
    expect(now().loading).toBe(false);
    act(() => live().actions().toggle());
    expect(last("play", "pause", "toggle")).toBe("pause");
    // One that was on its way doesn't start it again.
    frame(9, true);
    expect(now()).toMatchObject({ playing: false, loading: false });
    frame(9, false);
    expect(now().playing).toBe(false);
  });

  it("follows the page when it stops or starts by itself", () => {
    act(() => live().actions().play());
    frame(1, true);
    frame(2, false);
    expect(now().playing).toBe(false);
    frame(3, true);
    expect(now().playing).toBe(true);
    say({ type: "ended" });
    expect(now()).toMatchObject({ playing: false, loading: false });
  });
});

it("a drag of the picture inside its frame changes that and not the clip's place", () => {
  const clip = () => getTimelineState().timeline!.compositions[0].tracks[0].clips[0] as VideoClip;
  say({ type: "frameDrag", clipId: "a", target: "focus", values: { x: 0.3, y: 0.5 }, done: false });
  say({ type: "frameDrag", clipId: "a", target: "focus", values: { x: 0.2, y: 0.5 }, done: true });
  expect(clip().focus).toEqual({ x: 0.2, y: 0.5 });
  expect(clip().transform).toBeUndefined();
});
