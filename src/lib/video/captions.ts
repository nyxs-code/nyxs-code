import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { AUTH_BASE, checkSession, getToken } from "@/lib/auth";
import { invoke } from "@/lib/ipc";
import { encodeWavBase64, isSilenceHallucination } from "@/lib/transcribe";
import { withPageEnds } from "./captionBreaks";
import { needsSpace } from "./captionLook";
import { clipTime } from "./clipTime";
import { alignWords, pausesOf, splitWords, spreadPhrases, spreadWords, tightPhrases, type HeardPhrase } from "./wordAlign";
import {
  newId,
  validateTimeline,
  type AudioClip,
  type Caption,
  type CaptionsClip,
  type Composition,
  type TextStyle,
  type Timeline,
  type Track,
  type VideoClip,
} from "./timelineSchema";
import { extractAudio, readTimeline, writeTimeline } from "./videoApi";
import { flushSave, getTimelineState } from "./timelineStore";
import { pause, requestTurn } from "./transcribeTurn";

/** Auto captions for a video/audio clip, shared by the panel's "Generate captions" button and
 *  the agent's VideoCaptions tool. `/api/transcribe` answers the text and when each
 *  phrase is said (`segments`); each word's time comes from the pauses of the sound (`wordAlign.ts`). */

export const SAMPLE_RATE = 16000;
/** The service takes 95 s, but with pieces of 50 to 80 it left out whole sentences (25 words in a row of 18
 *  minutes, December 2026), and shorter ones are more requests. */
export const MAX_CHUNK_SECONDS = 55;
export const MIN_CHUNK_SECONDS = 25;
const FRAME_MS = 30;
const MIN_SPEECH_RMS = 0.012;
const NOISE_FLOOR_FACTOR = 3;

export interface WordTiming {
  text: string;
  startMs: number;
  endMs: number;
  confidence?: number;
  /** The service ended a phrase here: where a sentence can be cut when nothing else says it. */
  ends?: boolean;
}

export type CaptionsMode = CaptionsClip["mode"];

export interface CaptionsResult {
  clip: CaptionsClip;
  words: number;
  /** "backend": from the transcription's times and the sound, which agree; "estimated": some were spread
   *  over the speech, and the sync has to be checked. */
  timing: "backend" | "estimated";
}

export class CaptionsError extends Error {
  reason: "not-found" | "no-audio" | "not-signed-in" | "empty" | "unavailable" | "failed";
  /** What the service answered, when it answered: 429 is asking too fast. "unavailable" is a service that
   *  fails or can't be reached. */
  status?: number;
  constructor(reason: CaptionsError["reason"], message: string, status?: number) {
    super(message);
    this.name = "CaptionsError";
    this.reason = reason;
    this.status = status;
  }
}

/** Mono PCM samples from a WAV file (8/16/24/32-bit integer or 32-bit float; channels mixed). */
export function decodeWav(buffer: ArrayBuffer): { samples: Float32Array; sampleRate: number } {
  const view = new DataView(buffer);
  const tag = (off: number) => String.fromCharCode(view.getUint8(off), view.getUint8(off + 1), view.getUint8(off + 2), view.getUint8(off + 3));
  if (buffer.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file");
  let off = 12;
  let format = 1;
  let channels = 1;
  let sampleRate = SAMPLE_RATE;
  let bits = 16;
  while (off + 8 <= buffer.byteLength) {
    const id = tag(off);
    const size = view.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt ") {
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE keeps the real format in the sub-format GUID's first two bytes.
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
    } else if (id === "data") {
      const bytesPer = bits / 8;
      const end = Math.min(buffer.byteLength, body + size);
      const frames = Math.floor((end - body) / (bytesPer * channels));
      const out = new Float32Array(frames);
      // What the app's own extraction gives, five minutes at a time: read straight, 20 times faster.
      if (format === 1 && bits === 16 && channels === 1 && body % 2 === 0) {
        const pcm = new Int16Array(buffer, body, frames);
        for (let i = 0; i < frames; i++) out[i] = pcm[i] / 0x8000;
        return { samples: out, sampleRate };
      }
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let ch = 0; ch < channels; ch++) {
          const p = body + (i * channels + ch) * bytesPer;
          if (format === 3 && bits === 32) sum += view.getFloat32(p, true);
          else if (bits === 16) sum += view.getInt16(p, true) / 0x8000;
          else if (bits === 8) sum += (view.getUint8(p) - 128) / 128;
          else if (bits === 24) sum += ((view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getInt8(p + 2) << 16)) / 0x800000);
          else if (bits === 32) sum += view.getInt32(p, true) / 0x80000000;
        }
        out[i] = sum / channels;
      }
      return { samples: out, sampleRate };
    }
    off = body + size + (size % 2);
  }
  throw new Error("WAV file has no audio data");
}

function frameRms(samples: Float32Array, sampleRate: number): number[] {
  const frame = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const rms: number[] = [];
  for (let start = 0; start < samples.length; start += frame) {
    const end = Math.min(samples.length, start + frame);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    rms.push(Math.sqrt(sum / Math.max(1, end - start)));
  }
  return rms;
}

function speechThreshold(rms: number[]): number {
  if (rms.length === 0) return MIN_SPEECH_RMS;
  const sorted = [...rms].sort((a, b) => a - b);
  const floor = sorted[Math.floor(rms.length * 0.2)];
  // Mostly-speech audio puts the "floor" on speech itself; never ask for more than a third of
  // the loud level, or nothing would count as voiced.
  const loud = sorted[Math.floor(rms.length * 0.95)];
  return Math.max(MIN_SPEECH_RMS, Math.min(floor * NOISE_FLOOR_FACTOR, loud * 0.33));
}

/** Splits audio into chunks of at most `maxSeconds`, cutting at the quietest moment between
 *  `minSeconds` and `maxSeconds` so a cut rarely lands inside a word. Ranges are sample indexes. */
export function planChunks(
  samples: Float32Array,
  sampleRate: number,
  { maxSeconds = MAX_CHUNK_SECONDS, minSeconds = MIN_CHUNK_SECONDS } = {},
): { start: number; end: number }[] {
  const total = samples.length;
  const maxLen = Math.round(maxSeconds * sampleRate);
  if (total <= maxLen) return total > 0 ? [{ start: 0, end: total }] : [];
  const frame = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const rms = frameRms(samples, sampleRate);
  const chunks: { start: number; end: number }[] = [];
  let start = 0;
  while (total - start > maxLen) {
    const lo = Math.floor((start + minSeconds * sampleRate) / frame);
    const hi = Math.floor((start + maxLen) / frame) - 1;
    let best = hi;
    for (let f = lo; f <= hi; f++) if (rms[f] < rms[best]) best = f;
    const cut = Math.min(total, Math.max(start + frame, best * frame + Math.floor(frame / 2)));
    chunks.push({ start, end: cut });
    start = cut;
  }
  chunks.push({ start, end: total });
  return chunks;
}

/** The voiced stretches of `samples`, in ms from its start. Short gaps (< 200 ms) are bridged
 *  so one word isn't split into several stretches. */
export function voicedRanges(samples: Float32Array, sampleRate: number): [number, number][] {
  const rms = frameRms(samples, sampleRate);
  const threshold = speechThreshold(rms);
  const ranges: [number, number][] = [];
  rms.forEach((r, i) => {
    if (r <= threshold) return;
    const s = i * FRAME_MS;
    const e = Math.min((i + 1) * FRAME_MS, (samples.length / sampleRate) * 1000);
    const last = ranges[ranges.length - 1];
    if (last && s - last[1] < 200) last[1] = e;
    else ranges.push([s, e]);
  });
  return ranges;
}

/** Spreads the words of `text` over the speech: each word gets time in proportion to its
 *  length, laid over the voiced ranges (or the whole span when nothing reads as voiced). */
export function estimateWordTimings(text: string, durationMs: number, voiced: [number, number][] = []): WordTiming[] {
  return spreadWords(text.split(/\s+/).filter(Boolean), durationMs, voiced);
}

/** Word times from a transcription response, if it has any: `words: [{ word|text, start, end }]`
 *  in seconds (Whisper's verbose format) or `startMs`/`endMs`. Shifted by `offsetMs`. */
export function parseBackendWords(data: unknown, offsetMs = 0): WordTiming[] | null {
  const words = (data as { words?: unknown })?.words;
  if (!Array.isArray(words) || words.length === 0) return null;
  const out: WordTiming[] = [];
  for (const w of words) {
    const o = (w ?? {}) as Record<string, unknown>;
    const text = String(o.word ?? o.text ?? "").trim();
    const ms = (sec: unknown, msVal: unknown) =>
      typeof msVal === "number" ? msVal : typeof sec === "number" ? sec * 1000 : NaN;
    const startMs = ms(o.start, o.startMs);
    const endMs = ms(o.end, o.endMs);
    if (!text || !Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
    const confidence = typeof o.confidence === "number" ? o.confidence : typeof o.probability === "number" ? o.probability : undefined;
    out.push({ text, startMs: Math.round(startMs + offsetMs), endMs: Math.round(Math.max(startMs, endMs) + offsetMs), confidence });
  }
  return out;
}

/** Word timings as Remotion `Caption` tokens: every token after the first starts with a space (but in
 *  languages without them), times scaled by `timeScale` (1 / playbackRate, or the clip time of each
 *  moment) and kept in order without overlaps. */
export function toCaptions(words: WordTiming[], timeScale: number | ((ms: number) => number) = 1): Caption[] {
  const at = typeof timeScale === "number" ? (ms: number) => ms * timeScale : timeScale;
  const out: Caption[] = [];
  let prevEnd = 0;
  words.forEach((w, i) => {
    const startMs = Math.max(prevEnd, Math.round(at(w.startMs)));
    const endMs = Math.max(startMs + 1, Math.round(at(w.endMs)));
    const text = i === 0 ? w.text.trimStart() : /^\s/.test(w.text) || !needsSpace(words[i - 1].text, w.text) ? w.text : ` ${w.text}`;
    const c: Caption = { text, startMs, endMs, timestampMs: Math.round((startMs + endMs) / 2) };
    if (w.confidence !== undefined) c.confidence = w.confidence;
    out.push(c);
    prevEnd = endMs;
  });
  return out;
}

/** A legible default caption look for the composition's size: bold sans, white with an
 *  outline, inside the lower title-safe area (higher up on vertical video, clear of app UI). */
export function defaultCaptionStyle(comp: Pick<Composition, "width" | "height">): TextStyle {
  const short = Math.min(comp.width, comp.height);
  return {
    fontFamily: "Inter",
    fontSize: Math.round(short * 0.058),
    fontWeight: 800,
    color: "#FFFFFF",
    align: "center",
    lineHeight: 1.15,
    stroke: "#000000",
    shadow: "0 4px 18px rgba(0,0,0,0.55)",
    maxWidth: Math.round(comp.width * 0.84),
  };
}

export function buildCaptionsClip(
  source: Pick<VideoClip | AudioClip, "from" | "durationInFrames" | "name">,
  comp: Pick<Composition, "width" | "height">,
  captions: Caption[],
  mode: CaptionsMode = "word-highlight",
): CaptionsClip {
  const vertical = comp.height > comp.width;
  return {
    id: newId("captions"),
    type: "captions",
    name: source.name ? `Captions · ${source.name}` : "Captions",
    from: source.from,
    durationInFrames: source.durationInFrames,
    transform: {
      x: Math.round(comp.width / 2),
      y: Math.round(comp.height * (vertical ? 0.7 : 0.84)),
      scale: 1,
      rotation: 0,
    },
    captions,
    style: defaultCaptionStyle(comp),
    mode,
    highlightColor: "#FFD43B",
  };
}

const overlaps = (a: { from: number; durationInFrames: number }, b: { from: number; durationInFrames: number }) =>
  a.from < b.from + b.durationInFrames && b.from < a.from + a.durationInFrames;

/** A copy of `timeline` with `clip` on the top-most "text" track it fits in without overlapping,
 *  or on a new "Captions" track on top. */
export function insertCaptionsClip(timeline: Timeline, compositionId: string, clip: CaptionsClip): Timeline {
  return {
    ...timeline,
    compositions: timeline.compositions.map((comp) => {
      if (comp.id !== compositionId) return comp;
      const tracks = [...comp.tracks];
      let index = -1;
      for (let i = tracks.length - 1; i >= 0; i--) {
        const t = tracks[i];
        if (t.kind === "text" && !t.locked && !t.clips.some((c) => overlaps(c, clip))) {
          index = i;
          break;
        }
      }
      if (index === -1) {
        const track: Track = { id: newId("track"), name: "Captions", kind: "text", clips: [] };
        tracks.push(track);
        index = tracks.length - 1;
      }
      const target = tracks[index];
      tracks[index] = { ...target, clips: [...target.clips, clip].sort((a, b) => a.from - b.from) };
      return { ...comp, tracks };
    }),
  };
}

/** A phrase as the service heard it, in ms from the start of the chunk. */
export interface HeardText {
  text: string;
  startMs: number;
  endMs: number;
}

export interface ChunkTranscript {
  text: string;
  /** Each word's own time, if the service ever sends them. */
  words: WordTiming[] | null;
  phrases?: HeardText[];
}

export type ChunkTranscriber = (wavBase64: string, language: string, signal?: AbortSignal) => Promise<ChunkTranscript>;

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** One chunk through the app's transcription service. */
export const transcribeChunk: ChunkTranscriber = async (audio, language, signal) => {
  const token = await getToken();
  if (!token) throw new CaptionsError("not-signed-in", "Sign in to Nyxs to transcribe audio.");
  const httpFetch = isTauri ? (tauriFetch as unknown as typeof fetch) : fetch;
  const res = await httpFetch(`${AUTH_BASE}/api/transcribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ audio, language, timestamps: "word" }),
    signal,
  }).catch((e: unknown) => {
    signal?.throwIfAborted();
    throw new CaptionsError("unavailable", `The transcription service can't be reached (${e instanceof Error ? e.message : String(e)}). Try again later.`);
  });
  if (res.status === 401) {
    void checkSession();
    throw new CaptionsError("not-signed-in", "Sign in to Nyxs to transcribe audio.");
  }
  if (res.status >= 500) throw new CaptionsError("unavailable", `The transcription service isn't answering (HTTP ${res.status}). It isn't the video: try again later.`, res.status);
  if (!res.ok) throw new CaptionsError("failed", `Transcription failed (HTTP ${res.status}).`, res.status);
  const data = (await res.json()) as { text?: string; segments?: unknown };
  const phrases = withoutTrails(parsePhrases(data.segments));
  return { text: phrases.length ? phrases.map((p) => p.text).join(" ") : (data.text ?? "").trim(), words: parseBackendWords(data), phrases };
};

const RETRY_MS = [1500, 4000];
/** Asked too often, with a dictation at the same time: the service counts by the minute. */
const BUSY_MS = 20_000;
const BUSY_TRIES = 3;

/** A failure of the service that passes isn't worth losing the work already done. */
async function withRetries(ask: () => Promise<ChunkTranscript>, signal?: AbortSignal): Promise<ChunkTranscript> {
  for (let tries = 0, busy = 0; ; ) {
    await requestTurn(signal);
    try {
      return await ask();
    } catch (e) {
      signal?.throwIfAborted();
      if (!(e instanceof CaptionsError)) throw e;
      if (e.status === 429 && busy++ < BUSY_TRIES) await pause(BUSY_MS, signal);
      else if (e.reason === "unavailable" && tries < RETRY_MS.length) await pause(RETRY_MS[tries++], signal);
      else throw e;
    }
  }
}

/** Word timings for mono samples, chunk by chunk. */
export async function transcribeSamples(
  samples: Float32Array,
  sampleRate: number,
  { language = "multi", transcribe = transcribeChunk, signal }: { language?: string; transcribe?: ChunkTranscriber; signal?: AbortSignal } = {},
): Promise<{ words: WordTiming[]; timing: CaptionsResult["timing"] }> {
  const words: WordTiming[] = [];
  let estimated = false;
  for (const { start, end } of planChunks(samples, sampleRate)) {
    signal?.throwIfAborted();
    const part = samples.subarray(start, end);
    const voiced = voicedRanges(part, sampleRate);
    if (voiced.length === 0) continue;
    const offsetMs = (start / sampleRate) * 1000;
    const wav = encodeWavBase64(part, sampleRate);
    const res = await withRetries(() => transcribe(wav, language, signal), signal);
    const voicedMs = voiced.reduce((n, [s, e]) => n + (e - s), 0);
    if (!res.text || (voicedMs < 1000 && isSilenceHallucination(res.text))) continue;
    if (res.words && res.words.length > 0) {
      words.push(...res.words.map((w) => ({ ...w, startMs: w.startMs + offsetMs, endMs: w.endMs + offsetMs })));
    } else {
      const placed = placeWords(res.text, part, sampleRate, voiced, res.phrases);
      if (!placed.sure) estimated = true;
      words.push(...placed.words.map((w) => ({ ...w, startMs: w.startMs + offsetMs, endMs: w.endMs + offsetMs })));
    }
  }
  return { words, timing: estimated ? "estimated" : "backend" };
}

/** The service's `segments`, in seconds. Empty when it sends none or they aren't what they should be. */
export function parsePhrases(segments: unknown): HeardText[] {
  if (!Array.isArray(segments)) return [];
  const out: HeardText[] = [];
  for (const raw of segments) {
    const { text, start, end } = (raw ?? {}) as { text?: unknown; start?: unknown; end?: unknown };
    if (typeof text !== "string" || typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start + end)) return [];
    if (text.trim()) out.push({ text: text.trim(), startMs: start * 1000, endMs: end * 1000 });
  }
  return out;
}

const LEADING_DOTS = /^(?:\.{2,}|…)\s*/;

/** Without the dots the service puts at both sides of the cut when it ends a phrase halfway ("que aprendí..."
 *  "...que eso existía"): nobody paused there. The ones of who does stay. */
export function withoutTrails(phrases: readonly HeardText[]): HeardText[] {
  return phrases
    .map((p, i) => {
      const goesOn = LEADING_DOTS.test(phrases[i + 1]?.text ?? "");
      const text = p.text.replace(LEADING_DOTS, "");
      return { ...p, text: goesOn ? text.replace(/\s*(?:\.{2,}|…)$/, "") : text };
    })
    .filter((p) => p.text);
}

/** The words of a chunk in their place: by the pauses of its sound and about where each phrase was heard.
 *  When the text doesn't fit the pauses, each phrase over its own voice; without phrases, over all of it.
 *  `sure`: both agreed, and the times can be trusted. */
export function placeWords(text: string, samples: Float32Array, sampleRate: number, voiced = voicedRanges(samples, sampleRate), phrases: readonly HeardText[] = []): { words: WordTiming[]; sure: boolean } {
  const durationMs = (samples.length / sampleRate) * 1000;
  const pauses = pausesOf(samples, sampleRate);
  // The phrases are the same text cut in pieces; if one day they aren't, the text is what was said.
  const same = phrases.length > 0 && phrases.map((p) => p.text).join(" ").replace(/\s+/g, "") === text.replace(/\s+/g, "");
  const words: string[] = [];
  const heard: HeardPhrase[] = [];
  for (const p of same ? phrases : [{ text, startMs: 0, endMs: durationMs }]) {
    heard.push({ first: words.length, startMs: p.startMs, endMs: p.endMs });
    for (const w of splitWords(p.text)) words.push(w);
  }
  const ends = new Set(heard.map((p) => p.first - 1));
  const tight = tightPhrases(words, heard, durationMs, pauses);
  const aligned = alignWords(words, durationMs, tight.pauses, tight.phrases);
  const placed = aligned ?? spreadPhrases(words, tight.phrases, durationMs, tight.pauses) ?? spreadWords(words, durationMs, voiced);
  return {
    words: placed.map((w, i) => ({ ...w, text: w.text.trim(), ...(same && (ends.has(i) || i === placed.length - 1) ? { ends: true } : {}) })),
    sure: same && aligned !== null,
  };
}

/** Good enough for speech recognition, which only needs the 0–8 kHz band. */
export function resampleLinear(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to || samples.length === 0) return samples;
  const out = new Float32Array(Math.max(1, Math.round((samples.length * to) / from)));
  const step = from / to;
  for (let i = 0; i < out.length; i++) {
    const pos = i * step;
    const j = Math.floor(pos);
    const a = samples[Math.min(j, samples.length - 1)];
    const b = samples[Math.min(j + 1, samples.length - 1)];
    out[i] = a + (b - a) * (pos - j);
  }
  return out;
}

function projectFile(workspace: string, slug: string, rel: string): string {
  return `${workspace.replace(/[\\/]+$/, "")}/videos/${slug}/${rel.replace(/^[\\/]+/, "")}`;
}

/** Resamples a decoded buffer to 16 kHz mono with an offline context. */
async function toMono16k(decoded: AudioBuffer, startMs: number, endMs: number): Promise<Float32Array> {
  const from = Math.max(0, startMs / 1000);
  const to = Math.min(decoded.duration, endMs / 1000);
  const seconds = Math.max(0, to - from);
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * SAMPLE_RATE)), SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0, from, seconds);
  return (await offline.startRendering()).getChannelData(0);
}

/** The asset's audio between `startMs` and `endMs`, 16 kHz mono. Prefers the backend's ffmpeg
 *  extraction (any format); falls back to decoding a video file in the WebView. */
export async function loadAudio(workspace: string, slug: string, assetId: string, assetSrc: string, kind: string, startMs: number, endMs: number): Promise<Float32Array> {
  // Through a command: the CSP keeps the page (and mods' Workers) from fetching local files.
  const bytesOf = (path: string) => invoke<ArrayBuffer>("agent_read_media_bytes", { path, scope: null });
  let firstError: unknown;
  try {
    const wavPath = await extractAudio(workspace, slug, assetId, Math.round(startMs), Math.round(endMs));
    const { samples, sampleRate } = decodeWav(await bytesOf(wavPath));
    return resampleLinear(samples, sampleRate, SAMPLE_RATE);
  } catch (e) {
    firstError = e;
  }
  if (kind !== "video") throw new CaptionsError("no-audio", `Couldn't extract the audio of ${assetSrc}: ${String(firstError)}`);
  // A remote project's video is copied here first.
  const source = await invoke<{ localPath: string }>("agent_prepare_video", { path: projectFile(workspace, slug, assetSrc), scope: null, workspace });
  const bytes = await bytesOf(source.localPath);
  const ctx = new AudioContext();
  try {
    return await toMono16k(await ctx.decodeAudioData(bytes), startMs, endMs);
  } catch (e) {
    throw new CaptionsError("no-audio", `Couldn't decode the audio of ${assetSrc}: ${String(e)}`);
  } finally {
    void ctx.close();
  }
}

export interface GenerateCaptionsOptions {
  workspace: string;
  slug: string;
  compositionId: string;
  /** The video or audio clip whose speech becomes captions. */
  clipId: string;
  /** Whisper language code, or "multi" to auto-detect. */
  language?: string;
  mode?: CaptionsMode;
  signal?: AbortSignal;
  transcribe?: ChunkTranscriber;
}

/** Transcribes a clip of `timeline` and builds the captions clip covering it; adding it to the
 *  document is up to the caller. */
export async function captionsClipFor(timeline: Timeline, opts: GenerateCaptionsOptions): Promise<CaptionsResult> {
  const { workspace, slug, compositionId, clipId, language = "multi", mode = "word-highlight", signal, transcribe } = opts;
  const comp = timeline.compositions.find((c) => c.id === compositionId);
  if (!comp) throw new CaptionsError("not-found", `No composition "${compositionId}" in timeline.json.`);
  const clip = comp.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!clip || (clip.type !== "video" && clip.type !== "audio")) {
    throw new CaptionsError("not-found", `No video or audio clip "${clipId}" in composition "${compositionId}".`);
  }
  const asset = timeline.assets.find((a) => a.id === clip.assetId);
  if (!asset) throw new CaptionsError("not-found", `Clip "${clipId}" uses asset "${clip.assetId}", which isn't in assets.`);
  const time = clipTime(clip, comp.fps);
  // The clip plays asset time [trim, trim + what its speed takes]; captions are in clip time.
  const startMs = (clip.trimStart / comp.fps) * 1000;
  const endMs = startMs + time.sourceMs;
  const samples = await loadAudio(workspace, slug, asset.id, asset.src, asset.kind, startMs, endMs);
  const { words, timing } = await transcribeSamples(samples, SAMPLE_RATE, { language, transcribe, signal });
  if (words.length === 0) throw new CaptionsError("empty", "No speech was found in the clip's audio.");
  signal?.throwIfAborted();
  const ends = new Set(words.flatMap((w, i) => (w.ends ? [i] : [])));
  return { clip: buildCaptionsClip(clip, comp, withPageEnds(toCaptions(words, time.toClipMs), ends), mode), words: words.length, timing };
}

/** Transcribes a clip's audio and saves a captions clip covering it in timeline.json. */
export async function generateCaptions(opts: GenerateCaptionsOptions): Promise<CaptionsResult> {
  const { workspace, slug, compositionId } = opts;
  const parsed = validateTimeline(JSON.parse(await readTimeline(workspace, slug)));
  if (!parsed.ok) throw new CaptionsError("failed", `timeline.json is invalid, fix it first:\n${parsed.errors.join("\n")}`);
  const timeline = parsed.timeline;
  const result = await captionsClipFor(timeline, opts);
  // Re-read so an edit made while transcribing (the user, or the agent) isn't lost: the editor's
  // own last edit first lands on disk, since its saves are written off the main thread now.
  const live = getTimelineState().project;
  if (live?.workspace === workspace && live.slug === slug) await flushSave();
  const latest = validateTimeline(JSON.parse(await readTimeline(workspace, slug)));
  const base = latest.ok ? latest.timeline : timeline;
  await writeTimeline(workspace, slug, JSON.stringify(insertCaptionsClip(base, compositionId, result.clip), null, 2) + "\n");
  return result;
}
