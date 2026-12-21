import { useSyncExternalStore } from "react";
import { describeError } from "@/lib/ipc";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { stopTranscription, transcribeAsset, TranscriptError } from "@/lib/video/assetTranscript";
import { alike, EyesNeedDownload, look } from "@/lib/video/pictureSearch";
import type { Asset } from "@/lib/video/timelineSchema";
import { IN_LINE, JobCancelled } from "@/lib/video/toolJob";
import { lookedAt, type PictureMoment } from "@/lib/video/videoApi";

/** The slow work behind the Media tab's search: listening to the files nobody transcribed and looking at
 *  their pictures. It's kept here, by project, and not in the panel: it goes on while the user edits, and
 *  another tab of the library doesn't stop it. */

export interface Hearing {
  /** The files to listen to, and which one it's at. */
  ids: readonly string[];
  at: number;
}

export interface Looking {
  /** "line", "playing" and "memory": it waits for another job, for the player to stop, or for memory. */
  stage: "start" | "download" | "look" | "line" | "playing" | "memory";
  progress: number;
}

/** What the last search by picture found. `sources` are the files as they were: a replaced one is gone. */
export interface Alike {
  words: string;
  moments: readonly PictureMoment[];
  sources: Readonly<Record<string, string>>;
}

export interface SearchJobs {
  hearing: Hearing | null;
  hearError: string | null;
  /** The service isn't answering: until then it isn't offered again. */
  quietUntil: number;
  /** Grows when a file was listened to, for whoever reads the transcripts. */
  heard: number;
  looking: Looking | null;
  lookError: string | null;
  /** Null until it's asked. */
  looked: { downloadMb: number; ready: readonly string[] } | null;
  /** Files that couldn't be looked at: not asked for again. */
  unreadable: readonly string[];
  /** Words being looked for among the pictures. */
  finding: string | null;
  alike: Alike | null;
  /** The user searched by picture: the next searches do it too, once everything was looked at. */
  byPicture: boolean;
}

const IDLE: SearchJobs = { hearing: null, hearError: null, quietUntil: 0, heard: 0, looking: null, lookError: null, looked: null, unreadable: [], finding: null, alike: null, byPicture: false };
/** How long the service is left alone after it didn't answer. */
export const QUIET_MS = 5 * 60_000;

interface Project {
  jobs: SearchJobs;
  hear?: AbortController;
  look?: AbortController;
  find?: AbortController;
  /** What the search field says now: looking can take minutes, and the words may change meanwhile. */
  words: string;
}

const projects = new Map<string, Project>();
const listeners = new Set<() => void>();
function projectOf(workspace: string, slug: string): Project {
  const key = `${workspace}\n${slug}`;
  const p = projects.get(key) ?? { jobs: IDLE, words: "" };
  projects.set(key, p);
  return p;
}
const patch = (p: Project, change: Partial<SearchJobs>) => {
  p.jobs = { ...p.jobs, ...change };
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const searchJobsNow = (workspace: string, slug: string): SearchJobs => projectOf(workspace, slug).jobs;
export const useSearchJobs = (workspace: string, slug: string): SearchJobs => useSyncExternalStore(subscribe, () => projectOf(workspace, slug).jobs, () => IDLE);

const texts = () => getTranslations(getLanguage());

// Listening

/** Why a file wasn't transcribed, when the user has to know, and whether the others would fail the same way. */
function hearProblem(e: unknown, asset: Asset): { text: string | null; stop: boolean; down?: boolean } {
  const t = texts();
  const reason = e instanceof TranscriptError ? e.reason : "failed";
  if (reason === "unavailable") return { text: t.videoPanel.shortsServiceDown, stop: true, down: true };
  if (reason === "not-signed-in") return { text: t.videoPanel.shortsNotSignedIn, stop: true };
  // It's known from now on as a file where nobody speaks.
  if (reason === "no-audio" || reason === "no-speech") return { text: null, stop: false };
  return { text: t.videoPanel.searchHearFailed.replace("{name}", asset.name).replace("{error}", describeError(e, t)), stop: false };
}

/** Transcribes these files one after another. What was listened to stays, whatever happens after. */
export async function hear(workspace: string, slug: string, assets: readonly Asset[]): Promise<void> {
  const p = projectOf(workspace, slug);
  if (p.jobs.hearing || !assets.length) return;
  const abort = new AbortController();
  p.hear = abort;
  const ids = assets.map((a) => a.id);
  let problem: ReturnType<typeof hearProblem> | null = null;
  for (const [at, asset] of assets.entries()) {
    patch(p, { hearing: { ids, at }, hearError: null });
    try {
      await transcribeAsset({ workspace, slug, asset, signal: abort.signal });
    } catch (e) {
      if (abort.signal.aborted || (e instanceof Error && e.name === "AbortError")) break;
      const now = hearProblem(e, asset);
      if (now.text) problem = now;
      if (now.stop) break;
    }
    patch(p, { heard: p.jobs.heard + 1 });
  }
  patch(p, { hearing: null, hearError: problem?.text ?? null, heard: p.jobs.heard + 1, ...(problem?.down ? { quietUntil: Date.now() + QUIET_MS } : {}) });
}

export function stopHearing(workspace: string, slug: string): void {
  const p = projectOf(workspace, slug);
  p.hear?.abort();
  const now = p.jobs.hearing;
  if (now) stopTranscription(workspace, slug, now.ids[now.at]);
}

// Looking

/** What was looked at already, and what the first search by picture downloads. */
export async function refreshLooked(workspace: string, slug: string): Promise<void> {
  const looked = await lookedAt(workspace, slug).catch(() => null);
  if (looked) patch(projectOf(workspace, slug), { looked });
}

const stageOf = (stage: string): Looking["stage"] => (stage === "download" ? "download" : stage === IN_LINE ? "line" : stage.includes("memory") ? "memory" : stage.startsWith("waiting") ? "playing" : "look");

const lookFailed = (e: unknown) => texts().videoPanel.searchLookFailed.replace("{error}", describeError(e, texts()));

/** Looks at what nobody looked at yet and then for the words. The user pressed "Search by picture" with
 *  what the download weighs in sight. */
export async function searchByPicture(workspace: string, slug: string, words: string, assets: readonly Asset[]): Promise<void> {
  const p = projectOf(workspace, slug);
  if (p.jobs.looking) return;
  const abort = new AbortController();
  p.look = abort;
  p.words = words;
  patch(p, { looking: { stage: "start", progress: 0 }, lookError: null, byPicture: true });
  let done = false;
  try {
    const failed = await look(workspace, slug, {
      download: true,
      signal: abort.signal,
      onProgress: (stage, progress) => {
        if (p.look === abort && p.jobs.looking) patch(p, { looking: { stage: stageOf(stage), progress: progress ?? p.jobs.looking.progress } });
      },
    });
    patch(p, { unreadable: failed.map((f) => f.id) });
    done = true;
  } catch (e) {
    if (!(e instanceof JobCancelled)) patch(p, { lookError: lookFailed(e) });
  }
  await refreshLooked(workspace, slug);
  patch(p, { looking: null });
  if (done) await findAlike(workspace, slug, p.words, assets);
}

export const stopLooking = (workspace: string, slug: string): void => projectOf(workspace, slug).look?.abort();
export const noteWords = (workspace: string, slug: string, words: string): void => {
  projectOf(workspace, slug).words = words;
};

/** The moments most like the words, among what was looked at. A newer search takes the place of this one. */
export async function findAlike(workspace: string, slug: string, words: string, assets: readonly Asset[]): Promise<void> {
  const p = projectOf(workspace, slug);
  const sources = Object.fromEntries(assets.map((a) => [a.id, a.src]));
  const same = p.jobs.alike?.words === words && JSON.stringify(p.jobs.alike.sources) === JSON.stringify(sources);
  if (same || p.jobs.finding === words) return;
  p.find?.abort();
  const abort = new AbortController();
  p.find = abort;
  patch(p, { finding: words, lookError: null });
  try {
    const moments = await alike(workspace, slug, words, abort.signal);
    if (p.find === abort) patch(p, { finding: null, alike: { words, moments, sources } });
  } catch (e) {
    if (p.find !== abort) return;
    // Deleted from the disk meanwhile: the button brings it again, saying what it weighs.
    const gone = e instanceof EyesNeedDownload;
    patch(p, { finding: null, ...(gone ? { byPicture: false } : {}), lookError: gone || e instanceof JobCancelled ? null : lookFailed(e) });
    if (gone) await refreshLooked(workspace, slug);
  }
}

/** Test hook. */
export function resetSearchJobsForTests(): void {
  for (const p of projects.values()) for (const a of [p.hear, p.look, p.find]) a?.abort();
  projects.clear();
}
