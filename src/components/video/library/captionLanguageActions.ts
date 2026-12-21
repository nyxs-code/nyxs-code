import { useSyncExternalStore } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { describeError } from "@/lib/ipc";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { compositionPauses } from "@/lib/video/captionAudio";
import type { SubtitleLanguages } from "@/lib/video/captionLanguages";
import { captionTrack, putSubtitles, readSubtitleFile, subtitleFileName, subtitleText, trackPhrases, translateTrack, translatorModel, videoModelName, type PutSubtitles, type SubtitleImport } from "@/lib/video/subtitleActions";
import { SubtitleFileError, type SubtitleFormat } from "@/lib/video/subtitleFile";
import { TranslateError, translationBlocks } from "@/lib/video/subtitleTranslate";
import { getComposition } from "@/lib/video/timelineOps";
import { getTimelineState, timelineActions } from "@/lib/video/timelineStore";
import type { Composition, Timeline } from "@/lib/video/timelineSchema";
import { writeSubtitleFile } from "@/lib/video/videoApi";
import { editProject } from "@/lib/video/videoControl";
import { setLibraryTab } from "./libraryTab";

/** What the Subtitles tab does with files and languages. Its state lives here and not in the tab, so a
 *  translation goes on while the user works in another one. */

export interface PendingImport extends SubtitleImport {
  name: string;
  bytes: Uint8Array;
  /** Phrases that start after the video ends. */
  pastEnd: number;
  /** The captions already there, if any: they are replaced or get this as their second language. */
  trackId: string | null;
}

export interface TranslationJob {
  /** The project and track it is for. */
  key: string;
  language: string;
  done: number;
  total: number;
  stop: () => void;
}

type Note = { kind: "error" | "done"; text: string };

interface State {
  pending: PendingImport | null;
  /** The file's words are being placed on the sound. */
  placing: boolean;
  job: TranslationJob | null;
  note: Note | null;
}

let state: State = { pending: null, placing: false, job: null, note: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useCaptionLanguages = () => useSyncExternalStore(subscribe, () => state);
/** The translation going on in a project, if any. */
export const translationNow = (workspace: string, slug: string): TranslationJob | null => (state.job?.key.startsWith(`${workspace}|${slug}|`) ? state.job : null);
export const clearCaptionNote = () => state.note && set({ note: null });
export const cancelImport = () => set({ pending: null });

const texts = () => getTranslations(getLanguage());
const fail = (text: string) => set({ note: { kind: "error", text } });

interface Open {
  workspace: string;
  slug: string;
  tl: Timeline;
  comp: Composition;
}

function openNow(): Open | null {
  const s = getTimelineState();
  const comp = s.timeline && s.compositionId ? getComposition(s.timeline, s.compositionId) : undefined;
  return s.project && s.timeline && comp ? { ...s.project, tl: s.timeline, comp } : null;
}

const SUBTITLE_FILE = /\.(srt|vtt)$/i;
export const isSubtitleFile = (file: { name: string }) => SUBTITLE_FILE.test(file.name);

/** The subtitle file of what was dropped, when that is all there is. */
export const droppedSubtitles = (files: ArrayLike<File>): File | null => {
  const list = Array.from(files);
  return list.length === 1 && isSubtitleFile(list[0]) ? list[0] : null;
};

const importErrors = (e: unknown): string => {
  const t = texts().videoLibrary;
  if (!(e instanceof SubtitleFileError)) return describeError(e, texts());
  return e.reason === "empty" ? t.subsErrEmpty : e.reason === "too-big" ? t.subsErrBig : t.subsErrFormat;
};

/** Reads a subtitle file. With nothing to ask it goes in at once; else the tab asks first (its letters
 *  may be wrong, or there are captions already). */
export async function importSubtitles(file: File): Promise<void> {
  const open = openNow();
  if (!open) return;
  setLibraryTab("captions");
  set({ note: null, pending: null });
  try {
    if (!isSubtitleFile(file)) throw new SubtitleFileError("not-subtitles", "Not a .srt or .vtt file.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const read = readSubtitleFile(bytes);
    const pending: PendingImport = { ...read, name: file.name, bytes, trackId: captionTrack(open.comp)?.trackId ?? null, pastEnd: pastEnd(read, open.comp) };
    if (read.sure && !pending.trackId) await place(pending, "new");
    else set({ pending });
  } catch (e) {
    fail(importErrors(e));
  }
}

const pastEnd = (read: SubtitleImport, comp: Composition) => read.cues.filter((c) => c.startMs >= (comp.durationInFrames * 1000) / comp.fps).length;

/** Reads the waiting file again in the encoding the user picked. */
export function rereadImport(encoding: string): void {
  const { pending } = state;
  const open = openNow();
  if (!pending || !open) return;
  try {
    const read = readSubtitleFile(pending.bytes, encoding);
    // Still the user's to confirm, with the letters as they are now.
    set({ pending: { ...pending, ...read, sure: false, pastEnd: pastEnd(read, open.comp) }, note: null });
  } catch (e) {
    fail(importErrors(e));
  }
}

export const placeImport = (as: PutSubtitles["as"]) => (state.pending ? place(state.pending, as) : Promise.resolve());

async function place(pending: PendingImport, as: PutSubtitles["as"]): Promise<void> {
  const open = openNow();
  if (!open) return;
  const t = texts().videoLibrary;
  set({ placing: true, note: null });
  try {
    // The second language shows whole phrases, so only the first one needs to know when each word is said.
    const pauses = as === "second" ? [] : await compositionPauses(open.workspace, open.slug, open.tl, open.comp);
    await editProject(open.workspace, open.slug, (tl) => putSubtitles(tl, open.comp.id, pending.cues, { as, trackId: pending.trackId ?? undefined, language: pending.language, name: pending.name.replace(SUBTITLE_FILE, ""), pauses }).timeline);
    const notes = [pending.skipped ? t.subsSkipped.replace("{n}", String(pending.skipped)) : "", pending.pastEnd ? t.subsPastEnd.replace("{n}", String(pending.pastEnd)) : ""].filter(Boolean);
    set({ pending: null, note: notes.length ? { kind: "done", text: notes.join(" ") } : null });
  } catch (e) {
    fail(describeError(e, texts()));
  } finally {
    set({ placing: false });
  }
}

/** Saves the captions as a file where the user says. */
export async function saveSubtitles(projectName: string, which: SubtitleLanguages, format: SubtitleFormat): Promise<void> {
  const open = openNow();
  const track = open && captionTrack(open.comp, getTimelineState().selection.clipIds[0]);
  if (!open || !track) return;
  const t = texts().videoLibrary;
  try {
    const path = await saveDialog({ defaultPath: subtitleFileName(projectName, track, which, format), filters: [{ name: format.toUpperCase(), extensions: [format] }] });
    if (!path) return;
    await writeSubtitleFile(path, subtitleText(open.comp, { which, format, trackId: track.trackId }).text, true);
    set({ note: { kind: "done", text: t.subsSaved.replace("{file}", path.replace(/^.*[\\/]/, "")) } });
  } catch (e) {
    fail(t.subsSaveFailed.replace("{error}", describeError(e, texts())));
  }
}

export const jobKey = (workspace: string, slug: string, compId: string, trackId: string) => `${workspace}|${slug}|${compId}|${trackId}`;

/** What the user is told before translating: the model that will do it, and how much there is. */
export function translationPlan(comp: Composition, trackId: string): { model: string | null; phrases: number; parts: number } {
  const track = captionTrack(comp, comp.tracks.find((t) => t.id === trackId)?.clips.find((c) => c.type === "captions")?.id);
  const phrases = track ? trackPhrases(track, comp.fps) : [];
  return { model: videoModelName(), phrases: phrases.length, parts: translationBlocks(phrases).length };
}

/** Translates a track with the chat's model and adds it as the second language, in one undo step. */
export async function translateCaptions(trackId: string, language: string): Promise<void> {
  const open = openNow();
  if (!open || state.job) return;
  const { workspace, slug, comp } = open;
  const t = texts().videoLibrary;
  const stop = new AbortController();
  const key = jobKey(workspace, slug, comp.id, trackId);
  const job = (done: number, total: number): TranslationJob => ({ key, language, done, total, stop: () => stop.abort() });
  set({ job: job(0, translationPlan(comp, trackId).phrases), note: null });
  // While its project is the open one, the captions as they are now; after that, as they were left.
  let last = comp;
  const compNow = () => {
    const now = openNow();
    if (now?.workspace === workspace && now.slug === slug) last = getComposition(now.tl, comp.id) ?? last;
    return last;
  };
  try {
    const { ask } = await translatorModel();
    const { apply } = await translateTrack({ comp: compNow, trackId, language, ask, signal: stop.signal, onProgress: (done, total) => !stop.signal.aborted && set({ job: job(done, total) }) });
    await editProject(workspace, slug, (tl) => apply(tl, comp.id));
    set({ job: null });
  } catch (e) {
    set({ job: null });
    if (stop.signal.aborted) return;
    const reason = e instanceof TranslateError ? e.reason : "failed";
    fail(reason === "no-model" ? noModelText() : reason === "incomplete" ? t.subsErrIncomplete : t.subsErrTranslate.replace("{error}", describeError(e, texts())));
  }
}

export const noModelText = () => texts().videoLibrary.subsErrNoModel.replace("{place}", `${texts().settings.title} › ${texts().settings.providers}`);

/** An edit of the track from the tab. */
export const editCaptions = (fn: (tl: Timeline, compId: string) => Timeline, coalesce?: string) => timelineActions.apply(fn, { coalesce });
