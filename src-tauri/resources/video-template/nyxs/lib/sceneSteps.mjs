// The footsteps of a composition's directed scenes, as review.mjs's `steps` task collects them: which frames to draw
// (one per directed scene mounts its <Actor>s, which log every landing of the scene, kit3d/footsteps.ts) and what to
// keep of what they logged. Pure.

/** How the steps start in the page's logs (kit3d/footsteps.ts). */
export const STEPS_MARK = "[nyxs-steps]";

/** The scene clips of a composition that play. */
export function sceneClips(comp) {
  return (comp?.tracks ?? [])
    .filter((t) => !t.hidden && t.kind !== "audio")
    .flatMap((t) => (t.clips ?? []).filter((c) => c.type === "scene" && c.durationInFrames > 0))
    .sort((a, b) => a.from - b.from);
}

/**
 * The next frame of `clip` to draw after `frame`, or null when it's done. A scene clip may play several directed
 * scenes one after another (a short's parts): each logs its own start and length, so the next frame is the first one
 * past the scenes that played on `frame`, or a second later where none did. A render mounts only what plays on its
 * frame (no premounting), so each scene's start is the one it has there.
 */
export function nextFrame(clip, frame, lines, fps) {
  const end = clip.from + clip.durationInFrames;
  let next = frame + Math.max(1, Math.round(fps));
  for (const l of lines) {
    const from = l.from ?? l.start;
    if (Number.isFinite(l.length) && frame >= from && frame < from + l.length) next = Math.max(next, from + l.length);
  }
  return next < end ? next : null;
}

/** A logged line of steps, or null when it is cut short or of something else. */
export function readStepsLine(text) {
  const at = text.indexOf(STEPS_MARK);
  if (at < 0) return null;
  try {
    const v = JSON.parse(text.slice(at + STEPS_MARK.length));
    return typeof v?.name === "string" && Array.isArray(v.steps) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The walkers of the scenes: one per figure and world start, with the steps that land while its <Sequence> and one of
 * the scene clips play it (a trimmed scene's steps outside the clip aren't heard). A figure logs again on every frame
 * drawn; a directed cast member logs twice, as its `<Actor>` and as its `Figure`, and the Actor's (a camera for each
 * step) wins.
 */
export function walkersOf(lines, clips, durationInFrames) {
  const playing = (f) => f >= 0 && f < durationInFrames && clips.some((c) => f >= c.from && f < c.from + c.durationInFrames);
  const byKey = new Map();
  for (const line of lines) {
    const key = `${line.name}|${line.start}`;
    const had = byKey.get(key);
    if (had && (had.directed || !line.directed)) continue;
    const from = line.from ?? -Infinity;
    const to = Number.isFinite(line.from) && Number.isFinite(line.length) ? line.from + line.length : Infinity;
    const steps = line.steps.filter((s) => Number.isFinite(s.frame) && s.frame >= from && s.frame < to && playing(s.frame));
    if (steps.length) byKey.set(key, { name: line.name, start: line.start, directed: Boolean(line.directed), steps });
  }
  return [...byKey.values()].map((w) => ({ name: w.name, start: w.start, steps: w.steps })).sort((a, b) => a.steps[0].frame - b.steps[0].frame || a.name.localeCompare(b.name));
}
