// How far behind the player's clock its videos and sounds really are. The clock starts at once; a <video>
// takes from 20 to over 100 ms to show its next frame, another time at each start. A voice recorded over
// them goes by what was seen and heard, not by the clock.

/** More than this isn't a slow start: that clip came in later. */
const SLOWEST_MS = 500;
/** With nothing moving by now, nothing on screen is a video. */
const GIVE_UP_MS = 600;

type Played = Pick<HTMLMediaElement, "currentTime" | "paused" | "muted" | "volume" | "playbackRate"> &
  Partial<Pick<HTMLVideoElement, "requestVideoFrameCallback">>;

interface Start {
  /** Where it was, in seconds of its file. */
  secs: number;
  /** The last frame it showed: its time in the file, and when it reached the screen (`performance.now()`). */
  shown: { secs: number; at: number } | null;
}

export class MediaLag {
  private frame = 0;
  private from = new Map<Played, Start>();

  /** The player starts: where each video and sound is then. */
  started(frame: number, media: Iterable<Played> = document.querySelectorAll<HTMLMediaElement>("video, audio")): void {
    this.frame = frame;
    const from = (this.from = new Map([...media].map((m) => [m, { secs: m.currentTime, shown: null } as Start])));
    for (const [m, start] of from) {
      // The file's own `currentTime` runs ahead of the picture, more so without sound.
      const look: VideoFrameRequestCallback = (_now, { mediaTime, expectedDisplayTime }) => {
        if (this.from !== from) return;
        start.shown = { secs: mediaTime, at: expectedDisplayTime };
        m.requestVideoFrameCallback?.(look);
      };
      m.requestVideoFrameCallback?.(look);
    }
  }

  /** The player stopped. */
  stopped(): void {
    this.from = new Map();
  }

  /** Ms they are behind at `frame`, drawn at `now`; 0 with none playing, null while that can't be told yet. */
  behind(frame: number, fps: number, now = performance.now()): number | null {
    const clock = ((frame - this.frame) / fps) * 1000;
    const found: { ms: number; heard: boolean; seen: boolean }[] = [];
    for (const [m, { secs, shown }] of this.from) {
      const at = m.requestVideoFrameCallback ? shown : { secs: m.currentTime, at: now };
      if (m.paused || !at || at.secs <= secs) continue;
      const ms = clock + (at.at - now) - ((at.secs - secs) / (m.playbackRate || 1)) * 1000;
      if (Math.abs(ms) <= SLOWEST_MS) found.push({ ms, heard: !m.muted && m.volume > 0, seen: !!m.requestVideoFrameCallback });
    }
    // What is heard is what a voice follows; in silence, the picture.
    const best = found.find((f) => f.heard && f.seen) ?? found.find((f) => f.heard) ?? found.find((f) => f.seen);
    if (best) return Math.round(best.ms);
    return this.from.size && clock < GIVE_UP_MS ? null : 0;
  }
}
