// The agent's way to what surrounds the document: Nyxs Video's window and its pages, the tools' panels, the recorder
// and the disk. Commands of the registry (`editor` tool), so they cost nothing in the model's context until it
// lists them. What starts a recording, uploads, connects an account or deletes stays with the user: here it's only
// left open, or asked in the editor's own dialog.

import { askEditorPanel, readyTool, type EditorTool } from "@/components/video/editorOpening";
import { getRecordPanel } from "@/components/video/record/recordPanelState";
import { openVersions } from "@/components/video/versions/versionsStore";
import { workUnderWay } from "@/components/video/workUnderWay";
import { SIDEBAR_MAX, SIDEBAR_MIN } from "@/lib/sidebarWidth";
import { loadRecentWorkspaces } from "@/lib/workspace";
import { formatBytes } from "@/lib/worktreeCleanup";
import { requireClip, requireComp, VideoToolError } from "./agentEdits";
import { isSoundClip } from "./clipSound";
import type { CommandEnv, EditorCommand } from "./commands";
import { askVideoConfirm, videoConfirmAvailable } from "./confirm";
import { coversPart } from "./frameFields";
import { setFrameEdit, type FrameEdit } from "./frameTarget";
import { cancelRecording, getRecorder, isRecording, liveRecording, recoverRecording, stopRecording, type RecorderState } from "./recorder";
import { hearOriginal } from "./soundJobs";
import { flushSave, getTimelineState, timelineActions } from "./timelineStore";
import { timelineScroll } from "./timelineScroll";
import { windowText } from "./tools/screen";
import { recordingsLeft } from "./videoApi";
import { editorShellFor, workspaceFor } from "./videoControl";
import { getVideoSidebarWidth, setVideoSidebarWidth, VIDEO_SIDEBAR_DEFAULT } from "./videoSidebarWidth";
import { freeSpace, storageUsage } from "./videoStorage";
import { SETTINGS_PAGES, WINDOW_PAGES, windowShell, type WindowPage, type WindowShell } from "./windowShell";

const NO_WINDOW = "Nyxs Video's window hasn't drawn yet: try again in a moment.";

function shellNow(): WindowShell {
  const w = windowShell();
  if (!w) throw new VideoToolError(NO_WINDOW);
  return w;
}

const samePath = (a: string, b: string) => a.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase() === b.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();

/** Goes back to the window's page, as the editor's back button does: saved first. What was open, or null. */
export async function closeOpenProject(): Promise<string | null> {
  const open = getTimelineState().project;
  if (!open) return null;
  if (isRecording()) throw new VideoToolError("The user is recording over this video: leaving it would end the recording. Wait for them, or ask.");
  const still = () => getTimelineState().project?.slug === open.slug;
  await flushSave();
  editorShellFor(open.workspace, open.slug)?.back();
  const until = Date.now() + 5000;
  while (still() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  if (still()) throw new VideoToolError(`"${open.slug}" is still open in the editor. Ask the user to go back to the project list and run this again.`);
  return open.slug;
}

const left = (slug: string | null) => (slug ? `Closed videos/${slug}, saved. ` : "");

/** The tools whose panel or dialog can be left open, ready for the user. Covering an area isn't here: opening
 *  that one adds it, which is `frame` with action cover. */
export const VIEW_TOOLS_OPEN = ["shorts", "cutout", "record", "captions", "voice", "beat", "search", "silence", "shots", "export", "renders", "versions"] as const;

function openTool(env: CommandEnv): string {
  const tool = String(env.input.tool ?? "");
  if (!(VIEW_TOOLS_OPEN as readonly string[]).includes(tool)) throw new VideoToolError(`tool must be one of ${VIEW_TOOLS_OPEN.join(", ")}.`);
  const t = env.target!;
  const comp = requireComp(t.timeline(), t.compositionId());
  const clipId = env.input.clip_id === undefined ? undefined : requireClip(comp, env.input.clip_id).clip.id;
  if (tool === "export" || tool === "renders") askEditorPanel(tool);
  else if (tool === "versions") openVersions({ x: Math.max(8, window.innerWidth / 2 - 180), y: 56 });
  else if (!readyTool(tool as EditorTool, clipId)) throw new VideoToolError(`No clip here can use ${tool}${clipId ? `: "${clipId}" isn't of the right kind` : ""}.`);
  return `The user has ${tool} open${tool === "record" ? "" : ", with nothing started"}. What it does, you can also do yourself with its tool.`;
}

function adjust(env: CommandEnv): string {
  const { part } = env.input;
  if (part === null || part === undefined) {
    setFrameEdit(null);
    return "No handles over the video.";
  }
  const t = env.target!;
  const { clip, track } = requireClip(requireComp(t.timeline(), t.compositionId()), env.input.clip_id);
  const target = (typeof part === "number" ? { cover: part } : part) as FrameEdit["target"];
  if (part !== "crop" && part !== "mask" && typeof part !== "number") throw new VideoToolError('part must be "crop", "mask", the place of a covered area among the clip\'s effects, or null.');
  if (track.locked || !coversPart(clip, target)) throw new VideoToolError(track.locked ? `Track "${track.name}" is locked.` : `"${clip.id}" has no ${typeof part === "number" ? `covered area at ${part}` : part} to adjust: make it with frame first.`);
  timelineActions.select([clip.id]);
  setFrameEdit({ clipId: clip.id, target });
  return `The handles of the ${typeof part === "number" ? "covered area" : part} of "${clip.id}" are over the video, for the user to move.`;
}

function ended(s: RecorderState): string {
  if (s.problem) return `It ended with a problem: ${s.problem.why === "failed" ? s.problem.error : s.problem.why}.`;
  if (s.placed) return `The voice is on the timeline as clip ${s.placed}.`;
  if (s.saved) return `It's in the project's media as asset ${s.saved.asset.id} ("${s.saved.asset.name}"), with no clip yet.`;
  return "Nothing was kept: it had only just started.";
}

async function recover(env: CommandEnv): Promise<string> {
  if (isRecording()) throw new VideoToolError("Something is being recorded now.");
  const { workspace, slug } = env.target!;
  const { thrown } = getRecorder();
  const from = thrown?.workspace === workspace && thrown.slug === slug ? thrown : (await recordingsLeft(workspace, slug, liveRecording()))[0];
  if (!from) throw new VideoToolError("No recording of this video was thrown away or left unfinished.");
  await recoverRecording(workspace, slug, from.id, from.kind);
  return `Took back the ${from.kind} recording. ${ended(getRecorder())}`;
}

const size = (bytes: number) => formatBytes(bytes, "en-US");

export const APP_COMMANDS: EditorCommand[] = [
  {
    id: "app.state",
    group: "app",
    title: "What the user has in front of them: the page or project, the folder, Settings, and the notices, errors and dialogs on screen. With a project open, snapshot has this and the rest.",
    args: "{}",
    readOnly: true,
    needs: "workspace",
    run: async () => {
      const recorder = getRecordPanel();
      return [...windowText(), recorder.open ? `The recorder is open, on ${recorder.kind}.` : ""].filter(Boolean).join("\n") || NO_WINDOW;
    },
  },
  {
    id: "app.page",
    group: "app",
    title: "Show a page of the window (the sidebar's). An open project is saved and closed first.",
    args: `{page: ${WINDOW_PAGES.map((p) => `"${p}"`).join("|")}}`,
    readOnly: true,
    needs: "workspace",
    run: async ({ input }) => {
      if (!(WINDOW_PAGES as readonly unknown[]).includes(input.page)) throw new VideoToolError(`page must be one of ${WINDOW_PAGES.join(", ")}.`);
      const w = shellNow();
      const was = await closeOpenProject();
      w.goTo(input.page as WindowPage);
      return `${left(was)}The window shows its ${String(input.page)} page.`;
    },
  },
  {
    id: "app.closeProject",
    group: "app",
    title: "Close the open project (the editor's back button). It stays this chat's project, and open_project shows it again.",
    args: "{}",
    readOnly: true,
    needs: "workspace",
    run: async () => {
      const was = await closeOpenProject();
      return was ? `${left(was)}The window is on its ${shellNow().page()} page.` : "No project was open.";
    },
  },
  {
    id: "app.folder",
    group: "app",
    title: "Move the window to another folder the user had open before (the sidebar's list), or read which ones they are without path. It's kept for the next start; your tools go on in this chat's.",
    args: "{path?: string}",
    readOnly: false,
    needs: "workspace",
    run: async ({ input }) => {
      const w = shellNow();
      const recent = loadRecentWorkspaces();
      const said = `The folder is ${w.folder() ?? "none yet"}. Opened before: ${recent.join(", ") || "none"}.`;
      if (input.path === undefined) return said;
      const path = recent.find((p) => samePath(p, String(input.path)));
      // Opening a folder gives the app access to it: a new one is the user's to choose, in the system's dialog.
      if (!path) throw new VideoToolError(`Only a folder the user opened before: a new one they choose themselves, in the sidebar. ${said}`);
      const was = await closeOpenProject();
      await w.switchFolder(path);
      return `${left(was)}The window shows the videos of ${path}.`;
    },
  },
  {
    id: "app.sidebar",
    group: "app",
    title: `Size the window's sidebar, as dragging its edge does (${SIDEBAR_MIN} to ${SIDEBAR_MAX} px, ${VIDEO_SIDEBAR_DEFAULT} at first), or read its width without one.`,
    args: "{width?: number}",
    readOnly: true,
    needs: "workspace",
    run: async ({ input }) => {
      if (input.width !== undefined) {
        const px = Number(input.width);
        if (!Number.isFinite(px)) throw new VideoToolError("width must be a number of pixels.");
        setVideoSidebarWidth(px);
      }
      return `The sidebar is ${getVideoSidebarWidth()}px wide.`;
    },
  },
  {
    id: "app.settings",
    group: "app",
    title: "Open Nyxs Video's Settings on a page, or close them with null. To change the values use settings.set and preferences.set; accounts and keys are the user's to put in.",
    args: `{page: ${Object.keys(SETTINGS_PAGES).map((p) => `"${p}"`).join("|")}|null}`,
    readOnly: true,
    needs: "workspace",
    run: async ({ input }) => {
      const page = input.page === null ? null : SETTINGS_PAGES[String(input.page)];
      if (page === undefined) throw new VideoToolError(`page must be one of ${Object.keys(SETTINGS_PAGES).join(", ")}, or null.`);
      shellNow().openSettings(page);
      return page ? `Settings is open on its ${String(input.page)} page.` : "Settings is closed.";
    },
  },
  {
    id: "app.stopWork",
    group: "app",
    title: "Stop something slow the user started in the editor (improving a sound, finding beats, transcribing or looking at footage for the search, a translation, shorts), when they ask. snapshot says what is under way; renders stop with render_status.",
    args: "{kind: \"sound\"|\"beats\"|\"listening\"|\"looking\"|\"translation\"|\"shorts\"}",
    readOnly: false,
    run: async (env) => {
      const { workspace, slug } = env.target!;
      const all = workUnderWay(workspace, slug);
      const mine = all.filter((w) => w.kind === env.input.kind);
      if (!mine.length) throw new VideoToolError(`Nothing of that kind is under way. ${all.length ? `There is: ${all.map((w) => `${w.kind} (${w.text})`).join("; ")}.` : "Nothing else is either."}`);
      for (const w of mine) w.stop();
      return `Stopped: ${mine.map((w) => w.text).join("; ")}.`;
    },
  },
  {
    id: "storage.read",
    group: "app",
    title: "What the folder's videos take on disk, and the media files none of them uses (Settings › Storage).",
    args: "{}",
    readOnly: true,
    needs: "workspace",
    run: async ({ ctx }) => {
      const u = await storageUsage(workspaceFor(ctx));
      return `${u.projects} videos: media ${size(u.mediaBytes)}, versions ${size(u.historyBytes)}, cache ${size(u.cacheBytes)}. Files no video uses: ${u.unusedFiles} (${size(u.unusedBytes)}).`;
    },
  },
  {
    id: "storage.free",
    group: "app",
    title: "Delete the media files no video of the folder uses, after the user confirms in the editor's dialog. They can't be brought back.",
    args: "{}",
    readOnly: false,
    needs: "workspace",
    run: async ({ ctx }) => {
      const workspace = workspaceFor(ctx);
      const u = await storageUsage(workspace);
      if (!u.unusedFiles) return "Every media file is used by some video: there is nothing to free.";
      if (!videoConfirmAvailable()) throw new VideoToolError("Deleting files asks the user in Nyxs Video's own dialog, and its window isn't ready. Try again in a moment.");
      if (!(await askVideoConfirm({ kind: "free-space", files: u.unusedFiles, bytes: u.unusedBytes }))) throw new VideoToolError("The user didn't confirm: nothing was deleted.");
      const freed = await freeSpace(workspace);
      return `Deleted ${freed.files} files, ${size(freed.bytes)}.${freed.failed ? ` ${freed.failed} couldn't be deleted.` : ""}`;
    },
  },

  // What the editor shows, beyond the document.
  {
    id: "view.tool",
    group: "view",
    title: "Leave a tool's panel or dialog open for the user, on a clip or the first that can use it: nothing starts by itself.",
    args: `{tool: ${VIEW_TOOLS_OPEN.map((x) => `"${x}"`).join("|")}, clip_id?: string}`,
    readOnly: true,
    needs: "editor",
    run: async (env) => openTool(env),
  },
  {
    id: "view.adjust",
    group: "view",
    title: "Put the handles of a clip's crop, mask or covered area over the video for the user to move, or take them away with null.",
    args: "{clip_id: string, part: \"crop\"|\"mask\"|number|null}",
    readOnly: true,
    needs: "editor",
    run: async (env) => adjust(env),
  },
  {
    id: "view.scroll",
    group: "view",
    title: "Scroll the timeline until a frame is in sight. Moving the playhead doesn't.",
    args: "{frame: number}",
    readOnly: true,
    needs: "editor",
    run: async ({ input }) => {
      const frame = Number(input.frame);
      if (!Number.isFinite(frame) || frame < 0) throw new VideoToolError("Pass frame, 0 or more.");
      const scroll = timelineScroll();
      if (!scroll) throw new VideoToolError("The timeline isn't on screen.");
      scroll.to(frame);
      const [a, b] = scroll.shown();
      return `The timeline shows frames ${a} to ${b}.`;
    },
  },
  {
    id: "sound.original",
    group: "view",
    title: "Play a clip with the sound its file has instead of the improved one, for the user to compare; null goes back. The render never does.",
    args: "{clip_id: string | null}",
    readOnly: true,
    needs: "editor",
    run: async (env) => {
      const { clip_id } = env.input;
      if (clip_id === null) {
        hearOriginal(null);
        return "Every clip plays with its improved sound.";
      }
      const { clip } = requireClip(requireComp(env.target!.timeline(), env.target!.compositionId()), clip_id);
      if (!isSoundClip(clip) || !clip.sound) throw new VideoToolError(`"${clip.id}" has no improved sound to compare with.`);
      hearOriginal(clip.id);
      return `"${clip.id}" plays with its original sound until sound.original with null.`;
    },
  },
  {
    id: "player.retry",
    group: "player",
    title: "Start the player again when it failed or didn't answer (its Retry button).",
    args: "{}",
    readOnly: true,
    needs: "player",
    run: async ({ player }) => {
      if (!player) throw new VideoToolError("This one needs the project open in the editor.");
      player.actions().retry();
      return "The player is starting again; snapshot says how it goes.";
    },
  },

  // The recorder: only the user starts it (record.open shows it).
  {
    id: "record.stop",
    group: "record",
    title: "Stop the recording and keep it, when the user asks: a voice goes to the timeline, the screen and the camera to the media.",
    args: "{}",
    readOnly: false,
    run: async () => {
      if (!isRecording()) throw new VideoToolError("Nothing is being recorded.");
      await stopRecording();
      return `Stopped. ${ended(getRecorder())}`;
    },
  },
  {
    id: "record.discard",
    group: "record",
    title: "Stop the recording without keeping it, only when the user asks. record.recover brings it back until the next one.",
    args: "{}",
    readOnly: false,
    run: async () => {
      if (!isRecording()) throw new VideoToolError("Nothing is being recorded.");
      await cancelRecording();
      return getRecorder().thrown ? "Thrown away. record.recover brings it back, until the recorder closes or records again." : "Stopped before there was anything to keep.";
    },
  },
  {
    id: "record.recover",
    group: "record",
    title: "Take back a recording that was thrown away, or that a closed app left unfinished.",
    args: "{}",
    readOnly: false,
    run: recover,
  },
];
