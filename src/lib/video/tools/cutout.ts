// Taking out what is behind the people of a video or a photo, and texts that go behind them.

import { reportToolProgress } from "@/lib/toolProgress";
import * as edits from "@/lib/video/agentEdits";
import { VideoToolError } from "@/lib/video/agentEdits";
import { editCutout, hasPeople } from "@/lib/video/cutoutEdits";
import { acceptCutoutDownload, cutoutsForRender, lackingCutouts, refreshCutouts, tryCutout } from "@/lib/video/cutoutJobs";
import { targetFor, type VideoCallContext, type VideoTarget } from "@/lib/video/videoControl";
import { ensureRuntime } from "./jobs";
import { readPicture } from "./picture";
import { compOf, edit, frameArg, inComposition } from "./shared";
import { schema, type VideoToolDef } from "./toolDef";

/** The first use downloads what finds the people: the user hears what it weighs before, as in the editor. */
async function allowed(t: VideoTarget, download: boolean): Promise<void> {
  const { downloadMb } = await refreshCutouts(t.workspace, t.slug);
  if (!downloadMb) return;
  if (!download) throw new VideoToolError(`The first time, this downloads ${downloadMb} MB (what finds the people; it runs on this computer and nothing of the video is sent). Tell the user, and call again with download: true if they agree.`);
  acceptCutoutDownload();
}

async function finish(t: VideoTarget, ctx: VideoCallContext): Promise<void> {
  await t.flush();
  await cutoutsForRender(t.workspace, t.slug, t.compositionId(), ctx.signal, (p, left) => reportToolProgress(ctx.toolCallId, `Taking out the background ${Math.round(p * 100)}%${left === null ? "" : `, about ${left} s left`}`));
}

const lasts = (secs: number) => (secs < 90 ? `${secs} s` : `${Math.ceil(secs / 60)} minutes`);

async function statusText(t: VideoTarget): Promise<string> {
  const lacking = await lackingCutouts(t.workspace, t.slug, t.timeline(), t.compositionId());
  if (!lacking.length) return "Every clip that needs it has its people cut out.";
  const made = t.kind === "live" ? "it is made in the background, and a render waits for it" : "it is made when the project is opened or rendered, or now with wait: true";
  return `Still with the background in ${lacking.map((id) => `"${id}"`).join(", ")}: ${made}.`;
}

/** For what draws the project to look at it: which clips are shown with a background they won't have. */
export async function cutoutLine(t: VideoTarget): Promise<string> {
  const lacking = await lackingCutouts(t.workspace, t.slug, t.timeline(), t.compositionId()).catch(() => []);
  return lacking.length ? ` Not taken out yet, so shown with the background: ${lacking.map((id) => `"${id}"`).join(", ")} (cutout status with wait: true finishes it).` : "";
}

export const CUTOUT_TOOLS: VideoToolDef[] = [
  {
    name: "cutout",
    description:
      "Takes out what is behind the people of a video or image clip, without a green screen, and puts texts behind them: the same as the inspector's Remove background. It finds people only, not animals or things, and works on this computer. action try (clip_id; frame or timecode, the playhead by default): shows one frame with only its people, over grey checks, and about how long the whole clip would take; do it first, and when it finds nobody or hardly anybody (far away, in the dark) tell the user instead of going on. remove: behind none (what is on the tracks under it shows), blur (blur 0..1) or color (color); asset_id puts that video or picture behind on a track under it. text_behind: with a video or image clip and text, a big title behind its people; with a text clip, that text goes behind them, and on: false brings it to the front. restore puts the background back. status says what is ready. Each clip is worked on once, in the background, and plays with its background until then; wait: true waits for it (use it before you look at the result), and stopping it keeps what is done. The edges of hair are judged by eye: look at a contact_sheet after.",
    inputSchema: schema(
      {
        action: { type: "string", enum: ["try", "remove", "text_behind", "restore", "status"] },
        clip_id: { type: "string" },
        frame: { type: "number", description: "For try: a frame of the composition inside the clip." },
        timecode: { type: "string" },
        behind: { type: "string", enum: ["none", "blur", "color"] },
        blur: { type: "number", description: "0..1, 0.45 by default. To animate it use keyframe, with the path cutout.blur." },
        color: { type: "string" },
        asset_id: { type: "string" },
        text: { type: "string" },
        on: { type: "boolean" },
        wait: { type: "boolean" },
        download: { type: "boolean", description: "The user was told what the first use downloads and agreed." },
      },
      ["action"],
    ),
    readOnly: false,
    run: async (input, ctx) => {
      const { action } = input;
      const t = await targetFor(ctx);
      if (action === "status") {
        if (input.wait === true) {
          await allowed(t, input.download === true);
          await ensureRuntime(ctx.toolCallId);
          await finish(t, ctx);
        }
        return { text: await statusText(t) };
      }
      if (input.clip_id === undefined) throw new VideoToolError("Pass the clip in clip_id.");
      if (action === "restore") return edit(ctx, (tl, c) => editCutout(tl, c, input));
      if (action === "try") {
        const comp = compOf(t);
        const { clip } = edits.requireClip(comp, input.clip_id);
        if (!hasPeople(clip)) throw new VideoToolError(`"${clip.id}" is a ${clip.type} clip: only a video or a photo has a background to take out.`);
        await allowed(t, input.download === true);
        await ensureRuntime(ctx.toolCallId);
        await t.flush();
        const frame = inComposition(frameArg(input, comp, t.playhead()), comp);
        const tried = await tryCutout(t.workspace, t.slug, t.timeline(), comp, clip, frame, ctx.signal, (p) => reportToolProgress(ctx.toolCallId, `Downloading ${Math.round(p * 100)}%`));
        if (tried.seen === "nobody") return { text: `Nobody was found in "${clip.id}" at that frame. Try another frame where a person shows clearly; if there is nobody in the clip, there is nothing to cut out.` };
        const img = await readPicture(tried.path);
        return {
          text: `${tried.seen === "hardly" ? "Hardly anybody was found: far away or in the dark it doesn't come out well. " : ""}One frame of "${clip.id}" with only its people; the grey checks are where the background was, now out. The whole clip takes ${tried.freeSecs < tried.secs ? `between ${lasts(tried.freeSecs)} and ${lasts(tried.secs)} on this computer: other programs are using it now` : `about ${lasts(tried.secs)} on this computer`}. Nothing was changed.`,
          image: img,
          thumbnail: tried.path,
        };
      }
      const front = action === "text_behind" && input.on === false;
      if (!front) {
        await allowed(t, input.download === true);
        await ensureRuntime(ctx.toolCallId);
      }
      const done = await edit(ctx, (tl, c) => editCutout(tl, c, input));
      if (front) return done;
      if (input.wait === true) await finish(t, ctx);
      return { text: `${done.text} ${await statusText(t)}` };
    },
  },
];
