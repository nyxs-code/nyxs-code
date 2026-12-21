import { useSyncExternalStore } from "react";
import { describeError } from "@/lib/ipc";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { estimateMinutes, readAssetTranscript, isWhole, assetMs, TranscriptError, transcriptProblem, withLength } from "@/lib/video/assetTranscript";
import type { ReframeAnalysis } from "@/lib/video/reframe";
import type { Moment, ShortLength } from "@/lib/video/shorts";
import { coversMoment, facesOf, findMoments, makeShorts, saveMoments, savedMoments, spokenIn, type Spoken } from "@/lib/video/shortsJob";
import { translatorModel, videoModelName } from "@/lib/video/subtitleActions";
import { isUnreadable } from "@/lib/video/soundFormat";
import { TranslateError } from "@/lib/video/subtitleTranslate";
import { subtitleLanguageName } from "@/lib/video/subtitleLanguages";
import { getTimelineState } from "@/lib/video/timelineStore";
import type { Asset } from "@/lib/video/timelineSchema";
import { editProject } from "@/lib/video/videoControl";
import { runVideoCommandHere } from "@/lib/video/commands";

/** The state of "Make shorts…". It's kept here, by file, and not in the dialog: the work goes on with the
 *  dialog closed, and opening it again shows where it is. */

export type ShortsStep = "setup" | "listening" | "choosing" | "review" | "making";

export interface ShortsSession {
  workspace: string;
  slug: string;
  asset: Asset;
  step: ShortsStep;
  length: ShortLength;
  about: string;
  /** Minutes of transcription left; 0 when the file is known. Null until it's looked up. */
  minutes: number | null;
  moments: Moment[];
  /** Ids of the ones to make. */
  chosen: readonly string[];
  /** The one being looked at. */
  current: string | null;
  spoken: Spoken | null;
  /** Parts done and in all, of the step under way. */
  progress: [number, number] | null;
  error: string | null;
  /** Something to say that isn't a failure ("there are no more"). */
  note: string | null;
}

export type ShortsNotice = { kind: "made"; count: number; first: string; workspace: string; slug: string } | { kind: "found" | "failed"; key: string; text: string; workspace: string; slug: string };

interface State {
  sessions: Readonly<Record<string, ShortsSession>>;
  /** The one the dialog shows. */
  open: string | null;
  notice: ShortsNotice | null;
}

let state: State = { sessions: {}, open: null, notice: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useShorts = () => useSyncExternalStore(subscribe, () => state);

/** What the "Make shorts…" dialog is on, for the agent; empty while it's closed. */
export function shortsOnScreen(): string {
  const s = state.open ? state.sessions[state.open] : undefined;
  if (!s) return "";
  const picked = s.chosen.map((id) => s.moments.findIndex((m) => m.id === id) + 1).filter(Boolean);
  const looking = s.moments.findIndex((m) => m.id === s.current) + 1;
  const list = s.moments.length ? `, ${s.moments.length} proposals (the numbers shorts create takes)${picked.length ? `, ticked: ${picked.join(", ")}` : ""}${looking ? `, looking at ${looking}` : ""}` : "";
  return `The Make shorts dialog is open on ${s.asset.id} ("${s.asset.name}"): ${s.step}, ${s.length} s${s.about ? `, about "${s.about}"` : ""}${list}.`;
}

const stops = new Map<string, AbortController>();
/** Where the faces are in each moment, as they get looked at. */
const faces = new Map<string, ReframeAnalysis>();
const looking = new Map<string, AbortController>();

const keyOf = (workspace: string, slug: string, assetId: string) => `${workspace}|${slug}|${assetId}`;
const patch = (key: string, p: Partial<ShortsSession>) => {
  const was = state.sessions[key];
  if (was) set({ sessions: { ...state.sessions, [key]: { ...was, ...p } } });
};

/** Proposals at a time: enough to choose from, few enough to look at them all. */
const COUNT = 6;

/** Whether a video is long enough to have shorts inside it. One of unknown length is measured on opening. */
export const longEnough = (asset: Asset | undefined): boolean => asset?.kind === "video" && (assetMs(asset) === 0 || assetMs(asset) >= 90_000);

/** Opens the dialog on a video of the project, where it was left. */
export async function openShorts(assetId: string): Promise<void> {
  const { project, timeline } = getTimelineState();
  const asset = timeline?.assets.find((a) => a.id === assetId);
  if (!project || !asset || asset.kind !== "video") return;
  const { workspace, slug } = project;
  const key = keyOf(workspace, slug, assetId);
  set({ open: key, notice: null });
  const was = state.sessions[key];
  if (was && (was.moments.length || stops.has(key))) return;
  set({ sessions: { ...state.sessions, [key]: { workspace, slug, asset, step: "setup", length: "30-60", about: "", minutes: null, moments: [], chosen: [], current: null, spoken: null, progress: null, error: null, note: null } } });
  const measured = await withLength(workspace, slug, asset).catch((e: unknown) => {
    patch(key, { error: problemText(e) });
    return null;
  });
  if (!measured) return;
  const [known, saved] = await Promise.all([readAssetTranscript(workspace, slug, assetId).catch(() => null), savedMoments(workspace, slug, assetId)]);
  if (stops.has(key)) return;
  patch(key, { asset: measured, minutes: isWhole(known) ? 0 : estimateMinutes(assetMs(measured) - (known?.doneMs ?? 0)) });
  if (!saved || !isWhole(known)) return;
  // Proposed another day: the model isn't asked again for what it already said.
  const spoken = await spokenIn({ workspace, slug, asset: measured }).catch(() => null);
  if (spoken && !stops.has(key)) patch(key, { ...saved, spoken, step: "review", chosen: [], current: saved.moments[0].id });
}

export const closeShorts = () => set({ open: null });
export const dismissShortsNotice = () => set({ notice: null });
export const editShorts = (key: string, p: Partial<Pick<ShortsSession, "length" | "about" | "current" | "chosen">>) => patch(key, p);

/** What the user reads for a failure. */
function problemText(e: unknown): string {
  const all = getTranslations(getLanguage());
  const t = all.videoPanel;
  if (isUnreadable(e)) return t.soundCantRead;
  if (e instanceof TranscriptError) {
    if (e.reason === "too-long") return t.shortsTooLong;
    if (e.reason === "no-length") return t.shortsNoLength;
    if (e.reason === "no-audio" || e.reason === "no-speech") return t.shortsNoVoice;
    if (e.reason === "not-signed-in") return t.shortsNotSignedIn;
    if (e.reason === "unavailable") return t.shortsServiceDown;
    return t.shortsListenFailed.replace("{error}", e.message);
  }
  if (e instanceof TranslateError && e.reason === "no-model") return noShortsModel();
  return t.shortsFailed.replace("{error}", describeError(e, all));
}

export function noShortsModel(): string {
  const all = getTranslations(getLanguage());
  return all.videoPanel.shortsNoModel.replace("{place}", `${all.settings.title} › ${all.settings.providers}`);
}

/** The model that will choose, for the note before starting. */
export const shortsModel = videoModelName;

/** Listens to the video and asks for its moments; with `more`, for others. */
export async function searchMoments(key: string, more = false): Promise<void> {
  const s = state.sessions[key];
  if (!s || stops.has(key)) return;
  const { workspace, slug } = s;
  const stop = new AbortController();
  stops.set(key, stop);
  patch(key, { error: null, note: null, progress: null, step: s.spoken ? "choosing" : "listening" });
  let { asset } = s;
  const back = (): ShortsStep => (state.sessions[key].moments.length ? "review" : "setup");
  try {
    asset = await withLength(workspace, slug, asset);
    patch(key, { asset });
    // What can be known before using anything: no session, too long, nobody to ask.
    const known = s.spoken ? null : await readAssetTranscript(workspace, slug, asset.id);
    const problem = s.spoken || isWhole(known) ? null : await transcriptProblem(asset);
    if (problem) throw problem;
    const model = await translatorModel();
    const spoken = s.spoken ?? (await spokenIn({ workspace, slug, asset, signal: stop.signal }));
    patch(key, { spoken, step: "choosing", minutes: 0 });
    const before = more ? state.sessions[key].moments : [];
    const found = await findMoments(spoken, asset, { length: s.length, about: s.about, count: COUNT, known: before, language: subtitleLanguageName(getLanguage(), "en") }, model.ask, {
      signal: stop.signal,
      onProgress: (done, total) => patch(key, { progress: total > 1 ? [done, total] : null }),
    });
    const t = getTranslations(getLanguage()).videoPanel;
    const moments = [...before, ...found];
    if (!found.length) {
      patch(key, { step: back(), progress: null, note: more ? t.shortsNoMore : t.shortsNone });
    } else {
      const chosen = more ? state.sessions[key].chosen : found.slice(0, 3).map((m) => m.id);
      patch(key, { step: "review", progress: null, moments, chosen, current: found[0].id });
      await saveMoments(workspace, slug, asset.id, { moments, length: s.length, about: s.about }).catch(() => undefined);
    }
    if (state.open !== key) set({ notice: { kind: "found", key, workspace, slug, text: found.length ? t.shortsFound.replace("{n}", String(found.length)) : t.shortsNone } });
  } catch (e) {
    // Stopped by the user: what was listened to is kept, and there is nothing to explain.
    const error = stop.signal.aborted ? null : problemText(e);
    const done = error || stop.signal.aborted ? await readAssetTranscript(workspace, slug, asset.id).catch(() => null) : null;
    patch(key, { step: back(), progress: null, error, ...(state.sessions[key].spoken ? {} : { minutes: estimateMinutes(assetMs(asset) - (done?.doneMs ?? 0)) }) });
    if (error && state.open !== key) set({ notice: { kind: "failed", key, workspace, slug, text: error } });
  } finally {
    stops.delete(key);
  }
}

/** The work of the dialog that goes on in a project, also with it closed. */
export const shortsUnderWay = (workspace: string, slug: string): (ShortsSession & { key: string })[] =>
  [...stops.keys()].flatMap((key) => {
    const s = state.sessions[key];
    return s?.workspace === workspace && s.slug === slug ? [{ ...s, key }] : [];
  });
export const stopShorts = (key: string) => stops.get(key)?.abort();

export function toggleMoment(key: string, id: string): void {
  const s = state.sessions[key];
  if (s) patch(key, { chosen: s.chosen.includes(id) ? s.chosen.filter((c) => c !== id) : [...s.chosen, id] });
}

/** Changes a proposal: its title, its ends. */
export function editMoment(key: string, id: string, change: Partial<Pick<Moment, "title" | "startMs" | "endMs">>): void {
  const s = state.sessions[key];
  if (!s) return;
  const moments = s.moments.map((m) => (m.id === id ? { ...m, ...change } : m));
  patch(key, { moments });
  void saveMoments(s.workspace, s.slug, s.asset.id, { moments, length: s.length, about: s.about }).catch(() => undefined);
}

/** Where the face is in a moment, once it has been looked at. */
export const momentFaces = (id: string, m: Pick<Moment, "startMs" | "endMs">): ReframeAnalysis | null => {
  const known = faces.get(id);
  return known && coversMoment(known, m) ? known : null;
};

/** Looks for the face in the moment on screen, so the preview shows the short's own framing. */
export async function lookAtMoment(key: string, m: Moment): Promise<void> {
  const s = state.sessions[key];
  if (!s || momentFaces(m.id, m) || looking.has(m.id)) return;
  // Only the one being looked at: the detector works on one video at a time.
  for (const c of looking.values()) c.abort();
  const stop = new AbortController();
  looking.set(m.id, stop);
  try {
    const found = await facesOf(s.workspace, s.slug, s.asset, m, stop.signal);
    if (found) {
      faces.set(m.id, found);
      set({});
    }
  } catch {
    // Another moment took its place.
  } finally {
    looking.delete(m.id);
  }
}

/** Makes the chosen ones, in one undo step, and says so over the editor. */
export async function createChosen(key: string): Promise<void> {
  const s = state.sessions[key];
  if (!s || !s.spoken || stops.has(key)) return;
  const moments = s.moments.filter((m) => s.chosen.includes(m.id));
  if (!moments.length) return;
  const stop = new AbortController();
  stops.set(key, stop);
  for (const c of looking.values()) c.abort();
  patch(key, { step: "making", error: null, note: null, progress: [0, moments.length] });
  try {
    const made = await makeShorts({
      workspace: s.workspace,
      slug: s.slug,
      asset: s.asset,
      words: s.spoken.words,
      moments,
      known: (m) => faces.get((m as Moment).id),
      signal: stop.signal,
      onProgress: (done, total) => patch(key, { progress: [done, total] }),
    });
    stop.signal.throwIfAborted();
    await editProject(s.workspace, s.slug, made.apply);
    patch(key, { step: "review", progress: null, chosen: [] });
    set({ open: state.open === key ? null : state.open, notice: { kind: "made", count: made.ids.length, first: made.ids[0], workspace: s.workspace, slug: s.slug } });
  } catch (e) {
    patch(key, { step: "review", progress: null, error: stop.signal.aborted ? null : problemText(e) });
  } finally {
    stops.delete(key);
  }
}

/** The notice's button: the first short made, or the moments found. */
export function followShortsNotice(): void {
  const { notice } = state;
  set({ notice: null });
  if (!notice) return;
  if (notice.kind === "made") void runVideoCommandHere("composition.show", { composition_id: notice.first });
  else set({ open: notice.key });
}

/** Test hook: forgets everything. */
export function resetShortsForTests(): void {
  for (const c of [...stops.values(), ...looking.values()]) c.abort();
  stops.clear();
  looking.clear();
  faces.clear();
  set({ sessions: {}, open: null, notice: null });
}
