import { useSyncExternalStore } from "react";
import { getToken } from "@/lib/auth";
import { encodeWavBase64, isSilenceHallucination } from "@/lib/transcribe";
import { CaptionsError, decodeWav, placeWords, planChunks, SAMPLE_RATE, transcribeChunk, voicedRanges, type ChunkTranscriber, type WordTiming } from "./captions";
import type { Asset } from "./timelineSchema";
import { assetLength, readTranscriptNote, takeAudio, writeTranscriptNote } from "./videoApi";

/**
 * The whole transcript of a file of the project, however long: it's listened to in pieces, kept by the
 * file in the project's cache as it comes, and picked up where it was after a stop, a failure or closing
 * the app. Whoever needs what is said in a file (the shorts, a search) reads it from here, so it's
 * transcribed once; two callers at a time share the same work.
 */

export interface AssetTranscript {
  words: WordTiming[];
  durationMs: number;
  /** Listened to up to here; `durationMs` when it's whole. */
  doneMs: number;
}

/** The longest file the transcription service is asked for (the user's decision: it costs the service). */
export const MAX_TRANSCRIPT_MS = 3 * 3600_000;
/** The service takes a minute and a half; the words are as well placed as with short ones, and they're
 *  fewer requests. */
const CHUNK_SECONDS = 55;
const CHUNK_MIN_SECONDS = 25;
/** The sound is read in pieces like this: 10 MB of it in memory at a time, not 460. */
const PIECE_MS = 5 * 60_000;
/** The service allows 30 requests a minute per account, dictation included: 20 leave it room. */
export const REQUEST_EVERY_MS = 3000;
const AT_ONCE = 3;
/** How long a piece is on average once cut at its quietest moments (measured: 38 s). */
const TYPICAL_CHUNK_MS = 38_000;
const SAVE_EVERY_MS = 10_000;

/** Minutes the transcription will take, for what is left of a file. */
export const estimateMinutes = (ms: number): number => Math.max(1, Math.round((ms / TYPICAL_CHUNK_MS) * (REQUEST_EVERY_MS / 60_000)));

export const assetMs = (asset: Pick<Asset, "durationInFrames" | "fps">): number => ((asset.durationInFrames ?? 0) / (asset.fps || 30)) * 1000;

/** The asset with its length, measured in the file when the project doesn't have it (a recording that
 *  doesn't say how long it is). Rejects with a `TranscriptError` when it can't be told: taken as no time at
 *  all, the file would pass for one where nobody speaks. */
export async function withLength(workspace: string, slug: string, asset: Asset): Promise<Asset> {
  if (assetMs(asset) > 0 || (asset.kind !== "video" && asset.kind !== "audio")) return asset;
  const ms = await assetLength(workspace, slug, asset.id).catch(() => 0);
  if (!(ms > 0)) throw new TranscriptError("no-length", `How long "${asset.name}" is can't be told from its file: convert it to MP4 and import it again.`);
  const fps = asset.fps || 30;
  return { ...asset, fps, durationInFrames: Math.max(1, Math.round((ms / 1000) * fps)) };
}

interface Note {
  version: 1;
  durationMs: number;
  doneMs: number;
  /** [text, start, end] of each word: a third of the size of objects. */
  words: [string, number, number][];
}

function parseNote(text: string | null): AssetTranscript | null {
  if (!text) return null;
  try {
    const note = JSON.parse(text) as Note;
    if (note.version !== 1 || !Array.isArray(note.words)) return null;
    return { durationMs: note.durationMs, doneMs: note.doneMs, words: note.words.map(([t, startMs, endMs]) => ({ text: t, startMs, endMs })) };
  } catch {
    // A file cut short by a power cut: listening again is better than failing for good.
    return null;
  }
}

/** What is known of a file so far, or null when nobody has listened to it. */
export const readAssetTranscript = (workspace: string, slug: string, assetId: string): Promise<AssetTranscript | null> => readTranscriptNote(workspace, slug, assetId, "words").then(parseNote);

/** A transcript listened to until the end of the file. */
export type WholeTranscript = AssetTranscript & { readonly __whole: true };
export const isWhole = (t: AssetTranscript | null): t is WholeTranscript => !!t && t.durationMs > 0 && t.doneMs >= t.durationMs;

export class TranscriptError extends Error {
  reason: "too-long" | "no-length" | "no-audio" | "no-speech" | "not-signed-in" | "unavailable" | "failed";
  constructor(reason: TranscriptError["reason"], message: string) {
    super(message);
    this.name = "TranscriptError";
    this.reason = reason;
  }
}

/** What would stop a transcription, known before anything is sent. */
export async function transcriptProblem(asset: Asset): Promise<TranscriptError | null> {
  if (asset.kind !== "video" && asset.kind !== "audio") return new TranscriptError("no-audio", `"${asset.name}" has no sound.`);
  if (assetMs(asset) > MAX_TRANSCRIPT_MS) return new TranscriptError("too-long", `"${asset.name}" is longer than 3 hours, the most that can be transcribed.`);
  if (!(await getToken())) return new TranscriptError("not-signed-in", "Sign in to Nyxs to transcribe audio.");
  return null;
}

// The work under way, shared by everyone who asks for the same file.

interface Job {
  key: string;
  doneMs: number;
  durationMs: number;
  stop: AbortController;
  /** Callers still waiting for it. */
  promise: Promise<AssetTranscript>;
}

const jobs = new Map<string, Job>();
let shown: Readonly<Record<string, { doneMs: number; durationMs: number }>> = {};
const listeners = new Set<() => void>();
const keyOf = (workspace: string, slug: string, assetId: string) => `${workspace}\n${slug}\n${assetId}`;

function changed(): void {
  shown = Object.fromEntries([...jobs].map(([k, j]) => [k, { doneMs: j.doneMs, durationMs: j.durationMs }]));
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** How far the transcription of a file is, while it runs. */
export const transcriptionOf = (workspace: string, slug: string, assetId: string) => shown[keyOf(workspace, slug, assetId)] ?? null;
export const useTranscription = (workspace: string, slug: string, assetId: string) => useSyncExternalStore(subscribe, () => transcriptionOf(workspace, slug, assetId), () => null);

/** Stops it for everyone; what was listened to stays. */
export const stopTranscription = (workspace: string, slug: string, assetId: string): void => jobs.get(keyOf(workspace, slug, assetId))?.stop.abort();

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });

/** When the next request of the app may start: one line for every file being transcribed. */
let nextRequest = 0;
async function requestTurn(signal: AbortSignal): Promise<void> {
  const at = Math.max(Date.now(), nextRequest);
  nextRequest = at + REQUEST_EVERY_MS;
  await pause(at - Date.now(), signal);
}

const RETRY_MS = [2000, 6000, 15_000];
/** Asked too fast (a dictation at the same time, another computer): the service counts by the minute. */
const BUSY_MS = 20_000;
const BUSY_TRIES = 6;

/** Failures in a row of a service that isn't answering before the whole work stops: a few when it hasn't
 *  answered once, more when it was answering. */
const DOWN_AFTER = { never: 6, answered: 12 };

/** How the service is doing in a job, seen by all its chunks: one that fails while the others go through is
 *  the chunk's fault, and all of them failing is the service's. */
interface ServiceHealth {
  answered: boolean;
  failedInRow: number;
}

/** The text of a chunk, with the failures that pass tried again. One that never goes through is halved:
 *  some sounds take the service longer than it allows itself. */
async function listen(samples: Float32Array, transcribe: ChunkTranscriber, signal: AbortSignal, health: ServiceHealth): Promise<WordTiming[]> {
  const voiced = voicedRanges(samples, SAMPLE_RATE);
  if (voiced.length === 0) return [];
  let tries = 0;
  let busy = 0;
  for (;;) {
    await requestTurn(signal);
    try {
      const res = await transcribe(encodeWavBase64(samples, SAMPLE_RATE), "multi", signal);
      health.answered = true;
      health.failedInRow = 0;
      const voicedMs = voiced.reduce((n, [s, e]) => n + (e - s), 0);
      if (!res.text || (voicedMs < 1000 && isSilenceHallucination(res.text))) return [];
      return res.words?.length ? res.words : placeWords(res.text, samples, SAMPLE_RATE, voiced);
    } catch (e) {
      signal.throwIfAborted();
      if (e instanceof CaptionsError && e.reason === "not-signed-in") throw new TranscriptError("not-signed-in", e.message);
      if (e instanceof CaptionsError && e.reason === "unavailable" && ++health.failedInRow >= (health.answered ? DOWN_AFTER.answered : DOWN_AFTER.never)) {
        throw new TranscriptError("unavailable", e.message);
      }
      if (e instanceof CaptionsError && e.status === 429 && busy++ < BUSY_TRIES) await pause(BUSY_MS, signal);
      else if (tries < RETRY_MS.length) await pause(RETRY_MS[tries++], signal);
      else if (samples.length > 20 * SAMPLE_RATE) {
        const [a, b] = planChunks(samples, SAMPLE_RATE, { maxSeconds: samples.length / SAMPLE_RATE / 2 + 3, minSeconds: samples.length / SAMPLE_RATE / 2 - 3 });
        const first = await listen(samples.subarray(a.start, a.end), transcribe, signal, health);
        const second = await listen(samples.subarray(a.end, samples.length), transcribe, signal, health);
        const offset = ((b?.start ?? a.end) / SAMPLE_RATE) * 1000;
        return [...first, ...second.map((w) => ({ ...w, startMs: w.startMs + offset, endMs: w.endMs + offset }))];
      } else throw new TranscriptError(e instanceof CaptionsError && e.reason === "unavailable" ? "unavailable" : "failed", e instanceof Error ? e.message : String(e));
    }
  }
}

const NO_STREAM = /does not contain any stream|matches no streams|no audio/i;

async function run(job: Job, workspace: string, slug: string, asset: Asset, start: AssetTranscript | null, transcribe: ChunkTranscriber): Promise<AssetTranscript> {
  const { signal } = job.stop;
  const durationMs = assetMs(asset);
  const done: AssetTranscript = start ? { ...start, durationMs, words: [...start.words] } : { words: [], durationMs, doneMs: 0 };
  const health: ServiceHealth = { answered: false, failedInRow: 0 };
  let saved = Date.now();
  const save = async () => {
    saved = Date.now();
    const note: Note = { version: 1, durationMs, doneMs: Math.round(done.doneMs), words: done.words.map((w) => [w.text, Math.round(w.startMs), Math.round(w.endMs)]) };
    await writeTranscriptNote(workspace, slug, asset.id, "words", JSON.stringify(note));
  };
  // Chunks are asked for a few at a time and kept in order: what is saved has no holes.
  const waiting: { endMs: number; words: Promise<WordTiming[]> }[] = [];
  const settleFirst = async () => {
    const first = waiting.shift()!;
    const words = await first.words;
    done.words.push(...words);
    done.doneMs = first.endMs;
    job.doneMs = first.endMs;
    changed();
    if (Date.now() - saved > SAVE_EVERY_MS) await save();
  };
  try {
    let at = done.doneMs;
    while (at < durationMs) {
      signal.throwIfAborted();
      const until = Math.min(durationMs, at + PIECE_MS);
      let samples: Float32Array;
      try {
        samples = decodeWav(await takeAudio(workspace, slug, asset.id, at, until)).samples;
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        throw new TranscriptError(NO_STREAM.test(text) ? "no-audio" : "failed", text);
      }
      const heardMs = (samples.length / SAMPLE_RATE) * 1000;
      // The sound can end a little before the picture.
      const last = until >= durationMs || heardMs < until - at - 1000;
      const chunks = planChunks(samples, SAMPLE_RATE, { maxSeconds: CHUNK_SECONDS, minSeconds: CHUNK_MIN_SECONDS });
      // A piece may end inside a word: its last chunk is left for the next one, which starts there.
      const whole = last || chunks.length < 2 ? chunks : chunks.slice(0, -1);
      for (const c of whole) {
        signal.throwIfAborted();
        const offset = at + (c.start / SAMPLE_RATE) * 1000;
        const words = listen(samples.subarray(c.start, c.end), transcribe, signal, health).then((list) => list.map((w) => ({ ...w, startMs: w.startMs + offset, endMs: w.endMs + offset })));
        // Awaited in its turn: until then a failure mustn't count as nobody's.
        words.catch(() => undefined);
        waiting.push({ endMs: at + (c.end / SAMPLE_RATE) * 1000, words });
        if (waiting.length >= AT_ONCE) await settleFirst();
      }
      if (last) break;
      at += (whole[whole.length - 1].end / SAMPLE_RATE) * 1000;
    }
    while (waiting.length) await settleFirst();
    done.doneMs = durationMs;
    await save();
    return done;
  } catch (e) {
    // The other chunks on their way have nobody left to wait for them.
    job.stop.abort();
    if (done.doneMs > (start?.doneMs ?? 0)) await save().catch(() => undefined);
    throw e;
  }
}

/** The whole transcript of a file, from where it was left. Rejects with a `TranscriptError`, or with an
 *  AbortError when it's stopped; what was listened to stays either way. */
export async function transcribeAsset(o: { workspace: string; slug: string; asset: Asset; signal?: AbortSignal; transcribe?: ChunkTranscriber }): Promise<AssetTranscript> {
  const { workspace, slug, signal } = o;
  const key = keyOf(workspace, slug, o.asset.id);
  let job = jobs.get(key);
  if (!job) {
    const asset = await withLength(workspace, slug, o.asset);
    const start = await readAssetTranscript(workspace, slug, asset.id);
    if (isWhole(start)) return start;
    const problem = await transcriptProblem(asset);
    if (problem) throw problem;
    signal?.throwIfAborted();
    job = jobs.get(key);
    if (!job) {
      const mine: Job = { key, doneMs: start?.doneMs ?? 0, durationMs: assetMs(asset), stop: new AbortController(), promise: Promise.resolve(null as never) };
      jobs.set(key, mine);
      mine.promise = run(mine, workspace, slug, asset, start, o.transcribe ?? transcribeChunk).finally(() => {
        jobs.delete(key);
        changed();
      });
      changed();
      job = mine;
    }
  }
  const { promise, stop } = job;
  const onAbort = () => stop.abort();
  if (signal?.aborted) onAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await promise;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Test hook: forgets the work under way. */
export function resetTranscriptionsForTests(): void {
  for (const j of jobs.values()) j.stop.abort();
  jobs.clear();
  nextRequest = 0;
  changed();
}
