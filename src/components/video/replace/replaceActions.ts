import { useSyncExternalStore } from "react";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { applySounds, improveSounds, isSoundClip, SoundNeedsDownload } from "@/lib/video/clipSound";
import { closeGapAfter, isMediaClip, replaceClips, slowToFill, type MediaClip, type ReplaceNote, type ReplaceOptions } from "@/lib/video/replaceClip";
import { startImprove } from "@/lib/video/soundJobs";
import { rememberSounds, soundDownloadAccepted } from "@/lib/video/soundSources";
import * as ops from "@/lib/video/timelineOps";
import type { Asset, Composition, Timeline, TrackKind } from "@/lib/video/timelineSchema";
import { flushSave, getTimelineState, timelineActions } from "@/lib/video/timelineStore";
import { importMedia } from "@/lib/video/videoApi";

/** What replacing a clip left to decide, shown beside it until the clip changes again. */
export interface ReplaceNotice {
  note: ReplaceNote;
  /** The clip as it was left: once it's another one, what the notice says no longer holds. */
  clip: MediaClip;
  asset: Asset;
}

interface ReplaceUi {
  /** The clip whose new file is being chosen, and where its panel opens. */
  choosing: { clipId: string; x: number; y: number } | null;
  notice: ReplaceNotice | null;
  /** Files on their way into the project from a drop on the timeline or the panel. */
  importing: number;
  error: string | null;
}

const IDLE: ReplaceUi = { choosing: null, notice: null, importing: 0, error: null };
let ui = IDLE;
const listeners = new Set<() => void>();
function set(patch: Partial<ReplaceUi>): void {
  ui = { ...ui, ...patch };
  for (const l of [...listeners]) l();
}
export const useReplaceUi = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => ui,
    () => IDLE,
  );

export const openReplace = (clipId: string, x: number, y: number) => set({ choosing: { clipId, x, y }, error: null });
export const closeReplace = () => set({ choosing: null });
export const dismissReplaceNotice = () => set({ notice: null });
export const dismissImportError = () => set({ error: null });

const current = (): Composition | undefined => {
  const s = getTimelineState();
  return s.timeline?.compositions.find((c) => c.id === s.compositionId);
};

/** The clip "Replace" acts on with the keyboard: the only one selected, when it plays a file. */
export function replaceableSelection(): string | null {
  const comp = current();
  const ids = getTimelineState().selection.clipIds;
  const loc = comp && ids.length === 1 ? ops.locateClip(comp, ids[0]) : null;
  return loc && isMediaClip(loc.clip) && !loc.track.locked ? loc.clip.id : null;
}

const worthTelling = (n: ReplaceNote) => n.missingFrames > 0 || n.shape !== null || n.covers > 0 || n.lost.some((l) => l !== "speed") || n.oldSound.length > 0 || n.oldCaptions;

let steps = 0;

function replaceNow(clipIds: string[], assetId: string, opts: ReplaceOptions = {}, imported?: Asset): ReplaceNote[] {
  let notes: ReplaceNote[] = [];
  const step = `replace:${++steps}`;
  timelineActions.apply(
    (tl, compId) => {
      const r = replaceClips(imported ? ops.addAssetOnce(tl, imported) : tl, compId, clipIds, assetId, opts);
      notes = r.notes;
      return r.timeline;
    },
    { coalesce: step, sticky: true },
  );
  const leveled = notes.filter((n) => n.leveled).map((n) => n.clipId);
  if (leveled.length) void levelAgain(leveled, step);
  return notes;
}

/** Clips at the volume they all share stay there with their new file: it's measured, which takes a
 *  moment, and joins the replacement's undo step unless something else was edited meanwhile. */
async function levelAgain(clipIds: string[], step: string): Promise<void> {
  const { project, compositionId } = getTimelineState();
  const comp = current();
  if (!project || !compositionId || !comp) return;
  const { workspace, slug } = project;
  const clips = comp.tracks.flatMap((t) => t.clips).filter(isSoundClip).filter((c) => clipIds.includes(c.id));
  try {
    // The backend finds the new file in the saved document.
    await flushSave();
    const changes = await improveSounds(workspace, slug, clips, comp.fps, { level: true }, { download: soundDownloadAccepted() });
    const now = getTimelineState().project;
    if (now?.workspace !== workspace || now.slug !== slug) return;
    for (const c of changes) rememberSounds(workspace, slug, c.files);
    const noticed = ui.notice && current() && ops.locateClip(current()!, ui.notice.clip.id)?.clip === ui.notice.clip ? ui.notice : null;
    timelineActions.apply((tl) => applySounds(tl, compositionId, changes), { coalesce: step, sticky: true });
    // The same clip with its volume: what the notice says of it still holds.
    const clip = noticed && ops.locateClip(current()!, noticed.clip.id)?.clip;
    if (noticed && clip && isMediaClip(clip)) set({ notice: { ...noticed, clip } });
  } catch (e) {
    // The sound's own section asks for the download.
    if (e instanceof SoundNeedsDownload) return void startImprove(workspace, slug, compositionId, clips, comp.fps, { level: true });
    const t = getTranslations(getLanguage());
    set({ error: t.videoPanel.soundFailed.replace("{error}", describeError(e, t)) });
  }
}

/** Puts an asset in the place of these clips' files, as one undo step. `imported`: one that came
 *  with the action and joins the project in that same step. */
export function replaceWith(clipIds: string[], assetId: string, imported?: Asset): boolean {
  const notes = replaceNow(clipIds, assetId, {}, imported);
  if (notes.length === 0) return false;
  timelineActions.select(notes.map((n) => n.clipId));
  noticeFor(notes.find((n) => n.clipId === clipIds[0]) ?? notes[0], assetId);
  return true;
}

function noticeFor(note: ReplaceNote, assetId: string): void {
  const comp = current();
  const clip = comp && ops.locateClip(comp, note.clipId)?.clip;
  const asset = getTimelineState().timeline?.assets.find((a) => a.id === assetId);
  set({ notice: clip && isMediaClip(clip) && asset && worthTelling(note) ? { note, clip, asset } : null });
}

/** The notice's buttons. Each is one undo step over the replacement. */
export function fillBySlowing(n: ReplaceNotice): void {
  timelineActions.apply((tl, compId) => slowToFill(tl, compId, n.clip.id, n.note.wantedFrames));
  dismissReplaceNotice();
}
export function closeGap(n: ReplaceNotice): void {
  timelineActions.apply((tl, compId) => closeGapAfter(tl, compId, n.clip.id, n.note.missingFrames));
  dismissReplaceNotice();
}
/** The other way to fit a file of another shape: whole, or filling the frame. */
export function changeFit(n: ReplaceNotice): void {
  timelineActions.updateClip(n.clip.id, { fit: n.note.shape?.fills ? "contain" : "cover" });
  dismissReplaceNotice();
}
export function replaceOldSound(n: ReplaceNotice): void {
  const start = "trimStart" in n.clip ? n.clip.trimStart : 0;
  replaceNow(n.note.oldSound, n.asset.id, { start });
  dismissReplaceNotice();
}

/** Whether the clip can still be slowed to fill the place it had: something may be there now. */
export function canFill(tl: Timeline | null, compId: string | null, n: ReplaceNotice): boolean {
  return !!tl && !!compId && n.note.fillRate !== null && slowToFill(tl, compId, n.clip.id, n.note.wantedFrames) !== tl;
}

/** Brings files in and hands them over, unless the editor moved on to another project meanwhile.
 *  Answers the assets, or null when there was nothing to do with them. */
async function bringIn(paths: () => Promise<string[]>, count: number): Promise<Asset[] | null> {
  const project = getTimelineState().project;
  if (!project) return null;
  set({ importing: ui.importing + count, error: null });
  try {
    const list = await paths();
    if (!list.length) return null;
    const assets = await importMedia(project.workspace, project.slug, list);
    const now = getTimelineState().project;
    return now?.slug === project.slug && now.workspace === project.workspace ? assets : null;
  } catch (e) {
    const t = getTranslations(getLanguage());
    set({ error: t.videoPanel.importFailed.replace("{error}", describeError(e, t)) });
    return null;
  } finally {
    set({ importing: Math.max(0, ui.importing - count) });
  }
}

/** Replaces with a file from the system. One that can't take the clip's place (another kind, or
 *  the clip went away while it was copied) stays in the project's media. */
export async function replaceWithFile(clipIds: string[], paths: () => Promise<string[]>): Promise<void> {
  const assets = await bringIn(paths, 1);
  if (!assets?.length) return;
  if (replaceWith(clipIds, assets[0].id, assets[0])) return;
  timelineActions.apply((tl) => ops.addAssetOnce(tl, assets[0]));
  set({ error: getTranslations(getLanguage()).videoPanel.replaceNotPossible.replace("{name}", assets[0].name) });
}

/** Files from the system dropped on the timeline: onto the track one after another from `frame`,
 *  all in one undo step. */
export async function addFiles(paths: () => Promise<string[]>, count: number, at: { frame: number; trackId: string | null }, trackName: (kind: TrackKind) => string): Promise<void> {
  const assets = await bringIn(paths, count);
  const compId = getTimelineState().compositionId;
  if (!assets?.length || !compId) return;
  const placed: string[] = [];
  timelineActions.apply((tl, id) => {
    let doc = tl;
    let frame = at.frame;
    let track = at.trackId;
    for (const asset of assets) {
      doc = ops.addAssetOnce(doc, asset);
      const comp = ops.getComposition(doc, id);
      const clip = comp && ops.clipFromAsset(asset, comp, frame);
      if (!clip) continue;
      const r = ops.placeClip(doc, id, clip, track, trackName(asset.kind === "audio" ? "audio" : "video"));
      if (!r.clipId) continue;
      doc = r.timeline;
      placed.push(r.clipId);
      const landed = ops.locateClip(ops.getComposition(doc, id)!, r.clipId)!;
      frame = ops.clipEnd(landed.clip);
      // The ones after it follow it, also when it needed a track of its own.
      if (landed.clip.type !== "audio") track = landed.track.id;
    }
    return doc;
  });
  if (placed.length) timelineActions.select(placed);
}

/** Test hook. */
export function resetReplaceUiForTests(): void {
  ui = IDLE;
}
