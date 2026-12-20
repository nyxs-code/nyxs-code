// The sound of the clips: the voice without its noise, at the volume every clip shares.

import { reportToolProgress } from "@/lib/toolProgress";
import * as edits from "@/lib/video/agentEdits";
import { VideoToolError } from "@/lib/video/agentEdits";
import { applySounds, canImprove, DEFAULT_CLEAN, improveSounds, isSoundClip, SoundNeedsDownload, type SoundClip, type SoundStage } from "@/lib/video/clipSound";
import { soundDownloadAccepted } from "@/lib/video/soundSources";
import { targetFor, type VideoCallContext } from "@/lib/video/videoControl";
import { type VideoToolResult, type VideoToolDef, type Json, schema } from "./toolDef";
import { compOf, edit } from "./shared";
import { ensureRuntime } from "./jobs";

const STAGES: Record<SoundStage, string> = {
  waiting: "Waiting for its turn",
  download: "Downloading the voice cleaner (first use only)",
  clean: "Cleaning the voice",
  measure: "Measuring the volume",
  mix: "Preparing the sound",
};

function cleanArg(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (value === true) return DEFAULT_CLEAN;
  if (value === false || value === null) return 0;
  const n = Number(value);
  if (!(n >= 0 && n <= 1)) throw new VideoToolError(`clean must be true, false or an amount from 0 to 1, got ${JSON.stringify(value)}.`);
  return n;
}

async function improveSound(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const clean = cleanArg(input.clean);
  const level = typeof input.level === "boolean" ? input.level : undefined;
  if (clean === undefined && level === undefined) throw new VideoToolError("Say what to do: clean (true, false or 0 to 1) and/or level (true or false).");
  const t = await targetFor(ctx);
  const comp = compOf(t);
  const ids = Array.isArray(input.clip_ids) ? input.clip_ids.map(String) : [];
  let clips: SoundClip[];
  if (input.track_id !== undefined) {
    clips = edits.requireTrack(comp, input.track_id).clips.filter(canImprove);
    if (!clips.length) throw new VideoToolError(`Track ${JSON.stringify(input.track_id)} has no voice to improve: only video and audio clips, and not a music bed.`);
  } else {
    const chosen = ids.length ? ids : t.selection();
    if (!chosen.length) throw new VideoToolError("Pass clip_ids or track_id: nothing is selected.");
    clips = chosen.map((id) => edits.requireClip(comp, id).clip).map((c) => {
      if (!isSoundClip(c)) throw new VideoToolError(`"${c.id}" has no sound: it's a ${c.type} clip.`);
      const { id } = c;
      if (!canImprove(c)) throw new VideoToolError(`"${id}" is a music bed: cleaning would erase it and a voice's volume would make it too loud. Use its volume.`);
      return c;
    });
  }
  await ensureRuntime(ctx.toolCallId);
  const changes = await improveSounds(t.workspace, t.slug, clips, comp.fps, { clean, level }, {
    signal: ctx.signal,
    download: input.download === true || soundDownloadAccepted(),
    onProgress: (p) => reportToolProgress(ctx.toolCallId, `${STAGES[p.stage]}${p.clips > 1 ? ` (${p.clip} of ${p.clips})` : ""}${p.progress !== null ? ` ${Math.round(p.progress * 100)}%` : ""}`),
  }).catch((e: unknown) => {
    if (!(e instanceof SoundNeedsDownload)) throw e;
    throw new VideoToolError(`Nothing changed yet: cleaning a voice needs a ${e.mb} MB download, only once on this computer. Tell the user its size and ask; if they agree, call this again with download: true. level alone needs no download.`);
  });
  return edit(ctx, (tl, compId) => {
    const lines = changes.map((c) => {
      const said = [
        c.sound?.clean ? `${Math.round(c.sound.clean * 100)}% of the noise gone` : "no cleaning",
        c.quiet ? "volume left alone: it's close to silence" : c.sound?.gainDb !== undefined ? `leveled, ${c.sound.gainDb > 0 ? "+" : ""}${c.sound.gainDb} dB` : "its own volume",
      ];
      return `${c.clipId}: ${said.join(", ")}`;
    });
    return { timeline: applySounds(tl, compId, changes), clipIds: changes.map((c) => c.clipId), message: `The sound of ${changes.length} clip${changes.length === 1 ? "" : "s"}, ready in the player and for a render. ${lines.join("; ")}.` };
  });
}

export const SOUND_TOOLS: VideoToolDef[] = [
  {
    name: "improve_sound",
    description:
      "Cleans the voice of video or audio clips (noise, hum, street, and any music behind it, go) and/or brings them to the same loudness, on this computer. The original is never touched and it can be undone or turned off: the editor's \"Improve the sound\" section does the same. Part of the clip's `sound` field; a part you leave out stays as it is. Every clip goes to the same fixed loudness, so the order doesn't matter. The first cleaning on a computer needs a small download the user has to accept. Not for music or sound effects.",
    inputSchema: schema({
      clip_ids: { type: "array", items: { type: "string" }, description: "The selected clips by default." },
      track_id: { type: "string", description: "Every voice of a track instead." },
      clean: { description: `true (${DEFAULT_CLEAN}), false, or how much of the noise goes, 0 to 1. 1 can sound dry.` },
      download: { type: "boolean", description: "Only once the user agreed to the download the tool told you about." },
      level: { type: "boolean", description: "Bring them to the common loudness, or back to their own." },
    }),
    readOnly: false,
    run: improveSound,
  },
];
