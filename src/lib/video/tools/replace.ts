// Changing the file of a clip that is already edited.

import { VideoToolError } from "@/lib/video/agentEdits";
import { applySounds, improveSounds, isSoundClip } from "@/lib/video/clipSound";
import { REPLACE_FITS, REPLACE_IF_SHORT, replaceMedia } from "@/lib/video/replaceMedia";
import { soundDownloadAccepted } from "@/lib/video/soundSources";
import { newId, type Asset } from "@/lib/video/timelineSchema";
import { importMedia } from "@/lib/video/videoApi";
import { targetFor, type VideoCallContext } from "@/lib/video/videoControl";
import { type Json, type VideoToolDef, type VideoToolResult, schema } from "./toolDef";
import { absolute, compOf, edit, errText, silentLine } from "./shared";
import { ensureRuntime } from "./jobs";

/** Replaces, and measures the new file where the clip's volume was matched to the others', all in one
 *  undo step. */
async function replace(input: Json, ctx: VideoCallContext, asset?: Asset): Promise<VideoToolResult> {
  const step: VideoCallContext = { ...ctx, txn: ctx.txn ?? `replace-${newId("t")}` };
  let leveled: string[] = [];
  const done = await edit(step, (tl, c) => {
    const r = replaceMedia(tl, c, input, asset);
    leveled = r.leveled ?? [];
    return r;
  });
  if (!leveled.length) return done;
  const t = await targetFor(ctx);
  const comp = compOf(t);
  const clips = comp.tracks.flatMap((tr) => tr.clips).filter(isSoundClip).filter((c) => leveled.includes(c.id));
  try {
    await ensureRuntime(ctx.toolCallId);
    // The measuring reads the new file's place from timeline.json.
    await t.flush();
    const changes = await improveSounds(t.workspace, t.slug, clips, comp.fps, { level: true }, { signal: ctx.signal, download: soundDownloadAccepted() });
    const level = await edit(step, (tl) => ({ timeline: applySounds(tl, comp.id, changes), message: `Measured again on the new file, at the volume the clips share: ${leveled.join(", ")}.` }));
    return { text: `${done.text}\n${level.text}` };
  } catch (e) {
    return { text: `${done.text}\nThe volume of ${leveled.join(", ")} couldn't be measured on the new file (${errText(e)}), so it plays at its own: improve_sound with level: true tries again.` };
  }
}

export const REPLACE_TOOLS: VideoToolDef[] = [
  {
    name: "replace_media",
    description:
      "Changes the video, picture or sound that clips play and keeps all the rest: place, length, framing, effects, keyframes, transitions, volume. The same as Replace in the editor: use it instead of deleting a clip and adding another. The new file is an asset (asset_id) or one from disk (path), imported in the same undo step. Several clips cut from one file can change together. It starts at the beginning of the new file unless it is as long as the old one (another version of it) or start_seconds says where.",
    inputSchema: schema(
      {
        clip_ids: { type: "array", items: { type: "string" } },
        asset_id: { type: "string", description: "The new file, when it's already in the project." },
        path: { type: "string", description: "Or a file to bring in." },
        start_seconds: { type: "number", description: "Second of the new file to start at." },
        if_short: { type: "string", enum: [...REPLACE_IF_SHORT], description: "When the new file is shorter than the clip: gap (default: the clip gets shorter, nothing else moves), slow (plays it slower to fill its place, down to 0.5x) or close (later clips on the track move left)." },
        fit: { type: "string", enum: [...REPLACE_FITS], description: "How the picture fills the frame; the clip's own when left out." },
      },
      ["clip_ids"],
    ),
    readOnly: false,
    run: async (input, ctx) => {
      if ((typeof input.path === "string") === (typeof input.asset_id === "string")) throw new VideoToolError("Pass either asset_id or path, the new file.");
      if (typeof input.path !== "string") return replace(input, ctx);
      const t = await targetFor(ctx);
      // What can't be replaced is refused before a file is copied into the project.
      const kind = /\.(png|jpe?g|gif|webp|svg)$/i.test(input.path) ? "image" : /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(input.path) ? "audio" : "video";
      replaceMedia(t.timeline(), t.compositionId(), input, { id: "asset-checking", kind, src: "media/checking", name: "checking" });
      await ensureRuntime(ctx.toolCallId);
      const [asset] = await importMedia(t.workspace, t.slug, [absolute(ctx, t.workspace, input.path)]);
      if (!asset) throw new VideoToolError("The file couldn't be imported.");
      const done = await replace(input, ctx, asset);
      return { ...done, text: `${done.text}${await silentLine(t, [asset])}` };
    },
  },
];
