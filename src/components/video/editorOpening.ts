import { useEffect, useRef } from "react";
import { openLibrary } from "./library/openLibrary";
import { revealFramePart } from "./inspector/framePart";
import { openRecordPanel } from "./record/recordPanelState";
import { openShots } from "./search/shotsPanel";
import { openShorts } from "./shorts/shortsActions";
import { editFrame } from "@/lib/video/frameEdits";
import { setFrameEdit } from "@/lib/video/frameTarget";
import { setInspectorTab } from "@/lib/video/inspectorFocus";
import { canImprove } from "@/lib/video/clipSound";
import type { Clip } from "@/lib/video/timelineSchema";
import { getTimelineState, timelineActions } from "@/lib/video/timelineStore";

/**
 * Opening a project with something ready in the editor: a tool (the start's quick actions) or a
 * function of the caller's (a card of the library to put in). Whoever opens the project leaves it
 * here and the editor takes it once, when that project's timeline is in the store, whether it was
 * just opened or was open already.
 */

export type EditorTool = "shorts" | "cutout" | "record" | "captions" | "voice" | "beat" | "search" | "silence" | "shots" | "cover";
export type EditorOpening = EditorTool | (() => void | Promise<void>);

const keyOf = (workspace: string, slug: string) => `${workspace}|${slug}`;
let waiting: { key: string; opening: EditorOpening } | null = null;
const listeners = new Set<() => void>();

/** Only the last one asked for waits: opening another project drops the one before. */
export function openEditorWith(project: { workspace: string; slug: string }, opening: EditorOpening): void {
  waiting = { key: keyOf(project.workspace, project.slug), opening };
  asked.clear();
  for (const l of [...listeners]) l();
}

export function resetEditorOpeningForTests(): void {
  waiting = null;
  asked.clear();
}

// ---- The timeline's own panels (beats, silences), the search box and the header's export keep their
// state inside: they are asked to open, and do it as their button would, once they're on screen.

export type EditorPanel = "beat" | "silence" | "search" | "export" | "renders";
const asked = new Set<EditorPanel>();
const panelListeners = new Set<() => void>();

export function askEditorPanel(panel: EditorPanel): void {
  asked.add(panel);
  for (const l of [...panelListeners]) l();
}

/** Runs `open` when the panel is asked for, also if it was before this mounted. */
export function useAskedPanel(panel: EditorPanel, open: () => void): void {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    const take = () => {
      if (asked.delete(panel)) latest.current();
    };
    // Next frame: what was just selected has reached the component that opens on it.
    const soon = () => void requestAnimationFrame(take);
    panelListeners.add(soon);
    if (asked.has(panel)) soon();
    return () => void panelListeners.delete(soon);
  }, [panel]);
}

// ---- The tools

/** The clips of the composition on screen, in the order they play. */
function clipsNow(): Clip[] {
  const { timeline, compositionId } = getTimelineState();
  const comp = timeline?.compositions.find((c) => c.id === compositionId);
  return (comp?.tracks ?? []).flatMap((t) => t.clips).sort((a, b) => a.from - b.from);
}

const isPicture = (c: Clip) => c.type === "video" || c.type === "image";

/** Leaves a tool ready on `clipId`, or on the project's first clip that can use it, as the editor's own
 *  menus and buttons do. Nothing that costs time or money starts by itself: each tool still asks. False
 *  when there is no clip for it. */
export function readyTool(tool: EditorTool, clipId?: string): boolean {
  const all = clipsNow();
  const clips = clipId ? all.filter((c) => c.id === clipId) : all;
  const video = clips.find((c) => c.type === "video");
  const picture = clips.find(isPicture);
  switch (tool) {
    case "record":
      openRecordPanel();
      return true;
    case "captions":
      // Its first box transcribes, and then offers the second language.
      openLibrary("captions");
      return true;
    case "search":
      openLibrary("media");
      askEditorPanel("search");
      return true;
    case "beat":
      if (clipId) timelineActions.select([clipId]);
      askEditorPanel("beat");
      return true;
    case "shorts":
      if (video?.type === "video") void openShorts(video.assetId);
      return !!video;
    case "silence": {
      const heard = video ?? clips.find((c) => c.type === "audio");
      if (heard) timelineActions.select([heard.id]);
      askEditorPanel("silence");
      return true;
    }
    case "shots":
      if (!video) return false;
      timelineActions.select([video.id]);
      openShots(video.id, window.innerWidth / 2, window.innerHeight / 2);
      return true;
    case "voice": {
      const voice = clips.find(canImprove);
      if (!voice) return false;
      setInspectorTab("audio");
      timelineActions.showProperties(voice.id);
      return true;
    }
    case "cutout":
    case "cover":
      if (!picture) return false;
      setInspectorTab("look");
      revealFramePart(tool);
      timelineActions.showProperties(picture.id);
      if (tool === "cover") {
        // The first area already in place, with its handles over the video, as the section's "+".
        timelineActions.apply((tl, c) => editFrame(tl, c, { action: "cover", clip_id: picture.id }).timeline);
        setFrameEdit({ clipId: picture.id, target: { cover: picture.effects?.length ?? 0 } });
      }
      return true;
  }
}

/** The editor of a project, once its timeline is `ready`, takes what was left for it. */
export function useEditorOpening(workspace: string, slug: string, ready: boolean): void {
  useEffect(() => {
    if (!ready) return;
    const take = () => {
      const { project } = getTimelineState();
      if (waiting?.key !== keyOf(workspace, slug) || project?.workspace !== workspace || project.slug !== slug) return;
      const { opening } = waiting;
      waiting = null;
      if (typeof opening === "string") readyTool(opening);
      else void Promise.resolve().then(opening).catch((e: unknown) => console.error("Couldn't prepare the editor as asked", e));
    };
    take();
    listeners.add(take);
    return () => void listeners.delete(take);
  }, [workspace, slug, ready]);
}
