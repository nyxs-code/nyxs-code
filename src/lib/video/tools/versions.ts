// The versions of a video: what it was before, to look at, compare and bring back.

import { lookAt, stopLooking } from "@/components/video/versions/versionsStore";
import { VideoToolError } from "@/lib/video/agentEdits";
import { askVideoConfirm, videoConfirmAvailable } from "@/lib/video/confirm";
import { getComposition } from "@/lib/video/timelineOps";
import { getTimelineState, parseDocument } from "@/lib/video/timelineStore";
import type { Timeline } from "@/lib/video/timelineSchema";
import { currentReply } from "@/lib/video/videoChats";
import { inProjectTurn, noteSeen, restoreVersion, shellOnScreen, targetFor, type VideoCallContext } from "@/lib/video/videoControl";
import { compareVersion, deleteVersion, listVersions, renameVersion, saveVersion, versionDocument, type VersionChanges, type VideoVersion } from "@/lib/video/videoHistory";
import { type Json, type VideoToolDef, type VideoToolResult, schema } from "./toolDef";

const ACTIONS = ["list", "save", "compare", "look", "leave", "restore", "rename", "delete"] as const;

const WHY: Record<VideoVersion["reason"], string> = {
  auto: "kept by itself",
  close: "on closing the video",
  agent: "before an agent's edits",
  restore: "before restoring another",
  named: "saved by name",
};

function changes(c: VersionChanges): string {
  if (c.first) return "the first one";
  const parts = [
    c.added && `${c.added} clips more`,
    c.removed && `${c.removed} clips fewer`,
    c.changed && `${c.changed} clips changed`,
    c.texts && `${c.texts} texts changed`,
    c.scenes && `${c.scenes} scene files changed`,
    c.format && "another format",
  ].filter(Boolean);
  return parts.join(", ") || "small changes (tracks, markers, assets)";
}

const when = (ms: number) => new Date(ms).toLocaleString("sv-SE").slice(0, 16);

const line = (v: VideoVersion) =>
  `${v.id}  ${when(v.at)}  ${v.name ? `"${v.name}"` : WHY[v.reason]}: ${changes(v.changes)}${v.missing.length ? `. Its media no longer in the project: ${v.missing.join(", ")}` : ""}`;

function versionOf(list: VideoVersion[], ref: unknown): VideoVersion {
  const want = String(ref ?? "").trim();
  const found = list.find((v) => v.id === want) ?? list.find((v) => v.name?.toLowerCase() === want.toLowerCase());
  if (!found) throw new VideoToolError(`No version "${want}". ${list.length ? "versions with list gives their ids." : "This video has none yet."}`);
  return found;
}

/** A clip as it reads in a list: its id, and what tells it apart. */
function named(tl: Timeline | null, id: string): string {
  const clip = tl?.compositions.flatMap((c) => c.tracks.flatMap((t) => t.clips)).find((c) => c.id === id);
  if (!clip) return id;
  const what = clip.type === "text" ? clip.text : clip.type === "scene" ? clip.file : "assetId" in clip ? tl?.assets.find((a) => a.id === clip.assetId)?.name : "";
  return `${id} (${clip.type}${what ? ` "${String(what).slice(0, 40)}"` : ""})`;
}

const MOST_NAMED = 30;

async function run(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const t = await targetFor(ctx);
  const { workspace, slug } = t;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (input.action === "save") {
    if (!name) throw new VideoToolError("Pass name: versions without one are kept by themselves.");
    await inProjectTurn(workspace, slug, (now) => now.flush());
    const v = await saveVersion(workspace, slug, "named", name);
    return { text: `Saved the version "${name}"${v ? ` (${v.id})` : ""}. It's never deleted by itself.` };
  }
  const { versions, bytes } = await listVersions(workspace, slug);
  if (input.action === "list") {
    if (!versions.length) return { text: "No versions yet: one is kept before each of your turns that edits, every ten minutes of work and when the video closes." };
    const most = Math.max(1, Math.min(200, Math.round(Number(input.limit) || 30)));
    const more = versions.length > most ? `\n${versions.length - most} older ones: pass limit.` : "";
    return { text: `${versions.length} versions (${(bytes / 1e6).toFixed(1)} MB), newest first; each says what changed since the one before.\n${versions.slice(0, most).map(line).join("\n")}${more}` };
  }
  if (input.action === "leave") {
    if (!getTimelineState().viewing) return { text: "The user isn't looking at an old version." };
    stopLooking();
    return { text: "The editor shows the video as it is now." };
  }
  const v = versionOf(versions, input.version);
  switch (input.action) {
    case "look": {
      if (!shellOnScreen(t)) throw new VideoToolError("Nyxs Video doesn't show this project: open_project shows it, and then the version can be looked at.");
      const problem = await lookAt(v);
      if (problem) throw new VideoToolError(`The version can't be shown: ${problem}`);
      return { text: `The user sees ${line(v)}\nIt's only to look at: it plays, and nothing changes it. Your edits and pictures are still of the current video; leave goes back to it.` };
    }
    case "compare": {
      await inProjectTurn(workspace, slug, (now) => now.flush());
      const d = await compareVersion(workspace, slug, v.id);
      const old = parseDocument(await versionDocument(workspace, slug, v.id));
      const list = (label: string, ids: string[], tl: Timeline | null) =>
        ids.length ? [`${label}: ${ids.slice(0, MOST_NAMED).map((id) => named(tl, id)).join(", ")}${ids.length > MOST_NAMED ? ` and ${ids.length - MOST_NAMED} more` : ""}`] : [];
      const parts = [
        ...list("It has these clips, which the video no longer has", d.added, old),
        ...list("It doesn't have these, which the video has now", d.removed, t.timeline()),
        ...list("These are different", d.changed, old),
        ...(d.scenes.length ? [`Scene files that are different: ${d.scenes.join(", ")}`] : []),
        ...(d.changes.format ? ["Another size or rate."] : []),
      ];
      return { text: `${line(v)}\n${parts.join("\n") || "The video has the same clips and scenes now."}` };
    }
    case "restore": {
      const text = await inProjectTurn(workspace, slug, async (now) => {
        await restoreVersion(now, v.id, currentReply(ctx.chat));
        noteSeen(ctx, now);
        return `The video is as in ${line(v)}\nIts scenes' files came back with it. What there was is the newest version now, and undo takes it all back in one step. The composition has ${(getComposition(now.timeline(), now.compositionId())?.tracks ?? []).reduce((n, tr) => n + tr.clips.length, 0)} clips.`;
      });
      return { text };
    }
    case "rename":
      if (!name) throw new VideoToolError("Pass name, the version's name.");
      await renameVersion(workspace, slug, v.id, name);
      return { text: `The version ${v.id} is now "${name}", and is never deleted by itself.` };
    case "delete":
      if (!videoConfirmAvailable()) throw new VideoToolError("Deleting a version asks the user in Nyxs Video's own dialog, and Nyxs Video isn't showing this project. Call open_project, then run this again.");
      if (!(await askVideoConfirm({ kind: "delete-version", version: v }))) throw new VideoToolError("The user didn't confirm: the version was not deleted.");
      await deleteVersion(workspace, slug, v.id);
      return { text: `Deleted the version ${v.id}. The video doesn't change.` };
    default:
      throw new VideoToolError(`action must be ${ACTIONS.join(", ")}.`);
  }
}

export const VERSION_TOOLS: VideoToolDef[] = [
  {
    name: "versions",
    description:
      "What the open video was before: its timeline and the code of its scenes (not its media files). Versions are kept by themselves (before your first edit of each turn, every ten minutes of work, on closing), so there is no need to save one before you edit. list; compare says which clips and scene files a version has different from now; look shows it to the user in the editor, only to see it, until leave; restore makes it the video again, as one undo step, and keeps what there was as another version: do it only when the user asks to go back. save keeps it as it is now with a name, when the user wants to mark it. rename. delete asks the user in the editor.",
    inputSchema: schema(
      {
        action: { type: "string", enum: [...ACTIONS] },
        version: { type: "string", description: "Its id or name." },
        name: { type: "string", description: "save, rename." },
        limit: { type: "number", description: "list: how many; default 30." },
      },
      ["action"],
    ),
    readOnly: false,
    run,
  },
];
