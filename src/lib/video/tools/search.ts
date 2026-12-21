// Finding a moment inside the footage, and separating a clip into its shots: the Media tab's search and the
// clip menu's "Split into shots…".

import { formatDuration } from "@/components/video/timecode";
import { reportToolProgress } from "@/lib/toolProgress";
import * as edits from "@/lib/video/agentEdits";
import { VideoToolError } from "@/lib/video/agentEdits";
import { isWhole, readAssetTranscript } from "@/lib/video/assetTranscript";
import { captionLines, placeOf, searchNames, searchSaid, stretchOf, transcriptLines } from "@/lib/video/footageSearch";
import { alike, EyesNeedDownload, look, lookMinutes } from "@/lib/video/pictureSearch";
import { shotFrames, shotsOfClip, splitIntoShots } from "@/lib/video/shots";
import { locateClip } from "@/lib/video/timelineOps";
import type { Asset, Composition } from "@/lib/video/timelineSchema";
import { targetFor, type VideoCallContext, type VideoTarget } from "@/lib/video/videoControl";
import { lookedAt } from "@/lib/video/videoApi";
import { ensureRuntime } from "./jobs";
import { clip as short, compOf, edit } from "./shared";
import { type Json, schema, type VideoToolDef, type VideoToolResult } from "./toolDef";

const clock = (secs: number) => formatDuration(Math.floor(secs), 1);
const secondsOf = (a: Asset) => (a.durationInFrames ?? 0) / (a.fps || 30);

/** What add_clip needs to take that piece of the file. */
const pieceOf = (comp: Composition, fromMs: number, toMs: number) => {
  const from = Math.max(0, Math.floor((fromMs * comp.fps) / 1000));
  return `trimStart ${from}, durationInFrames ${Math.max(1, Math.ceil((toMs * comp.fps) / 1000) - from)}`;
};
const placeText = (place: { clipId: string; frame: number } | null) => (place ? `in the composition at frame ${place.frame} (clip ${place.clipId})` : "not in the composition");

async function saidText(t: VideoTarget, comp: Composition, query: string, most: number): Promise<string> {
  const { assets } = t.timeline();
  const speaking = assets.filter((a) => a.kind === "video" || a.kind === "audio");
  const transcripts = await Promise.all(speaking.map((a) => readAssetTranscript(t.workspace, t.slug, a.id).catch(() => null)));
  const lines = [...speaking.flatMap((a, i) => (transcripts[i] ? transcriptLines(a.id, transcripts[i]) : [])), ...captionLines(comp)];
  const { hits, total } = searchSaid(lines, query, comp, most);
  const nameOf = (id?: string) => assets.find((a) => a.id === id)?.name ?? "";
  const names = searchNames(assets, query);
  const unheard = speaking.filter((_, i) => !isWhole(transcripts[i]));
  return [
    total ? `Said ${total} time(s)${total > hits.length ? `, the first ${hits.length}` : ""}:` : "Nobody says it in what has been transcribed, nor do the captions.",
    ...hits.map((h) => {
      const text = h.parts.map((p) => p.text).join("");
      if (!h.assetId) return `- captions ${h.captionsId}: "${text}", ${placeText(h.place)}`;
      const { fromMs, toMs } = stretchOf(h);
      return `- ${h.assetId} ("${nameOf(h.assetId)}") at ${clock(h.atMs / 1000)}: "${text}". ${placeText(h.place)}; that piece: ${pieceOf(comp, fromMs, toMs)}`;
    }),
    names.length ? `Files with it in their name: ${names.map(({ asset }) => `${asset.id} ("${asset.name}")`).join(", ")}.` : "",
    unheard.length
      ? `Not transcribed yet, so nothing said there was searched: ${unheard.map((a) => `${a.id} ("${a.name}", ${clock(secondsOf(a))})`).join(", ")}. shorts with action transcribe and the asset_id does it; its sound goes to Nyxs' service, so only when the user wants it.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function picturesText(t: VideoTarget, comp: Composition, query: string, input: Json, ctx: VideoCallContext): Promise<string> {
  const { assets } = t.timeline();
  const seen = assets.filter((a) => (a.kind === "video" || a.kind === "image") && !/\.svg$/i.test(a.src));
  if (!seen.length) return "The project has no videos or photos to look at.";
  const { downloadMb, ready } = await lookedAt(t.workspace, t.slug);
  const left = seen.filter((a) => !ready.includes(a.id));
  if (downloadMb > 0 && input.download !== true) {
    throw new VideoToolError(
      `Nothing was searched by picture yet: it needs a ${downloadMb} MB download, only once on this computer, and then everything is done here. Tell the user its size and ask; if they agree, call this again with download: true.`,
    );
  }
  await ensureRuntime(ctx.toolCallId);
  let failed: { id: string; error: string }[] = [];
  if (left.length || downloadMb > 0) {
    const minutes = lookMinutes(left.reduce((n, a) => n + (secondsOf(a) || 2), 0));
    failed = await look(t.workspace, t.slug, {
      download: input.download === true,
      signal: ctx.signal,
      onProgress: (stage, p) =>
        reportToolProgress(ctx.toolCallId, stage.startsWith("waiting") ? "Waiting: the user plays the video, or memory is short" : `${stage === "download" ? "Downloading what looks at the pictures (first use only)" : `Looking at the footage (about ${minutes} min)`}${p !== null ? ` ${Math.round(p * 100)}%` : ""}`),
    });
  }
  const moments = await alike(t.workspace, t.slug, query, ctx.signal);
  return [
    moments.length ? `What looks most like "${query}", the closest first (a likeness, not a certainty: look at a frame before using one):` : `Nothing in the footage looks like "${query}".`,
    ...moments.map((m) => {
      const asset = assets.find((a) => a.id === m.id);
      if (asset?.kind !== "video") return `- ${m.id} ("${asset?.name ?? ""}"), a photo, ${m.score}`;
      return `- ${m.id} ("${asset.name}") at ${clock(m.secs)}, ${m.score}, ${placeText(placeOf(comp, m.id, m.secs * 1000))}; that piece: ${pieceOf(comp, m.secs * 1000 - 1000, m.secs * 1000 + 4000)}`;
    }),
    failed.length ? `These couldn't be looked at: ${failed.map((f) => `${f.id} (${f.error})`).join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function searchFootage(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (!query) throw new VideoToolError("Pass query: the words to look for.");
  const by = input.by ?? "said";
  if (by !== "said" && by !== "picture") throw new VideoToolError(`by must be said or picture, got ${JSON.stringify(input.by)}.`);
  const most = Math.max(1, Math.min(100, Math.round(Number(input.limit) || 20)));
  const t = await targetFor(ctx);
  const comp = compOf(t);
  try {
    return { text: short(by === "said" ? await saidText(t, comp, query, most) : await picturesText(t, comp, query, input, ctx)) };
  } catch (e) {
    if (e instanceof EyesNeedDownload) throw new VideoToolError(`Searching by picture needs a ${e.mb} MB download: ask the user, then call this with download: true.`);
    throw e;
  }
}

async function splitShots(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const t = await targetFor(ctx);
  const comp = compOf(t);
  const { clip, track } = edits.requireClip(comp, input.clip_id);
  if (clip.type !== "video") throw new VideoToolError(`"${clip.id}" is ${clip.type}: only a video clip has shots.`);
  if (track.locked && input.preview !== true) throw new VideoToolError(`Track "${track.name}" is locked.`);
  await ensureRuntime(ctx.toolCallId);
  const shots = await shotsOfClip(t.workspace, t.slug, clip, comp.fps, {
    signal: ctx.signal,
    onProgress: (_, p) => reportToolProgress(ctx.toolCallId, `Looking for the cuts${p !== null ? ` ${Math.round(p * 100)}%` : ""}`),
  });
  const fades = input.fades === true;
  const frames = shotFrames(clip, comp.fps, shots, fades);
  const others = fades ? 0 : shotFrames(clip, comp.fps, { cuts: [], fades: shots.fades }, true).length;
  const more = others ? ` There are also ${others} fade(s) between shots: fades: true cuts in the middle of each.` : "";
  if (!frames.length) return { text: `"${clip.id}" is a single shot: there is nothing to split.${more}` };
  if (input.preview === true) return { text: `"${clip.id}" has ${frames.length + 1} shots; new ones start at frames ${frames.join(", ")}. Nothing changed.${more}` };
  return edit(ctx, (tl, compId) => {
    const now = tl.compositions.find((c) => c.id === compId);
    const there = now && locateClip(now, clip.id)?.clip;
    if (there?.type !== "video") throw new VideoToolError(`"${clip.id}" is no longer there.`);
    const cut = splitIntoShots(tl, compId, clip.id, shotFrames(there, comp.fps, shots, fades));
    return { timeline: cut.timeline, clipIds: cut.clipIds, message: `"${clip.id}" is now ${cut.clipIds.length} clips, one for each shot: ${cut.clipIds.join(", ")}. Its detached sound, the titles and the captions stayed where they were.${more}` };
  });
}

export const SEARCH_TOOLS: VideoToolDef[] = [
  {
    name: "search_footage",
    description:
      "Finds a moment inside the project's footage, as the Media tab's search does. by said (default): the words in what has been transcribed and in the captions, and files with that name; instant. by picture: the moments that look most like the words, in any language, done on this computer: the first time it looks at all the footage (about a tenth of its length) and needs a download the user has to accept. Each result says where it is in the file and in the composition, and the trimStart and durationInFrames to add just that piece with add_clip. It never transcribes by itself: it says which files it couldn't search.",
    inputSchema: schema(
      {
        query: { type: "string", description: "The words said, or what is seen: 'a red car at night'." },
        by: { type: "string", enum: ["said", "picture"] },
        limit: { type: "number", description: "said: how many moments to list, 20 by default." },
        download: { type: "boolean", description: "picture: only once the user agreed to the download the tool told you about." },
      },
      ["query"],
    ),
    readOnly: true,
    run: searchFootage,
  },
  {
    name: "split_shots",
    description:
      "Cuts a video clip where its footage changes shot (the clip menu's Split into shots): for a clip that is already an edit, to move or drop its shots one by one. One undo step; nothing else on the timeline moves. preview: true only says where. Fades between shots are told apart and only cut with fades: true.",
    inputSchema: schema({ clip_id: { type: "string" }, fades: { type: "boolean" }, preview: { type: "boolean" } }, ["clip_id"]),
    readOnly: false,
    run: splitShots,
  },
];
