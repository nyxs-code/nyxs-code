import { describe, expect, it } from "vitest";
import { MediaLag } from "../../../../src-tauri/resources/video-template/nyxs/mediaLag";

const media = (over: object) => ({ currentTime: 5, paused: false, muted: false, volume: 1, playbackRate: 1, ...over });
/** A video that shows a frame when told to. */
function video(over: object) {
  let look: VideoFrameRequestCallback | null = null;
  const m = media({ requestVideoFrameCallback: (cb: VideoFrameRequestCallback) => ((look = cb), 1), ...over });
  return { m, show: (mediaTime: number, expectedDisplayTime: number) => look!(0, { mediaTime, expectedDisplayTime } as VideoFrameCallbackMetadata) };
}

describe("how far behind the clock the player's videos are", () => {
  it("goes by the frame on screen, not by the file's own clock", () => {
    const lag = new MediaLag();
    const v = video({ playbackRate: 2 });
    lag.started(150, [v.m]);
    expect(lag.behind(153, 30, 1_000)).toBeNull();
    v.m.currentTime = 9;
    // At 1,200 ms the clock was 400 ms in; the picture, 0.6 s of a file at twice the speed.
    v.show(5.6, 1_200);
    expect(lag.behind(163, 30, 1_233)).toBe(100);
  });

  it("follows what is heard, and in silence what is seen", () => {
    const lag = new MediaLag();
    const v = video({ muted: true });
    const song = media({ currentTime: 0 });
    lag.started(0, [song, v.m]);
    v.show(5.94, 1_000);
    song.currentTime = 0.97;
    expect(lag.behind(30, 30, 1_000)).toBe(30);
    song.muted = true;
    expect(lag.behind(30, 30, 1_000)).toBe(60);
  });

  it("doesn't count a clip that came in later, nor one that waits its turn", () => {
    const lag = new MediaLag();
    const later = video({ muted: true });
    const waiting = media({ paused: true });
    lag.started(0, [waiting, later.m]);
    later.show(5.1, 2_000);
    expect(lag.behind(60, 30, 2_000)).toBe(0);
    lag.started(0, []);
    expect(lag.behind(1, 30, 0)).toBe(0);
  });
});
