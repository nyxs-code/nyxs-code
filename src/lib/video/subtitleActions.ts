import { captionsFromCues, clipFromCues, compositionCues, phrasesOf, secondFromCues, secondFromTranslations, swapLanguages, type Phrase, type SubtitleLanguages } from "./captionLanguages";
import { captionStyleById, withCaptionStyle } from "./captionStyles";
import { insertCaptionsClip } from "./captions";
import { decodeSubtitle, parseSubtitles, writeSubtitles, type Cue, type DecodedText, type SubtitleFormat } from "./subtitleFile";
import { detectSubtitleLanguage, subtitleLanguageName } from "./subtitleLanguages";
import { isWideLanguage, TranslateError, translatePhrases, type AskModel } from "./subtitleTranslate";
import { clipEnd, type CaptionsClip, type Composition, type SecondCaptions, type Timeline } from "./timelineSchema";
import { getModel } from "@/lib/models";
import { videoChatModel } from "./videoChats";
import type { Range } from "./wordAlign";

/** What the Subtitles tab and the agent's `subtitles` tool do with a composition's captions. Captions are
 *  a track: a cut leaves them in several clips, and both languages are handled for all of them at once. */

export interface CaptionTrack {
  trackId: string;
  /** Its captions clips, in order. */
  clips: CaptionsClip[];
}

/** The captions track of a clip, or the composition's first one. */
export function captionTrack(comp: Composition, clipId?: string): CaptionTrack | null {
  const of = (t: Composition["tracks"][number]) => t.clips.filter((c): c is CaptionsClip => c.type === "captions");
  const track = (clipId && comp.tracks.find((t) => of(t).some((c) => c.id === clipId))) || comp.tracks.find((t) => of(t).length > 0);
  return track ? { trackId: track.id, clips: of(track).sort((a, b) => a.from - b.from) } : null;
}

export interface TrackPhrase extends Phrase {
  /** Its translation, when the track has a second language. */
  second?: string;
  /** Composition time of its start. */
  atMs: number;
}

/** Every phrase of the track, as it is translated and numbered for the agent. */
export function trackPhrases(track: CaptionTrack, fps: number): TrackPhrase[] {
  return track.clips.flatMap((clip) => {
    const length = (clip.durationInFrames * 1000) / fps;
    return phrasesOf(clip.captions)
      .filter((p) => p.startMs < length)
      .map((p) => {
        const second = clip.second?.captions.filter((c) => Math.min(c.endMs, p.endMs) - Math.max(c.startMs, p.startMs) > (c.endMs - c.startMs) / 2);
        return { ...p, atMs: p.startMs + (clip.from * 1000) / fps, ...(second?.length ? { second: second.map((c) => c.text).join(" ") } : {}) };
      });
  });
}

/** The language of the track's captions: the one it says, or the one it reads like. */
export function trackLanguage(track: CaptionTrack): string | undefined {
  const said = track.clips.find((c) => c.language)?.language;
  return said ?? detectSubtitleLanguage(track.clips.flatMap((c) => c.captions.slice(0, 400).map((w) => w.text.trim())).join(" "));
}

/** Changes every captions clip of a track. */
export function updateTrackCaptions(tl: Timeline, compId: string, trackId: string, fn: (clip: CaptionsClip) => CaptionsClip): Timeline {
  let changed = false;
  const compositions = tl.compositions.map((comp) => {
    if (comp.id !== compId) return comp;
    return {
      ...comp,
      tracks: comp.tracks.map((t) => {
        if (t.id !== trackId) return t;
        return {
          ...t,
          clips: t.clips.map((c) => {
            if (c.type !== "captions") return c;
            const next = fn(c);
            if (next !== c) changed = true;
            return next;
          }),
        };
      }),
    };
  });
  return changed ? { ...tl, compositions } : tl;
}

/** How the second language looks (size, place, hidden), for the whole track. */
export const setSecondLook = (tl: Timeline, compId: string, trackId: string, look: Partial<Pick<SecondCaptions, "size" | "position" | "hidden">>): Timeline =>
  updateTrackCaptions(tl, compId, trackId, (c) => (c.second ? { ...c, second: { ...c.second, ...look } } : c));

export const removeSecond = (tl: Timeline, compId: string, trackId: string): Timeline =>
  updateTrackCaptions(tl, compId, trackId, (c) => {
    if (!c.second) return c;
    const { second: _second, ...rest } = c;
    return rest;
  });

/** The second language becomes the main one. */
export function swapTrackLanguages(tl: Timeline, compId: string, track: CaptionTrack): Timeline {
  const language = trackLanguage(track);
  return updateTrackCaptions(tl, compId, track.trackId, (c) => swapLanguages(c, language));
}

// Files

export interface SubtitleImport extends DecodedText {
  cues: Cue[];
  skipped: number;
  /** Code of the language it's in, when it can be told. */
  language?: string;
}

/** Reads a subtitle file's bytes, in the encoding it's in or the one the user picked. */
export function readSubtitleFile(bytes: Uint8Array, encoding?: string): SubtitleImport {
  const decoded = decodeSubtitle(bytes, encoding);
  const { cues, skipped } = parseSubtitles(decoded.text);
  return { ...decoded, cues, skipped, language: detectSubtitleLanguage(cues.slice(0, 200).map((c) => c.text).join(" ")) };
}

export interface PutSubtitles {
  /** "new": on their own track. "replace": instead of the track's, keeping its look. "second": as the
   *  track's second language. */
  as: "new" | "replace" | "second";
  trackId?: string;
  name?: string;
  language?: string;
  /** A ready-made look for new ones. */
  style?: string;
  /** The composition's pauses, to time the words inside each phrase. */
  pauses?: readonly Range[];
}

const DEFAULT_STYLE = "classic";

/** A file's phrases in the composition. */
export function putSubtitles(tl: Timeline, compId: string, cues: readonly Cue[], options: PutSubtitles): { timeline: Timeline; clipId: string | null } {
  const comp = tl.compositions.find((c) => c.id === compId);
  if (!comp) return { timeline: tl, clipId: null };
  const { trackId, language, pauses } = options;
  const track = comp.tracks.find((t) => t.id === trackId);
  const first = track?.clips.find((c): c is CaptionsClip => c.type === "captions");
  if (options.as === "second" && track && first) {
    const ms = (frames: number) => (frames * 1000) / comp.fps;
    const timeline = updateTrackCaptions(tl, compId, track.id, (c) => {
      const inside = cues.filter((q) => q.startMs < ms(clipEnd(c)) && q.endMs > ms(c.from));
      const { size, position } = c.second ?? {};
      return { ...c, second: { ...(size ? { size } : {}), ...(position ? { position } : {}), ...secondFromCues(inside, language ?? "und", ms(c.from)) } };
    });
    return { timeline, clipId: first.id };
  }
  const captions = captionsFromCues(cues, pauses);
  if (options.as === "replace" && track && first) {
    const { second: _second, language: _language, ...look } = first;
    const clip: CaptionsClip = { ...look, from: 0, durationInFrames: comp.durationInFrames, captions, ...(language ? { language } : {}) };
    const others = track.clips.filter((c) => c.type !== "captions");
    // Titles on the same track keep their place: then the new captions go on one of their own.
    const emptied = { ...tl, compositions: tl.compositions.map((c) => (c.id === compId ? { ...c, tracks: c.tracks.map((t) => (t.id === track.id ? { ...t, clips: others } : t)) } : c)) };
    if (others.length) return { timeline: insertCaptionsClip(emptied, compId, clip), clipId: clip.id };
    return { timeline: { ...emptied, compositions: emptied.compositions.map((c) => (c.id === compId ? { ...c, tracks: c.tracks.map((t) => (t.id === track.id ? { ...t, clips: [clip] } : t)) } : c)) }, clipId: clip.id };
  }
  const def = captionStyleById(options.style ?? DEFAULT_STYLE) ?? captionStyleById(DEFAULT_STYLE)!;
  const bare = clipFromCues([], comp, { name: options.name ?? "Captions", mode: "line", style: { fontFamily: "Inter", fontSize: 1, fontWeight: 400, color: "#fff", align: "center" }, transform: { x: 0, y: 0, scale: 1, rotation: 0 } });
  const clip: CaptionsClip = { ...withCaptionStyle(bare, def, comp), captions, ...(language ? { language } : {}) };
  return { timeline: insertCaptionsClip(tl, compId, clip), clipId: clip.id };
}

/** The text of a subtitle file with the composition's captions. */
export function subtitleText(comp: Composition, options: { which: SubtitleLanguages; format: SubtitleFormat; trackId?: string; range?: [number, number] }): { text: string; count: number } {
  const cues = compositionCues(comp, options);
  return { text: writeSubtitles(cues, options.format), count: cues.length };
}

/** "viaje.es.srt", or "viaje.es-en.srt" with both languages: players read the language from there. */
export function subtitleFileName(name: string, track: CaptionTrack, which: SubtitleLanguages, format: SubtitleFormat): string {
  const first = trackLanguage(track);
  const second = track.clips.find((c) => c.second)?.second?.language;
  const codes = (which === "first" ? [first] : which === "second" ? [second] : [first, second]).filter((c) => c && c !== "und");
  const base = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").replace(/[. ]+$/, "").trim() || "subtitles";
  return `${base}${codes.length ? `.${codes.join("-")}` : ""}.${format}`;
}

// Translating

export interface TranslatorModel {
  name: string;
  ask: AskModel;
}

/** The name of the model that would be asked, to say it before using it; null when there is none. */
export function videoModelName(chat?: string): string | null {
  const source = videoChatModel(chat);
  return source ? getModel(source.modelId, source.settings)?.name ?? null : null;
}

/** The model a chat answers with, ready to be asked, or why there is none. */
export async function translatorModel(chat?: string): Promise<TranslatorModel> {
  const source = videoChatModel(chat);
  const model = source && getModel(source.modelId, source.settings);
  if (!source?.modelId) throw new TranslateError("no-model", "This chat has no model chosen to ask.");
  if (!model) throw new TranslateError("no-model", `This chat's model, "${source.modelId}", isn't available any more: choose another one in the chat.`);
  return {
    name: model.name,
    ask: async (prompt, signal) => {
      // The model clients are heavy, and most people never translate.
      const { askModelOnce } = await import("@/lib/ai");
      return askModelOnce(source.modelId, source.settings, prompt, { effort: "low", signal });
    },
  };
}

/** Puts translations, by the text of each phrase, on every clip of the track. */
export function withTranslations(tl: Timeline, compId: string, trackId: string, language: string, texts: ReadonlyMap<string, string>, from?: string): { timeline: Timeline; missing: Phrase[] } {
  const missing: Phrase[] = [];
  const timeline = updateTrackCaptions(tl, compId, trackId, (clip) => {
    const phrases = phrasesOf(clip.captions);
    const said = phrases.map((p) => texts.get(p.text));
    phrases.forEach((p, i) => {
      if (said[i] === undefined) missing.push(p);
    });
    const { size, position } = clip.second ?? {};
    const keep = { ...(size ? { size } : {}), ...(position ? { position } : {}) };
    return { ...clip, ...(clip.language || !from ? {} : { language: from }), second: secondFromTranslations(phrases, said.map((t) => t ?? ""), language, keep) };
  });
  return { timeline, missing };
}

/** Rounds to catch up with what the user edits while the model works. */
const CATCH_UP = 4;

/** Translates a track and gives the edit that puts it in, which fits the captions as they are then. The
 *  user can go on editing meanwhile: phrases that changed are asked for again. */
export async function translateTrack(o: {
  /** The composition as it is now, or null when it's gone. */
  comp: () => Composition | null;
  trackId: string;
  language: string;
  ask: AskModel;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}): Promise<{ apply: (tl: Timeline, compId: string) => Timeline; count: number }> {
  const texts = new Map<string, string>();
  const phrasesNow = () => {
    const comp = o.comp();
    const track = comp?.tracks.find((t) => t.id === o.trackId);
    return track ? track.clips.flatMap((c) => (c.type === "captions" ? phrasesOf(c.captions) : [])) : [];
  };
  const comp = o.comp();
  const track = comp && captionTrack(comp, comp.tracks.find((t) => t.id === o.trackId)?.clips.find((c) => c.type === "captions")?.id);
  const from = track ? trackLanguage(track) : undefined;
  let count = 0;
  for (let round = 0; round < CATCH_UP; round++) {
    const all = phrasesNow();
    count = all.length;
    const wanted = all.filter((p) => !texts.has(p.text));
    if (wanted.length === 0) break;
    const got = await translatePhrases(wanted, {
      to: subtitleLanguageName(o.language, "en"),
      toWide: isWideLanguage(o.language),
      ask: o.ask,
      signal: o.signal,
      onProgress: (done) => o.onProgress?.(all.length - wanted.length + done, all.length),
    });
    wanted.forEach((p, i) => texts.set(p.text, got[i]));
  }
  if (count === 0) throw new TranslateError("failed", "There are no captions to translate.");
  return { count, apply: (tl, compId) => withTranslations(tl, compId, o.trackId, o.language, texts, from).timeline };
}
