// Shorts out of a long video, with the same steps as the editor's "Make shorts…" dialog.

import { getLanguage } from "@/lib/i18n";
import { reportToolProgress } from "@/lib/toolProgress";
import { VideoToolError } from "@/lib/video/agentEdits";
import { assetMs, estimateMinutes, isWhole, readAssetTranscript, stopTranscription, transcribeAsset, TranscriptError, transcriptionOf, transcriptProblem, withLength } from "@/lib/video/assetTranscript";
import { CAPTION_STYLE_IDS, captionStyleById, type CaptionStyleId } from "@/lib/video/captionStyles";
import { lengthRange, momentSentences, momentTimes, sentencesOf, SHORT_LENGTHS, type Moment, type ShortLength } from "@/lib/video/shorts";
import { findMoments, makeShorts, saveMoments, savedMoments, spokenIn } from "@/lib/video/shortsJob";
import { translatorModel } from "@/lib/video/subtitleActions";
import { subtitleLanguageName } from "@/lib/video/subtitleLanguages";
import { TranslateError } from "@/lib/video/subtitleTranslate";
import { formatTranscriptTime } from "@/lib/video/transcript";
import type { Asset } from "@/lib/video/timelineSchema";
import { targetFor, type VideoCallContext, type VideoTarget } from "@/lib/video/videoControl";
import { clip as short, edit, errText } from "./shared";
import { ensureRuntime } from "./jobs";
import { type Json, schema, type VideoToolDef, type VideoToolResult } from "./toolDef";

const ACTIONS = ["transcribe", "stop", "read", "propose", "create"] as const;
/** A call answers within this: the transcription of a long video goes on without it. */
const WAIT_MS = 50_000;

/** `heard`: a sound will do, to be transcribed or read; shorts come out of a video. */
function assetOf(t: VideoTarget, id: unknown, heard: boolean): Asset {
  const { assets, compositions } = t.timeline();
  const videos = assets.filter((a) => a.kind === "video" || (heard && id !== undefined && a.kind === "audio"));
  const used = new Set(compositions.flatMap((c) => c.tracks.flatMap((tr) => tr.clips.flatMap((clip) => (clip.type === "video" ? [clip.assetId] : [])))));
  const asset = id === undefined ? [...videos].sort((a, b) => Number(used.has(b.id)) - Number(used.has(a.id)) || assetMs(b) - assetMs(a))[0] : videos.find((a) => a.id === id);
  if (!asset) throw new VideoToolError(id === undefined ? "The project has no video: import one first." : `There is no video asset ${JSON.stringify(id)}. Videos: ${videos.map((a) => `${a.id} ("${a.name}")`).join(", ") || "none"}.`);
  return asset;
}

const minutes = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

/** Waits a while for the transcript; null when it's still going. */
async function transcriptSoon(t: VideoTarget, asset: Asset, ctx: VideoCallContext): Promise<boolean> {
  const whole = await readAssetTranscript(t.workspace, t.slug, asset.id);
  if (isWhole(whole)) return true;
  const problem = await transcriptProblem(asset);
  if (problem) throw problem;
  await ensureRuntime(ctx.toolCallId);
  const work = transcribeAsset({ workspace: t.workspace, slug: t.slug, asset });
  work.catch(() => undefined);
  const stop = () => stopTranscription(t.workspace, t.slug, asset.id);
  ctx.signal?.addEventListener("abort", stop, { once: true });
  const told = setInterval(() => {
    const now = transcriptionOf(t.workspace, t.slug, asset.id);
    if (now) reportToolProgress(ctx.toolCallId, `Transcribing ${minutes(now.doneMs)} of ${minutes(now.durationMs)}`);
  }, 1000);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work.then(() => true), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), WAIT_MS)))]);
  } finally {
    clearInterval(told);
    clearTimeout(timer);
    ctx.signal?.removeEventListener("abort", stop);
  }
}

const stillGoing = (t: VideoTarget, asset: Asset): VideoToolResult => {
  const now = transcriptionOf(t.workspace, t.slug, asset.id);
  const left = now ? now.durationMs - now.doneMs : assetMs(asset);
  return { text: `Still transcribing "${asset.name}": ${now ? `${minutes(now.doneMs)} of ${minutes(now.durationMs)}` : "starting"}, about ${estimateMinutes(left)} min left. It goes on by itself: call this again to wait for it, or do something else meanwhile. action stop ends it; what it has is kept.` };
};

function lengthArg(value: unknown): ShortLength {
  if (value === undefined) return "30-60";
  if (!SHORT_LENGTHS.includes(value as ShortLength)) throw new VideoToolError(`length must be one of ${SHORT_LENGTHS.join(", ")} (seconds).`);
  return value as ShortLength;
}

const momentLine = (m: Moment, i: number, range: [number, number] | null) =>
  `${i + 1}. "${m.title}" ${minutes(m.startMs)}–${minutes(m.endMs)} (${((m.endMs - m.startMs) / 1000).toFixed(1)} s${range ? `, sentences ${range[0] + 1}–${range[1] + 1}` : ""}): ${m.why}`;

async function propose(input: Json, ctx: VideoCallContext, t: VideoTarget, asset: Asset): Promise<VideoToolResult> {
  const length = lengthArg(input.length);
  const about = typeof input.about === "string" ? input.about : "";
  const count = Math.max(1, Math.min(12, Math.round(Number(input.count) || 6)));
  const model = await translatorModel(ctx.chat);
  if (!(await transcriptSoon(t, asset, ctx))) return stillGoing(t, asset);
  const spoken = await spokenIn({ workspace: t.workspace, slug: t.slug, asset });
  const before = input.more === true ? await savedMoments(t.workspace, t.slug, asset.id) : null;
  const found = await findMoments(spoken, asset, { length, about, count, known: before?.moments, language: subtitleLanguageName(getLanguage(), "en") }, model.ask, {
    signal: ctx.signal,
    onProgress: (done, total) => reportToolProgress(ctx.toolCallId, total > 1 ? `Looking for moments ${done + 1}/${total}` : "Looking for moments"),
  });
  const all = [...(before?.moments ?? []), ...found];
  if (all.length) await saveMoments(t.workspace, t.slug, asset.id, { moments: all, length, about });
  if (!found.length) return { text: before ? `${model.name} found no more good moments than the ${before.moments.length} there were.` : `${model.name} found no moment of "${asset.name}" that works on its own. Read the transcript to choose them yourself, or try another length or about.` };
  const [min, max] = lengthRange(length);
  const outside = found.filter((m) => m.endMs - m.startMs < min * 1000 || m.endMs - m.startMs > max * 1000).length;
  return {
    text: [
      `${model.name} proposes ${found.length} moment(s)${before ? ` more; numbers go on from the ${before.moments.length} there were` : ""}:`,
      ...all.map((m, i) => momentLine(m, i, momentSentences(spoken.sentences, m))).slice(before?.moments.length ?? 0),
      outside ? `${outside} last more or less than asked: the idea needed it.` : "",
      "Nothing was made yet. Show them to the user and make the ones they choose with create, by number or with other sentences.",
    ].filter(Boolean).join("\n"),
  };
}

async function create(input: Json, ctx: VideoCallContext, t: VideoTarget, asset: Asset): Promise<VideoToolResult> {
  const list = input.moments;
  if (!Array.isArray(list) || !list.length || list.length > 20) throw new VideoToolError('Pass moments: 1 to 20 of {"n": 2} (a proposal), or {"first": 41, "last": 55, "title": "…"} (sentences from read).');
  const style = input.style === "none" ? null : input.style === undefined ? undefined : (String(input.style) as CaptionStyleId);
  if (style && !captionStyleById(style)) throw new VideoToolError(`Unknown caption style "${style}". The ids are ${CAPTION_STYLE_IDS.join(", ")}, or none.`);
  const known = await readAssetTranscript(t.workspace, t.slug, asset.id);
  if (!isWhole(known)) throw new VideoToolError(`"${asset.name}" isn't transcribed yet: use action transcribe.`);
  const sentences = sentencesOf(known.words);
  const saved = (await savedMoments(t.workspace, t.slug, asset.id))?.moments ?? [];
  const moments = list.map((raw) => {
    const m = (raw ?? {}) as { n?: unknown; first?: unknown; last?: unknown; start?: unknown; end?: unknown; title?: unknown };
    const proposal = m.n === undefined ? null : saved[Number(m.n) - 1];
    if (m.n !== undefined && !proposal) throw new VideoToolError(`There is no proposal ${String(m.n)}: there are ${saved.length}.`);
    const title = typeof m.title === "string" && m.title.trim() ? m.title.trim() : proposal?.title;
    if (!title) throw new VideoToolError(`Give a title to ${JSON.stringify(raw)}: it names the short and its file.`);
    if (m.start !== undefined || m.end !== undefined) {
      const startMs = Math.round(Number(m.start ?? (proposal ? proposal.startMs / 1000 : NaN)) * 1000);
      const endMs = Math.round(Number(m.end ?? (proposal ? proposal.endMs / 1000 : NaN)) * 1000);
      if (!(startMs >= 0 && endMs >= startMs + 1000 && endMs <= assetMs(asset) + 50)) throw new VideoToolError(`start and end are seconds of the video, a second apart at least and up to ${(assetMs(asset) / 1000).toFixed(1)}, got ${JSON.stringify(raw)}.`);
      return { title, startMs, endMs };
    }
    const [first, last] = [Number(m.first), Number(m.last)];
    const given = m.first !== undefined || m.last !== undefined;
    if (given && !(Number.isInteger(first) && Number.isInteger(last) && first >= 1 && last >= first && last <= sentences.length)) throw new VideoToolError(`first and last must be sentences from 1 to ${sentences.length}, got ${JSON.stringify(raw)}.`);
    if (!given && !proposal) throw new VideoToolError(`${JSON.stringify(raw)} needs n, or first and last.`);
    return { title, ...(given ? momentTimes(sentences, first - 1, last - 1, assetMs(asset)) : { startMs: proposal!.startMs, endMs: proposal!.endMs }) };
  });
  await ensureRuntime(ctx.toolCallId);
  const made = await makeShorts({
    workspace: t.workspace,
    slug: t.slug,
    asset,
    words: known.words,
    moments,
    style,
    follow: input.follow !== false,
    signal: ctx.signal,
    onProgress: (done, total) => reportToolProgress(ctx.toolCallId, done < total ? `Following the face ${done + 1}/${total}` : "Adding them"),
  });
  return edit(ctx, (tl) => {
    const timeline = made.apply(tl);
    const comps = timeline.compositions.filter((c) => made.ids.includes(c.id));
    return {
      timeline,
      message: [
        `Made ${comps.length} short(s), each a composition of its own (1080×1920); the original video and the composition on screen are as they were:`,
        ...comps.map((c) => `- ${c.id} "${c.name}", ${(c.durationInFrames / c.fps).toFixed(1)} s at ${c.fps} fps, ${c.tracks[0].clips.some((k) => k.type === "video" && typeof k.focus?.x === "object") ? "following the face" : "the middle of the picture"}`),
        "Show one with set_view {composition}, look at it with contact_sheet, and fix its words or framing there.",
      ].join("\n"),
    };
  });
}

export const SHORTS_TOOLS: VideoToolDef[] = [
  {
    name: "shorts",
    description:
      "Takes vertical shorts out of a long video of the project (a podcast, a class, a stream; up to 3 hours), as the editor's \"Make shorts…\" does. transcribe listens to the whole file once (its sound is sent to Nyxs' transcription service: say so the first time; about 1 minute for every 12; it's kept, and picked up where it was); a call waits under a minute and says how far it is: call again. read gives what is said as numbered sentences with their times. propose asks the chat's own model for the best moments with a title and why (it uses the user's model: tell them first); more: true adds others without repeating. Or choose them yourself from read. create makes each chosen one a composition of its own: 1080×1920, the face followed, captions on, named as its title. One undo step; the original isn't touched.",
    inputSchema: schema(
      {
        action: { type: "string", enum: [...ACTIONS] },
        asset_id: { type: "string", description: "The video; the longest one in use by default. transcribe and read take a sound too." },
        from_sentence: { type: "integer", description: "read: start there." },
        length: { type: "string", enum: [...SHORT_LENGTHS], description: "propose: seconds, 30-60 by default. A moment may come out a little longer or shorter." },
        about: { type: "string", description: 'propose: what the user is after ("tips", "funny moments").' },
        count: { type: "integer", description: "propose: at most, 6 by default." },
        more: { type: "boolean", description: "propose: others, besides the ones proposed before." },
        moments: {
          type: "array",
          description: "create: {n} takes a proposal; first and last (sentences from read), or start and end (seconds), choose or change its ends; title names it.",
          items: { type: "object", properties: { n: { type: "integer" }, first: { type: "integer" }, last: { type: "integer" }, start: { type: "number" }, end: { type: "number" }, title: { type: "string" } }, additionalProperties: false },
        },
        style: { type: "string", enum: [...CAPTION_STYLE_IDS, "none"], description: "create: the captions' look, shorts by default; none leaves them out." },
        follow: { type: "boolean", description: "create: false keeps the middle of the picture instead of following the face." },
      },
      ["action"],
    ),
    readOnly: false,
    run: async (input, ctx) => {
      const t = await targetFor(ctx);
      try {
        const asset = await withLength(t.workspace, t.slug, assetOf(t, input.asset_id, input.action !== "propose" && input.action !== "create"));
        switch (input.action) {
          case "stop":
            stopTranscription(t.workspace, t.slug, asset.id);
            return { text: `Stopped transcribing "${asset.name}". What it had is kept.` };
          case "transcribe": {
            if (!(await transcriptSoon(t, asset, ctx))) return stillGoing(t, asset);
            const { words, sentences } = await spokenIn({ workspace: t.workspace, slug: t.slug, asset });
            return { text: `"${asset.name}" (${asset.id}) is transcribed: ${words.length} words in ${sentences.length} sentences over ${minutes(assetMs(asset))}. Use read or propose.` };
          }
          case "read": {
            const known = await readAssetTranscript(t.workspace, t.slug, asset.id);
            if (!isWhole(known)) throw new VideoToolError(`"${asset.name}" isn't transcribed yet: use action transcribe.`);
            const sentences = sentencesOf(known.words);
            const from = Math.max(1, Math.round(Number(input.from_sentence) || 1));
            return { text: short(`${sentences.length} sentences of "${asset.name}", from ${from}. If the list is cut, go on with from_sentence.\n${sentences.slice(from - 1).map((s, i) => `${from + i}. ${formatTranscriptTime(s.startMs)} (${((s.endMs - s.startMs) / 1000).toFixed(1)} s) ${s.text}`).join("\n")}`) };
          }
          case "propose": return await propose(input, ctx, t, asset);
          case "create": return await create(input, ctx, t, asset);
          default: throw new VideoToolError(`action must be one of ${ACTIONS.join(", ")}.`);
        }
      } catch (e) {
        if (e instanceof VideoToolError || ctx.signal?.aborted) throw e;
        if (e instanceof TranslateError || e instanceof TranscriptError) throw new VideoToolError(e.message);
        throw new VideoToolError(errText(e));
      }
    },
  },
];
