// When things happened while a voice is recorded over the playing video. The microphone starts before the
// video does, so nothing depends on how long either takes to start: afterwards, the moment each frame was
// on screen and the moment each sample was heard say where the voice goes. All in ms since 1970, the one
// clock the page, the player's frame and the audio thread share.

/** A frame the player was on, and when; `behind`, the ms its videos and sounds were behind it. */
export interface SeenFrame {
  frame: number;
  at: number;
  behind: number;
}

function middle(list: number[]): number {
  return list.sort((a, b) => a - b)[list.length >> 1];
}

/** A block of the microphone: the number of its first sample, and when it came. */
export interface HeardBlock {
  at: number;
  now: number;
}

/** How long a sample takes from the air to the audio thread, past the device's own buffer (its
 *  `latency`): one more block of 10 ms on each side. Measured with a real microphone, December 2026: 17 to
 *  24 ms in all, with a device that says 10. */
const PATH_MS = 10;
const USUAL_LATENCY_MS = 10;

/** When sample 0 was spoken. A block can only come late, so the earliest one is right. */
export function micStart(blocks: readonly HeardBlock[], rate: number, latencySecs: number | undefined): number | null {
  if (!blocks.length) return null;
  const first = Math.min(...blocks.map((b) => b.now - (b.at / rate) * 1000));
  return first - (latencySecs === undefined ? USUAL_LATENCY_MS : latencySecs * 1000) - PATH_MS;
}

/** When the player's clock was on `from`, by the frames that followed it; null until enough of them are known. The
 *  middle one of what each says: the first may stutter. */
export function videoStart(seen: readonly SeenFrame[], from: number, fps: number): number | null {
  const starts = seen.filter((s) => s.frame > from).map((s) => s.at - ((s.frame - from) / fps) * 1000);
  return starts.length < 5 ? null : middle(starts);
}

/** How long after the clock what was seen and heard came. */
export const mediaBehind = (seen: readonly SeenFrame[]): number => (seen.length ? middle(seen.map((s) => s.behind)) : 0);

/** Where a voice goes: the frame of the composition, and the samples heard before it was on screen. */
export function voicePlace(micMs: number, videoMs: number, from: number, rate: number, fps: number): { frame: number; skip: number } {
  const early = ((videoMs - micMs) / 1000) * rate;
  if (early >= 0) return { frame: from, skip: Math.round(early) };
  // The microphone came later than the picture: the voice starts on the next whole frame.
  const frames = Math.ceil((-early / rate) * fps - 1e-6);
  return { frame: from + frames, skip: Math.max(0, Math.round(early + (frames / fps) * rate)) };
}

/** The frame that should be on screen at `now`. */
export const dueFrame = (videoMs: number, from: number, fps: number, now: number): number => from + ((now - videoMs) / 1000) * fps;
