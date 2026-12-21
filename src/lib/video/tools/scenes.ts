// Bringing in media and Remotion scenes.

import { invoke } from "@/lib/ipc";
import * as edits from "@/lib/video/agentEdits";
import { VideoToolError } from "@/lib/video/agentEdits";
import { removeAssets } from "@/lib/video/removeAssets";
import type { SceneClip } from "@/lib/video/timelineSchema";
import { libraryModel, modelScene, scenePath, writeModelScene } from "@/lib/video/modelScene";
import { importMedia, listProjects } from "@/lib/video/videoApi";
import { targetFor, type VideoTarget } from "@/lib/video/videoControl";
import { type VideoToolDef, schema } from "./toolDef";
import { edit, absolute, silentLine } from "./shared";
import { ensureRuntime } from "./jobs";

/** A path ready for the player, or a refusal the model understands: scenes live in one folder. */
function sceneFileName(file: unknown): string {
  const name = String(file ?? "").trim();
  if (!name || /[\\/]|\.\./.test(name)) throw new VideoToolError(`file must be a file name inside scenes/, like "TitleCard.tsx", got ${JSON.stringify(file)}.`);
  const withExtension = /\.(tsx|ts|jsx|js)$/i.test(name) ? name : `${name}.tsx`;
  if (!withExtension.toLowerCase().endsWith(".tsx")) {
    throw new VideoToolError(`A scene's file is a .tsx, like "TitleCard.tsx"; the player only compiles those. Got ${JSON.stringify(file)}.`);
  }
  return withExtension;
}

interface SceneCheckError {
  file: string | null;
  line: number | null;
  column: number | null;
  text: string;
  lineText: string | null;
}

interface SceneCheck {
  ok: boolean;
  errors: SceneCheckError[];
}

const projectPath = async (t: VideoTarget) => (await listProjects(t.workspace)).find((p) => p.slug === t.slug)?.path ?? `${t.workspace}/videos/${t.slug}`;

/** Compiles a scene with the player's own build, before anything is written or after a file edit. */
async function checkSceneCode(t: VideoTarget, file: string, code: string | undefined, toolCallId?: string): Promise<SceneCheck> {
  await ensureRuntime(toolCallId);
  return invoke<SceneCheck>("video_check_scene", { workspace: t.workspace, slug: t.slug, file, code: code ?? null });
}

function sceneCheckLines(r: SceneCheck): string {
  return r.errors
    .map((e) => `${e.file ?? `scenes/${"?"}`}${e.line ? `:${e.line}${e.column ? `:${e.column}` : ""}` : ""}: ${e.text}${e.lineText ? `\n    ${e.lineText.trim()}` : ""}`)
    .join("\n");
}

export const SCENE_TOOLS: VideoToolDef[] = [
  {
    name: "import_media",
    description: "Copies files (video, image, audio, font) into the project's media/, probes their length, size and fps, and adds them to the assets. Returns their ids for add_clip.",
    inputSchema: schema({ paths: { type: "array", items: { type: "string" }, description: "Files to import." } }, ["paths"]),
    readOnly: false,
    run: async ({ paths }, ctx) => {
      const list = Array.isArray(paths) ? paths.map(String) : [];
      if (!list.length) throw new VideoToolError("Pass the files in paths.");
      const t = await targetFor(ctx);
      await ensureRuntime(ctx.toolCallId);
      const assets = await importMedia(t.workspace, t.slug, list.map((p) => absolute(ctx, t.workspace, p)));
      const silent = await silentLine(t, assets);
      return edit(ctx, (tl) => {
        const known = new Set(tl.assets.map((a) => a.id));
        const added = assets.filter((a) => !known.has(a.id));
        return {
          timeline: added.length ? { ...tl, assets: [...tl.assets, ...added] } : tl,
          message: `Imported (no clips yet; add them with add_clip):\n${assets.map((a) => `${a.id} ${a.kind} "${a.name}"${a.durationInFrames ? ` ${a.durationInFrames}f@${a.fps}` : ""}${a.width ? ` ${a.width}×${a.height}` : ""}`).join("\n")}${silent}`,
        };
      });
    },
  },
  {
    name: "remove_media",
    description:
      "Takes assets out of the project, as the media bin's \"Remove from project\" does: every clip that plays one of them goes too, in all compositions and on locked tracks, and texts in a removed font fall back to the default font. One undo step brings it all back. Files stay in media/ (the user's originals were never there). The answer says how many clips went; when the user didn't ask for those clips to go, tell them.",
    inputSchema: schema({ asset_ids: { type: "array", items: { type: "string" }, description: "The assets' ids, as snapshot lists them." } }, ["asset_ids"]),
    readOnly: false,
    run: async ({ asset_ids }, ctx) => {
      const ids = Array.isArray(asset_ids) ? asset_ids.map(String).map((id) => id.trim()).filter(Boolean) : [];
      if (!ids.length) throw new VideoToolError("Pass the assets to remove in asset_ids.");
      return edit(ctx, (tl) => {
        const unknown = ids.filter((id) => !tl.assets.some((a) => a.id === id));
        if (unknown.length) throw new VideoToolError(`No asset ${unknown.map((id) => `"${id}"`).join(", ")}. Assets: ${tl.assets.map((a) => `${a.id} (${a.kind} "${a.name}")`).join(", ") || "none"}.`);
        const r = removeAssets(tl, ids);
        const clips = r.clipIds.length ? `${r.clipIds.length} clip${r.clipIds.length === 1 ? "" : "s"} that used ${r.removed.length === 1 ? "it" : "them"} (${r.clipIds.join(", ")})` : "no clips (none used them)";
        const fonts = r.fontTexts ? ` ${r.fontTexts} text${r.fontTexts === 1 ? "" : "s"} written in a removed font now show the default font.` : "";
        return {
          timeline: r.timeline,
          clipIds: [],
          message: `Removed ${r.removed.map((a) => `${a.id} "${a.name}"`).join(", ")} from the project and ${clips}.${fonts} The files stay in media/; undo brings everything back.`,
        };
      });
    },
  },
  {
    name: "add_scene",
    description:
      "Adds a custom React scene: writes scenes/<file> when code is given (see the video skill's Remotion rules) and puts a scene clip on the timeline. The code is compiled with the player's own build first: if it has errors, nothing is written or added and you get them as file:line:column to fix. The player rebuilds by itself: look with screenshot, and read build errors with console_logs. Without code, it uses a file already in scenes/ (TitleCard.tsx, LowerThird.tsx, LogoReveal.tsx come with new projects). With model, a 3D model of the user's library by its id (asset_library) turning on a floor, as its card in Nyxs Video's Library page adds it: edit the scene it writes to change it.",
    inputSchema: schema(
      {
        file: { type: "string", description: "File name in scenes/, like \"StatCounter.tsx\". Needed without model." },
        model: { type: "string", description: "A model's id in asset_library, instead of file and code." },
        export_name: { type: "string", description: "The named export; the file's name by default." },
        code: { type: "string", description: "The file's whole source. It replaces what the file has." },
        props: { type: "object" },
        from: { type: "number", description: "The playhead by default." },
        durationInFrames: { type: "number", description: "3 s by default." },
        track_id: { type: "string" },
        name: { type: "string" },
      },
    ),
    readOnly: false,
    run: async (input, ctx) => {
      const t = await targetFor(ctx);
      const model = typeof input.model === "string" && input.model.trim() ? modelScene(await libraryModel(input.model.trim())) : null;
      if (model && (input.file !== undefined || input.code !== undefined)) throw new VideoToolError("Pass model, or file and code, not both.");
      if (model) {
        await ctx.trackEdit?.(scenePath(await projectPath(t), model.file));
        await writeModelScene(await projectPath(t), model);
      }
      const file = model ? model.file : sceneFileName(input.file);
      const exportName = model ? model.exportName : typeof input.export_name === "string" && input.export_name ? input.export_name : file.replace(/\.[^.]+$/, "");
      if (typeof input.code === "string") {
        const checked = await checkSceneCode(t, file, input.code, ctx.toolCallId);
        if (!checked.ok) {
          throw new VideoToolError(`The scene wasn't written: scenes/${file} doesn't compile.\n${sceneCheckLines(checked)}\nFix these and call add_scene again; the file and the timeline are unchanged.`);
        }
        const path = scenePath(await projectPath(t), file);
        await ctx.trackEdit?.(path);
        await invoke<string>("agent_write_file", { path, content: input.code, scope: null, allowConfig: false, expectedMtime: null });
      }
      const raw: Partial<SceneClip> & { type: "scene" } = { type: "scene", file, exportName, props: (input.props as Record<string, unknown> | undefined) ?? {}, name: typeof input.name === "string" ? input.name : model?.name };
      if (input.from !== undefined) raw.from = Number(input.from);
      if (input.durationInFrames !== undefined) raw.durationInFrames = Number(input.durationInFrames);
      return edit(ctx, (tl, c, target) => edits.addClip(tl, c, { clip: raw, track_id: input.track_id }, target.playhead()));
    },
  },
  {
    name: "check_scene",
    description:
      "Compiles one scene with the player's own build (the same esbuild, imports and plugins) without changing anything, and returns the errors the player would hit as file:line:column. Use it after editing a scene with the file tools, or to check one already in scenes/. With code it checks that source; without it, the file.",
    inputSchema: schema(
      {
        file: { type: "string", description: "File name in scenes/, like \"StatCounter.tsx\"." },
        code: { type: "string", description: "Source to check instead of the file's." },
      },
      ["file"],
    ),
    readOnly: true,
    run: async ({ file, code }, ctx) => {
      const t = await targetFor(ctx);
      const name = sceneFileName(file);
      const r = await checkSceneCode(t, name, typeof code === "string" ? code : undefined, ctx.toolCallId);
      return { text: r.ok ? `scenes/${name} compiles cleanly.` : `scenes/${name} does not compile:\n${sceneCheckLines(r)}` };
    },
  },
];
