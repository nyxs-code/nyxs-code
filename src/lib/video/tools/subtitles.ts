// Subtitle files and the captions' second language, the same functions the editor's Subtitles tab uses.

import { invoke } from "@/lib/ipc";
import { reportToolProgress } from "@/lib/toolProgress";
import * as edits from "@/lib/video/agentEdits";
import { VideoToolError } from "@/lib/video/agentEdits";
import { compositionPauses } from "@/lib/video/captionAudio";
import { CAPTION_STYLE_IDS, captionStyleById } from "@/lib/video/captionStyles";
import type { SubtitleLanguages } from "@/lib/video/captionLanguages";
import { captionTrack, putSubtitles, readSubtitleFile, removeSecond, setSecondLook, subtitleFileName, subtitleText, swapTrackLanguages, trackLanguage, trackPhrases, translateTrack, translatorModel, withTranslations, type CaptionTrack, type PutSubtitles } from "@/lib/video/subtitleActions";
import { SubtitleFileError, type SubtitleFormat } from "@/lib/video/subtitleFile";
import { subtitleLanguageCode } from "@/lib/video/subtitleLanguages";
import { TranslateError } from "@/lib/video/subtitleTranslate";
import { formatTranscriptTime } from "@/lib/video/transcript";
import type { Composition, SecondCaptions, Timeline } from "@/lib/video/timelineSchema";
import { writeSubtitleFile } from "@/lib/video/videoApi";
import { targetFor, type VideoCallContext, type VideoTarget } from "@/lib/video/videoControl";
import { absolute, clip as short, compOf, edit, errText } from "./shared";
import { ensureRuntime } from "./jobs";
import { type Json, schema, type VideoToolDef, type VideoToolResult } from "./toolDef";

const ACTIONS = ["import", "export", "read", "translate", "set_translation", "look", "swap", "remove_second"] as const;

function trackOf(comp: Composition, clipId: unknown): CaptionTrack {
  if (clipId !== undefined) {
    const { clip } = edits.requireClip(comp, clipId);
    if (clip.type !== "captions") throw new VideoToolError(`"${clip.id}" is ${clip.type}, not captions.`);
  }
  const track = captionTrack(comp, typeof clipId === "string" ? clipId : undefined);
  if (!track) throw new VideoToolError("The composition has no captions: make them with captions, or import a file.");
  return track;
}

function languageArg(value: unknown): string {
  const code = typeof value === "string" ? subtitleLanguageCode(value) : null;
  if (!code) throw new VideoToolError(`Pass language as a code or its English name ("fr", "French"), got ${JSON.stringify(value)}.`);
  return code;
}

async function importFile(input: Json, ctx: VideoCallContext, t: VideoTarget): Promise<VideoToolResult> {
  if (typeof input.path !== "string" || !input.path.trim()) throw new VideoToolError("Pass path: the .srt or .vtt file.");
  const path = absolute(ctx, t.workspace, input.path.trim());
  if (!/\.(srt|vtt)$/i.test(path)) throw new VideoToolError(`"${path}" isn't a .srt or .vtt file.`);
  const style = typeof input.style === "string" && input.style ? input.style : undefined;
  if (style && !captionStyleById(style)) throw new VideoToolError(`Unknown caption style "${style}". The ids are ${CAPTION_STYLE_IDS.join(", ")}.`);
  const comp = compOf(t);
  const existing = captionTrack(comp, typeof input.captions_clip_id === "string" ? input.captions_clip_id : undefined);
  const as = (input.as ?? (existing ? undefined : "new")) as PutSubtitles["as"] | undefined;
  if (!as) throw new VideoToolError(`There are captions already (track "${existing!.trackId}"): pass as "second" (this file is another language, shown with them), "replace" or "new" (a track of its own).`);
  if (as !== "new") trackOf(comp, input.captions_clip_id);
  const bytes = new Uint8Array(await invoke<ArrayBuffer>("agent_read_media_bytes", { path, scope: null }));
  let read: ReturnType<typeof readSubtitleFile>;
  try {
    read = readSubtitleFile(bytes, typeof input.encoding === "string" && input.encoding ? input.encoding : undefined);
  } catch (e) {
    if (e instanceof SubtitleFileError) throw new VideoToolError(e.message);
    if (e instanceof RangeError) throw new VideoToolError(`Unknown encoding "${String(input.encoding)}": use a name like windows-1252, windows-1251 or shift_jis.`);
    throw e;
  }
  const language = input.language === undefined ? read.language : languageArg(input.language);
  if (as === "second" && !language) throw new VideoToolError("Pass language: which language this file is in can't be told from its text.");
  if (as !== "second") await ensureRuntime(ctx.toolCallId);
  const pauses = as === "second" ? [] : await compositionPauses(t.workspace, t.slug, t.timeline(), comp, ctx.signal);
  const late = read.cues.filter((c) => c.startMs >= (comp.durationInFrames * 1000) / comp.fps).length;
  return edit(ctx, (tl, compId) => {
    const put = putSubtitles(tl, compId, read.cues, { as, trackId: existing?.trackId, language, style, name: path.replace(/^.*[\\/]/, "").replace(/\.\w+$/, ""), pauses });
    return {
      timeline: put.timeline,
      clipIds: put.clipId ? [put.clipId] : [],
      select: put.clipId ? [put.clipId] : undefined,
      message: [
        `Imported ${read.cues.length} phrases${language ? ` in ${language}` : ""} as ${as === "second" ? "the second language of" : as === "replace" ? "the new captions of" : "captions clip"} "${put.clipId}".`,
        read.sure ? "" : `The file doesn't say its encoding and was read as ${read.encoding}: check its accents in the first phrases, and import again with encoding if they're wrong: ${read.cues.slice(0, 3).map((c) => JSON.stringify(c.text)).join(", ")}.`,
        read.skipped ? `${read.skipped} entries had no text or an unreadable time and were left out.` : "",
        late ? `${late} phrases start after the composition ends: they're kept in the clip but don't show.` : "",
        as === "second" ? "" : pauses.length ? "Each phrase keeps the file's times; its words were placed by the pauses of the sound." : "Each phrase keeps the file's times; its words share them by their length.",
      ].filter(Boolean).join("\n"),
    };
  });
}

async function exportFile(input: Json, ctx: VideoCallContext, t: VideoTarget): Promise<VideoToolResult> {
  const comp = compOf(t);
  const track = trackOf(comp, input.captions_clip_id);
  const path = typeof input.path === "string" && input.path.trim() ? absolute(ctx, t.workspace, input.path.trim()) : undefined;
  const named = path && /\.(srt|vtt)$/i.exec(path)?.[1].toLowerCase();
  if (path && !named) throw new VideoToolError("path must end in .srt or .vtt.");
  const format = (named ?? input.format ?? "srt") as SubtitleFormat;
  const which = (input.languages ?? "first") as SubtitleLanguages;
  if (which !== "first" && !track.clips.some((c) => c.second)) throw new VideoToolError("These captions have no second language: use translate, or import one.");
  const dest = path ?? `${t.workspace.replace(/[\\/]+$/, "")}/videos/${t.slug}/out/${subtitleFileName(comp.id === "Main" ? t.slug : `${t.slug}-${comp.id}`, track, which, format)}`;
  const { inPoint, outPoint } = t.inOut();
  const range: [number, number] | undefined = input.in_out === true && (inPoint !== null || outPoint !== null) ? [inPoint ?? 0, outPoint ?? comp.durationInFrames] : undefined;
  const { text, count } = subtitleText(comp, { which, format, trackId: track.trackId, range });
  if (!count) throw new VideoToolError("There is nothing said in that part: no file was written.");
  await writeSubtitleFile(dest, text, false);
  return { text: `Saved ${count} phrases to ${dest} (UTF-8). Its times are the finished video's${range ? `, from frame ${range[0]}, which is 0 in the file` : ""}.` };
}

function readPhrases(input: Json, t: VideoTarget): VideoToolResult {
  const comp = compOf(t);
  const track = trackOf(comp, input.captions_clip_id);
  const list = trackPhrases(track, comp.fps);
  const from = Math.max(1, Math.round(Number(input.from_phrase) || 1));
  const second = track.clips.find((c) => c.second)?.second;
  const lines = list.slice(from - 1).map((p, i) => `${from + i}. ${formatTranscriptTime(p.atMs)} (${((p.endMs - p.startMs) / 1000).toFixed(1)} s) ${p.text.replace(/\n/g, " / ")}${second ? ` => ${p.second ?? "(no translation)"}` : ""}`);
  return { text: short(`${list.length} phrases of track "${track.trackId}" (captions ${track.clips.map((c) => c.id).join(", ")}), language ${trackLanguage(track) ?? "unknown"}${second ? `, second language ${second.language}${second.hidden ? " (hidden)" : ""}` : ""}.\n${lines.join("\n")}`) };
}

async function translate(input: Json, ctx: VideoCallContext, t: VideoTarget): Promise<VideoToolResult> {
  const language = languageArg(input.language);
  const comp = compOf(t);
  const track = trackOf(comp, input.captions_clip_id);
  try {
    const { ask, name } = await translatorModel(ctx.chat);
    let last = comp;
    const { apply, count } = await translateTrack({
      comp: () => (last = t.timeline().compositions.find((c) => c.id === comp.id) ?? last),
      trackId: track.trackId,
      language,
      ask,
      signal: ctx.signal,
      onProgress: (done, total) => reportToolProgress(ctx.toolCallId, `Translating ${done}/${total}`),
    });
    return edit(ctx, (tl) => ({
      timeline: apply(tl, comp.id),
      clipIds: track.clips.map((c) => c.id),
      message: `Translated ${count} phrases into ${language} with ${name}, shown as a second language under the first. Read them with action read, and fix one with set_translation.`,
    }));
  } catch (e) {
    if (e instanceof TranslateError) throw new VideoToolError(`${e.message} Nothing was changed.${e.reason === "no-model" ? "" : " You can translate them yourself: read, then set_translation."}`);
    throw e;
  }
}

function setTranslation(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const language = languageArg(input.language);
  const lines = input.lines;
  if (!Array.isArray(lines) || !lines.length) throw new VideoToolError('Pass lines: [{"n": 1, "text": "…"}, …], with the numbers read gives.');
  return edit(ctx, (tl, compId) => {
    const comp = edits.requireComp(tl, compId);
    const track = trackOf(comp, input.captions_clip_id);
    const phrases = trackPhrases(track, comp.fps);
    const same = track.clips.some((c) => c.second?.language === language);
    // By the phrase's text, as everything else puts them: what isn't given keeps the translation it had.
    const texts = new Map<string, string>(same ? phrases.flatMap((p) => (p.second ? [[p.text, p.second] as const] : [])) : []);
    for (const raw of lines) {
      const { n, text } = (raw ?? {}) as { n?: unknown; text?: unknown };
      const p = phrases[Number(n) - 1];
      if (!p || typeof text !== "string" || !text.trim()) throw new VideoToolError(`Line ${JSON.stringify(raw)} isn't {n, text} with n from 1 to ${phrases.length}: read gives the numbers.`);
      texts.set(p.text, text.trim());
    }
    const { timeline, missing } = withTranslations(tl, compId, track.trackId, language, texts, trackLanguage(track));
    return {
      timeline,
      clipIds: track.clips.map((c) => c.id),
      message: `Set ${lines.length} translations into ${language}.${missing.length ? ` ${missing.length} phrases still have none and show only the first language.` : " Every phrase has one."}`,
    };
  });
}

/** An edit of the track that only needs to know which one. */
const onTrack = (input: Json, ctx: VideoCallContext, fn: (tl: Timeline, compId: string, track: CaptionTrack) => Timeline, message: string) =>
  edit(ctx, (tl, compId) => {
    const track = trackOf(edits.requireComp(tl, compId), input.captions_clip_id);
    if (!track.clips.some((c) => c.second)) throw new VideoToolError("These captions have no second language: use translate, set_translation or import.");
    return { timeline: fn(tl, compId, track), clipIds: track.clips.map((c) => c.id), message };
  });

function look(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const size = input.size === undefined ? undefined : Number(input.size);
  if (size !== undefined && !(size >= 0.3 && size <= 2)) throw new VideoToolError("size is next to the first language's, 0.3 to 2 (0.72 by default).");
  const patch: Partial<Pick<SecondCaptions, "size" | "position" | "hidden">> = {
    ...(size !== undefined ? { size } : {}),
    ...(input.position === "above" || input.position === "below" ? { position: input.position } : {}),
    ...(typeof input.hidden === "boolean" ? { hidden: input.hidden || undefined } : {}),
  };
  if (!Object.keys(patch).length) throw new VideoToolError("Pass size, position or hidden.");
  return onTrack(input, ctx, (tl, compId, track) => setSecondLook(tl, compId, track.trackId, patch), "Changed how the second language looks.");
}

export const SUBTITLE_TOOLS: VideoToolDef[] = [
  {
    name: "subtitles",
    description:
      "Subtitle files and a second language for the composition's captions, as the editor's Subtitles tab does them. import a .srt or .vtt (as new captions, replacing them, or as their second language); export one (languages first, second or both; times are the finished video's, cuts and speed included); read the captions as numbered phrases with their translation; translate them with the chat's own model (it uses the user's model: say so before a long one) or set_translation to write them yourself; look sets the second language's size, position and hidden; swap makes it the main one; remove_second takes it off. Each change is one undo step. The first language's look is update_clip's and captions'.",
    inputSchema: schema(
      {
        action: { type: "string", enum: [...ACTIONS] },
        captions_clip_id: { type: "string", description: "Its track's captions; the first track with captions by default." },
        path: { type: "string", description: "import: the file. export: where to save it; the project's out/ folder by default." },
        as: { type: "string", enum: ["new", "replace", "second"], description: "import: needed when there are captions already." },
        language: { type: "string", description: 'A code or English name ("fr"). translate and set_translation: the target. import: the file\'s, when it can\'t be told.' },
        encoding: { type: "string", description: "import: only when the letters came out wrong, like windows-1251." },
        style: { type: "string", enum: [...CAPTION_STYLE_IDS], description: "import as new: a ready-made look, classic by default." },
        languages: { type: "string", enum: ["first", "second", "both"], description: "export, default first." },
        format: { type: "string", enum: ["srt", "vtt"], description: "export, default srt." },
        in_out: { type: "boolean", description: "export: only the in/out range, from 0." },
        from_phrase: { type: "integer", description: "read: start there." },
        lines: { type: "array", items: { type: "object", properties: { n: { type: "integer" }, text: { type: "string" } }, required: ["n", "text"], additionalProperties: false }, description: "set_translation: read's numbers; the phrases left out keep what they had." },
        size: { type: "number", description: "look: next to the first language's, default 0.72." },
        position: { type: "string", enum: ["below", "above"] },
        hidden: { type: "boolean", description: "look: keep it without showing it in the video." },
      },
      ["action"],
    ),
    readOnly: false,
    run: async (input, ctx) => {
      const t = await targetFor(ctx);
      try {
        switch (input.action) {
          case "import": return await importFile(input, ctx, t);
          case "export": return await exportFile(input, ctx, t);
          case "read": return readPhrases(input, t);
          case "translate": return await translate(input, ctx, t);
          case "set_translation": return await setTranslation(input, ctx);
          case "look": return await look(input, ctx);
          case "swap": return await onTrack(input, ctx, swapTrackLanguages, "The second language is now the main one, and the other its second.");
          case "remove_second": return await onTrack(input, ctx, (tl, compId, track) => removeSecond(tl, compId, track.trackId), "Removed the second language.");
          default: throw new VideoToolError(`action must be one of ${ACTIONS.join(", ")}.`);
        }
      } catch (e) {
        if (e instanceof VideoToolError || ctx.signal?.aborted) throw e;
        throw new VideoToolError(errText(e));
      }
    },
  },
];
