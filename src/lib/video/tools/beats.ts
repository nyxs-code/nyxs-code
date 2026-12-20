// Cutting to the beat of a song: finding its beats, reading them and laying clips out on them.

import { reportToolProgress } from "@/lib/toolProgress";
import * as edits from "@/lib/video/agentEdits";
import { VideoToolError } from "@/lib/video/agentEdits";
import { clipsToCut, cutToBeats, nearestStep, type BeatCut } from "@/lib/video/beatCut";
import { beatsOfClip, isSongClip, songOf, tempoOf, type SongBeats, type SongClip } from "@/lib/video/beats";
import { BeatsNeedDownload, keptSong, searchSong } from "@/lib/video/beatStore";
import { updateClip } from "@/lib/video/timelineOps";
import { clipEnd, type ClipBeats, type Composition, type Timeline } from "@/lib/video/timelineSchema";
import { targetFor, type VideoCallContext, type VideoTarget } from "@/lib/video/videoControl";
import { ensureRuntime } from "./jobs";
import { compOf, edit } from "./shared";
import { type VideoToolResult, type VideoToolDef, type Json, schema } from "./toolDef";

const MAX_LISTED = 200;

function songClip(comp: Composition, id: unknown, t: VideoTarget): SongClip {
  if (id !== undefined) {
    const { clip } = edits.requireClip(comp, id);
    if (!isSongClip(clip)) throw new VideoToolError(`"${String(id)}" has no sound: song_clip_id must be the audio or video clip with the music.`);
    return clip;
  }
  const song = songOf(comp, t.selection());
  if (!song) throw new VideoToolError("There is no song on the timeline: add an audio clip first, or pass song_clip_id.");
  return song;
}

/** The beats of the song, found now if nobody did. */
async function songFor(input: Json, ctx: VideoCallContext, t: VideoTarget, clip: SongClip): Promise<SongBeats> {
  const kept = await keptSong(t.workspace, t.slug, clip.assetId);
  if (kept) return kept;
  await ensureRuntime(ctx.toolCallId);
  try {
    return await searchSong(t.workspace, t.slug, clip.assetId, {
      by: input.without_download === true ? "ear" : "network",
      download: input.download === true,
      signal: ctx.signal,
      onProgress: (s) =>
        reportToolProgress(ctx.toolCallId, `${s.stage === "download" ? "Downloading the beat finder (first use only)" : "Listening for the beats"}${s.progress !== null ? ` ${Math.round(s.progress * 100)}%` : ""}`),
    });
  } catch (e) {
    if (!(e instanceof BeatsNeedDownload)) throw e;
    throw new VideoToolError(
      `Nothing changed yet: finding beats well needs a ${e.mb} MB download, only once on this computer. Tell the user its size and ask; if they agree, call this again with download: true. If they don't, without_download: true finds them with the app's own ear, worse with music that has no drums.`,
    );
  }
}

function howOf(input: Json, was: ClipBeats | undefined, meter: number): ClipBeats {
  const how: ClipBeats = { ...was };
  if (input.tempo !== undefined) {
    if (input.tempo !== "half" && input.tempo !== "normal" && input.tempo !== "double") throw new VideoToolError(`tempo must be half, normal or double, got ${JSON.stringify(input.tempo)}.`);
    if (input.tempo === "normal") delete how.tempo;
    else how.tempo = input.tempo === "half" ? 0.5 : 2;
  }
  if (input.strong_beat !== undefined) {
    const n = Number(input.strong_beat);
    if (!Number.isInteger(n) || n < 1 || n > meter) throw new VideoToolError(`strong_beat must be 1 to ${meter}, got ${JSON.stringify(input.strong_beat)}.`);
    if (n === 1) delete how.strong;
    else how.strong = n - 1;
  }
  return how;
}

const UNCLEAR = "There is no clear rhythm in this song: there is nothing to cut to, and nothing changed. Cut by ear (audio_levels shows where it gets loud) or ask for another song.";

function cutText(cut: BeatCut, compId: string, fps: number): string {
  const clips = cut.timeline.compositions.find((c) => c.id === compId)?.tracks.flatMap((t) => t.clips).filter((c) => cut.clipIds.includes(c.id)) ?? [];
  return [
    `${clips.map((c) => `${c.id} ${c.from}–${clipEnd(c)} (${(c.durationInFrames / fps).toFixed(2)} s)`).join(", ")}.`,
    cut.short.length ? `Without footage for that many beats, so they last fewer: ${cut.short.join(", ")}.` : "",
    cut.past.length ? `The song ends before these, which keep their length: ${cut.past.join(", ")}.` : "",
    cut.ends ? `The picture ends at ${(cut.ends.picture / fps).toFixed(1)} s and the video lasts ${(cut.ends.video / fps).toFixed(1)} s: the end has no picture. Tell the user: more clips, a larger every, or a shorter video and song.` : "",
    cut.stays.length ? `NOT moved, since they go over several clips or there is no room: ${cut.stays.map((s) => `${s.id} ("${s.name}")`).join(", ")}. Tell the user, and check them.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

async function beatsTool(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const action = input.action === undefined ? "find" : String(input.action);
  if (!["find", "cut", "hide"].includes(action)) throw new VideoToolError(`action must be find, cut or hide, got ${JSON.stringify(input.action)}.`);
  const t = await targetFor(ctx);
  const comp = compOf(t);
  const clip = songClip(comp, input.song_clip_id, t);
  if (action === "hide") {
    return edit(ctx, (tl, c) => ({ timeline: updateClip(tl, c, clip.id, { beats: undefined }), clipIds: [clip.id], message: `The beats of "${clip.id}" are hidden, and clips don't snap to them.` }));
  }
  const song = await songFor(input, ctx, t, clip);
  if (!song.clear) return { text: UNCLEAR };
  const how = howOf(input, clip.beats, song.meter);
  const beats = beatsOfClip({ ...clip, beats: how }, song, comp.fps);
  const about = `${tempoOf(song, how)} beats per minute, ${song.meter} per bar${song.by === "ear" ? ", found without the download" : ""}`;
  if (action === "find") {
    const listed = beats.slice(0, MAX_LISTED).map((b) => `${Math.round(b.frame)}${b.strong ? "*" : ""}`).join(" ");
    return edit(ctx, (tl, c) => ({
      timeline: updateClip(tl, c, clip.id, { beats: how }),
      clipIds: [clip.id],
      message: `"${clip.id}": ${about}. Its beats show over the clip, and clips snap to them. Frames of the composition (* strong): ${listed}${beats.length > MAX_LISTED ? ` … ${beats.length} in all` : ""}.`,
    }));
  }
  const ids = Array.isArray(input.clip_ids) ? input.clip_ids.map(String) : [];
  for (const id of ids) edits.requireClip(comp, id);
  const target = clipsToCut(comp, ids.length ? ids : t.selection(), clip.id);
  if (!target?.clips.length) throw new VideoToolError("There are no clips to lay out: pass clip_ids of video, image or scene clips that follow one another on a track.");
  const every = input.every === undefined ? nearestStep(target.clips, beats, song.meter) : Number(input.every);
  if (!Number.isInteger(every) || every < 1 || every > 32) throw new VideoToolError(`every must be a whole number of beats from 1 to 32, got ${JSON.stringify(input.every)}.`);
  const clipIds = target.clips.map((c) => c.id);
  const lay = (tl: Timeline, compId: string): BeatCut => {
    const r = cutToBeats(tl, compId, { clipIds, songId: clip.id, beats, every });
    if (typeof r !== "string") return r;
    throw new VideoToolError(r === "locked" ? `Track "${target.track.name}" is locked.` : r === "no-beats" ? "The song has no beats where it plays." : "Those clips are no longer there.");
  };
  if (input.preview === true) return { text: `Preview, nothing changed (${about}, a cut every ${every}). It would leave: ${cutText(lay(t.timeline(), comp.id), comp.id, comp.fps)}` };
  return edit(ctx, (tl, compId) => {
    const cut = lay(tl, compId);
    return {
      timeline: updateClip(cut.timeline, compId, clip.id, { beats: how }),
      clipIds: cut.clipIds,
      message: `${cut.clipIds.length} clips on "${target.track.name}" cut to the beat (${about}, every ${every}): ${cutText(cut, compId, comp.fps)}`,
    };
  });
}

export const BEAT_TOOLS: VideoToolDef[] = [
  {
    name: "beats",
    description:
      "The beats of a song on the timeline, and cutting to them (the editor's Cut to the beat button). action find: listens to the song once, shows its beats over its clip and lists their frames, strong ones marked; tempo and strong_beat put right a count that came out half, double or off by one. action cut: lays clips that follow one another on a track out on the beats, a cut every N: each keeps where its footage starts and gives or takes at its end, never its speed; its detached sound, titles and captions go with it, later clips keep their distance, and the answer names what couldn't follow. preview: true only says it. action hide: takes the marks away. A song without a clear rhythm is said, and nothing is cut. The first search on a computer needs a small download the user has to accept.",
    inputSchema: schema({
      action: { type: "string", enum: ["find", "cut", "hide"], description: "Default find." },
      song_clip_id: { type: "string", description: "The clip with the music; the selected sound, the music bed or the longest sound by default." },
      clip_ids: { type: "array", items: { type: "string" }, description: "cut: the clips to lay out, with those between them. The selected ones, or the video track with most clips." },
      every: { type: "number", description: "cut: beats between cuts, like 1, 2, 4, 8 or 16; by default the closest to what the clips last now." },
      tempo: { type: "string", enum: ["half", "normal", "double"] },
      strong_beat: { type: "number", description: "Which beat of the bar is the strong one, from 1." },
      preview: { type: "boolean", description: "cut: only say what it would do." },
      download: { type: "boolean", description: "Only once the user agreed to the download the tool told you about." },
      without_download: { type: "boolean", description: "Find them with the app's own ear instead, less reliable." },
    }),
    readOnly: false,
    run: beatsTool,
  },
];
