import { assetMs, transcribeAsset, TranscriptError } from "./assetTranscript";
import type { CaptionStyleId } from "./captionStyles";
import type { WordTiming } from "./captions";
import { REFRAME_SAMPLE_FPS, type ReframeAnalysis } from "./reframe";
import { cancelReframe, lookForFaces } from "./reframeApi";
import { bestMoments, momentBlocks, momentPrompt, readMoments, sentencesOf, shortComposition, type Moment, type MomentRequest, type ScoredMoment, type Sentence, type ShortLength } from "./shorts";
import type { AskModel } from "./subtitleTranslate";
import { newId, type Asset, type Composition, type Timeline } from "./timelineSchema";
import { readTranscriptNote, writeTranscriptNote } from "./videoApi";

/** Taking shorts out of a long video, step by step, for the dialog and for the agent's `shorts` tool. */

export interface SavedMoments {
  moments: Moment[];
  length: ShortLength;
  about: string;
}

/** The moments proposed before for this file: they cost a use of the model, so closing the app doesn't
 *  lose them. */
export async function savedMoments(workspace: string, slug: string, assetId: string): Promise<SavedMoments | null> {
  try {
    const saved = JSON.parse((await readTranscriptNote(workspace, slug, assetId, "moments")) ?? "null") as SavedMoments | null;
    return saved && Array.isArray(saved.moments) && saved.moments.length ? saved : null;
  } catch {
    return null;
  }
}

export const saveMoments = (workspace: string, slug: string, assetId: string, saved: SavedMoments): Promise<void> => writeTranscriptNote(workspace, slug, assetId, "moments", JSON.stringify(saved));

export interface Spoken {
  words: WordTiming[];
  sentences: Sentence[];
}

/** What is said in a file. Rejects with a `TranscriptError` when nothing is. */
export async function spokenIn(o: { workspace: string; slug: string; asset: Asset; signal?: AbortSignal }): Promise<Spoken> {
  const { words } = await transcribeAsset(o);
  const sentences = sentencesOf(words);
  if (sentences.length === 0) throw new TranscriptError("no-speech", `Nobody speaks in "${o.asset.name}".`);
  return { words, sentences };
}

/** Asks the model for moments that aren't among `known`. Empty when it finds nothing good. */
export async function findMoments(
  { sentences }: Spoken,
  asset: Asset,
  request: MomentRequest,
  ask: AskModel,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<Moment[]> {
  const blocks = momentBlocks(sentences);
  const found: ScoredMoment[] = [];
  let answered = false;
  for (const [i, block] of blocks.entries()) {
    onProgress?.(i, blocks.length);
    signal?.throwIfAborted();
    const answer = await ask(momentPrompt(sentences, block, request), signal);
    signal?.throwIfAborted();
    const moments = readMoments(answer, sentences, block, assetMs(asset) || undefined);
    if (moments.length || /^\W*none\W*$/im.test(answer)) answered = true;
    found.push(...moments);
  }
  if (!answered) throw new Error("The model didn't answer with moments of the video.");
  return bestMoments(found, request.known ?? [], request.count);
}

/** Looked at a little more than the moment, so moving its ends doesn't ask again. */
const MARGIN_MS = 3000;

export const coversMoment = (a: ReframeAnalysis, m: Pick<Moment, "startMs" | "endMs">) => a.fromMs <= m.startMs + 400 && a.toMs >= m.endMs - 400;

const isWide = (asset: Asset) => (asset.width ?? 0) * 16 > (asset.height ?? 0) * 9 * 1.02;

/** Where the face is during a moment; null when there is nothing to follow in it (it's vertical
 *  already) or the detector fails, and then the middle of the picture is shown. */
export async function facesOf(workspace: string, slug: string, asset: Asset, m: Pick<Moment, "startMs" | "endMs">, signal?: AbortSignal): Promise<ReframeAnalysis | null> {
  if (!isWide(asset)) return null;
  const jobId = newId("short");
  const stop = () => void cancelReframe(jobId).catch(() => undefined);
  signal?.throwIfAborted();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const fromMs = Math.max(0, m.startMs - MARGIN_MS);
    const toMs = Math.min(assetMs(asset) || Infinity, m.endMs + MARGIN_MS);
    const found = await lookForFaces(workspace, slug, { assetId: asset.id, fromMs, toMs, fps: REFRAME_SAMPLE_FPS }, jobId);
    return Array.isArray(found?.frames) ? { ...found, fromMs, toMs } : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}

export interface MadeShorts {
  apply: (tl: Timeline) => Timeline;
  /** The new compositions, in order. */
  ids: string[];
}

/** Gets the chosen moments ready and gives the one edit that adds them all. The video and the
 *  composition on screen aren't touched. */
export async function makeShorts(o: {
  workspace: string;
  slug: string;
  asset: Asset;
  words: readonly WordTiming[];
  moments: readonly Pick<Moment, "title" | "startMs" | "endMs">[];
  style?: CaptionStyleId | null;
  /** False leaves the middle of the picture. */
  follow?: boolean;
  /** What was already looked at, for the dialog's preview. */
  known?: (m: Pick<Moment, "startMs" | "endMs">) => ReframeAnalysis | null | undefined;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}): Promise<MadeShorts> {
  const analyses: (ReframeAnalysis | null)[] = [];
  for (const [i, m] of o.moments.entries()) {
    o.onProgress?.(i, o.moments.length);
    o.signal?.throwIfAborted();
    const known = o.known?.(m);
    analyses.push(o.follow === false ? null : known && coversMoment(known, m) ? known : await facesOf(o.workspace, o.slug, o.asset, m, o.signal));
  }
  o.onProgress?.(o.moments.length, o.moments.length);
  const ids: string[] = [];
  return {
    ids,
    apply: (tl) => {
      ids.length = 0;
      let next = tl;
      o.moments.forEach((m, i) => {
        const comp: Composition = shortComposition(next, { asset: o.asset, words: o.words }, m, { style: o.style, analysis: analyses[i] });
        ids.push(comp.id);
        next = { ...next, compositions: [...next.compositions, comp] };
      });
      return next;
    },
  };
}
