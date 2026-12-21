// The open project as text, for the agent.

import { getRenderJobs, type RenderJob } from "@/components/video/render/renderJobs";
import { type Clip, type Composition, clipEnd } from "@/lib/video/timelineSchema";
import { motionText } from "@/lib/video/motionEdits";
import { selectionOf, selectionText } from "@/lib/video/editorSelection";
import { scenePreviewText } from "@/lib/video/scenePreviewFeed";
import { commentsText } from "@/lib/video/comments";
import { playerOf, shellOf, shellOnScreen, type LivePlayer, type VideoTarget } from "@/lib/video/videoControl";
import { getTimelineState } from "@/lib/video/timelineStore";
import { editorText, windowText } from "./screen";
import { clip, compOf, atTime, noticeLine } from "./shared";

export function clipLine(c: Clip): string {
  const what =
    c.type === "text" ? `"${c.text.replace(/\s+/g, " ").slice(0, 50)}"`
    : c.type === "captions" ? `${c.captions.length} words, ${c.mode}`
    : c.type === "scene" ? `${c.file}#${c.exportName}`
    : c.type === "shape" ? c.shape
    : `asset ${c.assetId}${"trimStart" in c && c.trimStart ? `, trim ${c.trimStart}` : ""}${c.type === "video" && c.playbackRate ? `, ${c.playbackRate}×` : ""}`;
  const sound = c.type === "video" || c.type === "audio" ? c.sound : undefined;
  const extras = [c.name ? `name "${c.name}"` : "", sound?.clean ? `voice cleaned ${Math.round(sound.clean * 100)}%` : "", sound?.gainDb !== undefined ? `leveled ${sound.gainDb > 0 ? "+" : ""}${sound.gainDb} dB` : "", c.transitionIn ? `transition ${c.transitionIn.kind}` : "", c.crop ? "cropped" : "", (c.type === "video" || c.type === "image") && c.focus ? "follows a point of its picture (focus)" : "", c.mask ? `mask ${c.mask.shape}` : "", (c.type === "video" || c.type === "image") && c.cutout ? `background out, ${c.cutout.behind === "none" ? "nothing" : c.cutout.behind} behind` : "", c.type === "text" && c.behindPeople ? "behind the people" : "", motionText(c), c.effects?.length ? `effects ${c.effects.map((e) => e.kind).join("+")}` : ""].filter(Boolean);
  return `${c.id} ${c.type} ${c.from}–${clipEnd(c)} ${what}${extras.length ? ` (${extras.join(", ")})` : ""}`;
}

function describeTrack(comp: Composition, i: number): string {
  const t = comp.tracks[i];
  const flags = [t.locked ? "locked" : "", t.hidden ? "hidden" : "", t.muted ? "muted" : "", t.volume !== undefined ? `volume ${t.volume}` : ""].filter(Boolean);
  const head = `Track ${t.id} "${t.name}" ${t.kind}, layer ${i}${flags.length ? ` [${flags.join(", ")}]` : ""}`;
  return t.clips.length ? `${head}:\n${t.clips.map((c) => `  ${clipLine(c)}`).join("\n")}` : `${head}: empty`;
}

export function renderLine(j: RenderJob): string {
  const pct = Math.round((j.progress ?? 0) * 100);
  // Said, or a count stuck at 0 reads as a render that hangs and gets cancelled.
  const state = j.preparingSince === undefined ? `${j.stage} ${pct}%` : `preparing ${j.preparingGraphics ? "the graphics card (building shaders) " : ""}for ${Math.round((Date.now() - j.preparingSince) / 1000)} s, before its first frame: let it go on`;
  return `${j.id} ${state} ${j.label}${j.outputPath ? ` → ${j.outputPath}` : ""}${j.error ? ` error: ${j.error}` : ""}${noticeLine(j.notices)}`;
}

export function snapshotText(t: VideoTarget): string {
  const tl = t.timeline();
  const comp = compOf(t);
  const { inPoint, outPoint } = t.inOut();
  const lines: string[] = [];
  const onScreen = shellOnScreen(t);
  const live = shellOf(t);
  const where = t.kind === "headless"
    ? "not in the live editor: edits go straight to timeline.json, and the user doesn't see them until the project is opened"
    : onScreen ? "open in Nyxs Video, on screen" : "open in Nyxs Video, out of sight (it shows another chat)";
  lines.push(`Project videos/${t.slug}: ${where}.`);
  lines.push(`Saved: ${t.saveError() ? `no, the last save failed: ${t.saveError()}` : t.unsaved() ? "edits pending" : "yes"}. Undo ${t.canUndo() ? "available" : "empty"}, redo ${t.canRedo() ? "available" : "empty"}.`);
  lines.push(`Compositions: ${tl.compositions.map((c) => `${c.id === comp.id ? "*" : ""}${c.id} ${c.width}×${c.height} ${c.fps}fps ${c.durationInFrames}f bg ${c.background}${c.motionBlur ? ` motion blur ${c.motionBlur}` : ""}`).join("; ")}`);
  if (tl.assets.length) lines.push(`Assets: ${tl.assets.map((a) => `${a.id} ${a.kind} "${a.name}"${a.durationInFrames ? ` ${a.durationInFrames}f@${a.fps ?? comp.fps}` : ""}${a.width ? ` ${a.width}×${a.height}` : ""}`).join("; ")}`);
  lines.push(`Playhead ${atTime(t.playhead(), comp.fps)}.`);
  const markerId = t.kind === "live" ? getTimelineState().selection.markerId : null;
  lines.push(selectionText(selectionOf(tl, comp, { slug: t.slug, clipIds: t.selection(), playhead: t.playhead(), inPoint, outPoint, markerId })));
  lines.push(commentsText(comp));
  if (t.kind === "live") {
    const s = getTimelineState();
    lines.push(`Timeline zoom ${Math.round(s.zoom * 100) / 100} px/frame, snapping ${s.snapping ? "on" : "off"}, track size ${s.trackSize}.`);
    let player: LivePlayer | null = null;
    try {
      player = playerOf(t);
    } catch {
      // Not loaded, or showing an old version: said below.
    }
    if (live) lines.push(...editorText(t, comp, player), ...windowText());
    if (!player) lines.push(s.viewing ? "Player: on the old version." : "Player: not loaded.");
    else {
      const st = player.state();
      const status = st.startError ? `failed to start: ${st.startError}` : st.ready ? (st.playing ? "playing" : "paused") : st.timedOut ? "didn't start" : "starting";
      lines.push(`Player: ${status}, loop ${st.loop ? "on" : "off"}, rate ${st.rate}, volume ${st.volume}${st.muted ? " muted" : ""}, zoom ${st.zoom}${st.sceneError ? `. Scene error: ${st.sceneError.message}` : ""}.`);
      if (st.sceneIssues.length) {
        // The video keeps playing with the last good version; the agent gets the whole error to fix it.
        lines.push(
          `Scene problems (the rest of the video still plays):\n${st.sceneIssues
            .map((i) => {
              const where = i.kind === "build" ? "build" : `clip ${i.clipId}${i.file ? ` (scenes/${i.file}#${i.exportName ?? "?"})` : ""}`;
              return `  ${where}: ${i.message}${i.stack ? `\n    ${i.stack.split("\n").join("\n    ")}` : ""}`;
            })
            .join("\n")}`,
        );
      }
    }
    const smooth = scenePreviewText(comp);
    if (smooth) lines.push(smooth);
  }
  lines.push("Tracks, top layer first (clips: id type start–end, the end frame is exclusive):");
  for (let i = comp.tracks.length - 1; i >= 0; i--) lines.push(describeTrack(comp, i));
  if (comp.markers.length) lines.push(`Markers: ${comp.markers.map((m) => `${m.id} @${m.frame}${m.label ? ` "${m.label}"` : ""}`).join("; ")}`);
  const renders = getRenderJobs().filter((j) => j.slug === t.slug && j.workspace === t.workspace);
  if (renders.length) lines.push(`Renders:\n${renders.slice(0, 6).map((j) => `  ${renderLine(j)}`).join("\n")}`);
  return clip(lines.join("\n"));
}
