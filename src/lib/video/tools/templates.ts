// Templates: keeping a video to make more like it, and making a video from one.

import { VideoToolError } from "@/lib/video/agentEdits";
import { askVideoConfirm, videoConfirmAvailable } from "@/lib/video/confirm";
import { makeFromTemplate, saveAsTemplate, type MadeFromTemplate } from "@/lib/video/templateCreate";
import { templateDraft } from "@/lib/video/templates";
import { deleteTemplate, listTemplates, lookAtFiles, renameTemplate, type TemplateInfo } from "@/lib/video/videoApi";
import { targetFor, type VideoCallContext } from "@/lib/video/videoControl";
import { type Json, type VideoToolDef, type VideoToolResult, schema } from "./toolDef";
import { absolute } from "./shared";

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : []);
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

async function templateOf(ref: unknown): Promise<TemplateInfo> {
  const want = String(ref ?? "").trim();
  const list = await listTemplates();
  const found = list.find((t) => t.id === want) ?? list.find((t) => t.name.toLowerCase() === want.toLowerCase());
  if (!found) throw new VideoToolError(`No template "${want}". ${list.length ? `There are: ${list.map((t) => `${t.id} ("${t.name}")`).join(", ")}.` : "The user has none yet: save one from a video with template {action: \"save\"}."}`);
  return found;
}

function describe(t: TemplateInfo): string {
  if (t.broken) return `${t.id}: it can't be read (${mb(t.bytes)}); it can only be deleted.`;
  return [
    `${t.id} ("${t.name}", ${t.width}×${t.height}, ${t.seconds.toFixed(1)} s, ${mb(t.bytes)})`,
    ...t.slots.map((s) => `  file ${s.id}: ${s.kind}, ${s.seconds} s on screen${s.clips > 1 ? `, in ${s.clips} clips` : ""}; it was "${s.name}"`),
    ...t.texts.map((x) => `  text ${x.key}: ${JSON.stringify(x.text)}`),
    `  stays in every video: ${t.fixed.map((f) => f.name).join(", ") || "no files"}`,
    ...(t.missing.length ? [`  lost, the video is made without them: ${t.missing.map((f) => f.name).join(", ")}`] : []),
  ].join("\n");
}

async function saveTool(input: Json, ctx: VideoCallContext): Promise<VideoToolResult> {
  const t = await targetFor(ctx);
  const draft = templateDraft(t.timeline());
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) throw new VideoToolError("A template needs a name.");
  const pick = (given: unknown, all: string[], usual: string[], what: string): string[] => {
    if (given === undefined) return usual;
    const ids = strings(given);
    const unknown = ids.filter((id) => !all.includes(id));
    if (unknown.length) throw new VideoToolError(`No ${what} ${unknown.map((u) => `"${u}"`).join(", ")} in this video. There are: ${all.join(", ") || "none"}.`);
    return ids;
  };
  const slots = pick(input.change_files, draft.files.map((f) => f.id), draft.files.filter((f) => f.changes).map((f) => f.id), "file");
  const texts = pick(input.change_texts, draft.texts.map((x) => x.key), draft.texts.map((x) => x.key), "text");
  const same = (await listTemplates()).find((x) => x.name.toLowerCase() === name.toLowerCase() && !x.broken);
  if (same && input.replace !== true) throw new VideoToolError(`There is already a template "${same.name}" (${same.id}). Pass replace: true if the user wants this one in its place, or use another name.`);
  await t.flush();
  const saved = await saveAsTemplate(t.workspace, t.slug, { name, slots, texts, replaces: same?.id });
  return { text: `${same ? "Replaced" : "Saved"} the template. The user finds it in New video.\n${describe(saved)}` };
}

export const TEMPLATE_TOOLS: VideoToolDef[] = [
  {
    name: "template",
    description:
      "The user's video templates: a video kept to make more like it, in any folder. list shows each with its files and texts to fill (make a video from one with create_project {template}). save keeps the open video: change_files are the assets that change each time (the footage by default; the music, the voice and the logo stay and are saved with it) and change_texts the texts (all by default), as clip ids, or clip_id.prop for a scene's. rename. delete asks the user in the editor.",
    inputSchema: schema(
      {
        action: { type: "string", enum: ["list", "save", "rename", "delete"] },
        template: { type: "string", description: "rename, delete: its id or name." },
        name: { type: "string", description: "save, rename: the name." },
        change_files: { type: "array", items: { type: "string" }, description: "save: asset ids." },
        change_texts: { type: "array", items: { type: "string" } },
        replace: { type: "boolean", description: "save: take the place of the template with that name." },
      },
      ["action"],
    ),
    readOnly: false,
    run: async (input, ctx) => {
      switch (input.action) {
        case "list": {
          const list = await listTemplates();
          return { text: list.length ? list.map(describe).join("\n") : "No templates yet. save keeps the open video as one." };
        }
        case "save":
          return saveTool(input, ctx);
        case "rename": {
          const t = await templateOf(input.template);
          const name = typeof input.name === "string" ? input.name.trim() : "";
          if (!name) throw new VideoToolError("Pass name, the template's new name.");
          return { text: `"${t.name}" is now "${(await renameTemplate(t.id, name)).name}".` };
        }
        case "delete": {
          const t = await templateOf(input.template);
          if (!videoConfirmAvailable()) throw new VideoToolError("Deleting a template asks the user in the Video view's own dialog, and the Video view isn't on screen. Ask the user to open the Video view, then run this again.");
          if (!(await askVideoConfirm({ kind: "delete-template", template: t }))) throw new VideoToolError(`The user didn't confirm: "${t.name}" was not deleted.`);
          await deleteTemplate(t.id);
          return { text: `Deleted the template "${t.name}" (${mb(t.bytes)}); it's in the trash. The videos made with it don't change.` };
        }
        default:
          throw new VideoToolError("action must be list, save, rename or delete.");
      }
    },
  },
];

/** `create_project` with a template: files by slot id, or in order, and the texts by key. */
export async function projectFromTemplate(input: Json, ctx: VideoCallContext, workspace: string): Promise<{ made: MadeFromTemplate; note: string }> {
  const template = await templateOf(input.template);
  if (template.broken) throw new VideoToolError(`The template "${template.name}" can't be read.`);
  const given = input.files;
  const files: Record<string, string> = {};
  if (Array.isArray(given)) {
    if (given.length > template.slots.length) throw new VideoToolError(`${given.length} files for ${template.slots.length} places. ${describe(template)}`);
    given.forEach((path, i) => (files[template.slots[i].id] = absolute(ctx, workspace, String(path))));
  } else if (given && typeof given === "object") {
    for (const [slot, path] of Object.entries(given)) {
      if (!template.slots.some((s) => s.id === slot)) throw new VideoToolError(`The template has no file "${slot}". ${describe(template)}`);
      files[slot] = absolute(ctx, workspace, String(path));
    }
  }
  const texts = input.texts && typeof input.texts === "object" && !Array.isArray(input.texts) ? Object.fromEntries(Object.entries(input.texts).map(([k, v]) => [k, String(v)])) : {};
  const odd = Object.keys(texts).filter((k) => !template.texts.some((x) => x.key === k));
  if (odd.length) throw new VideoToolError(`The template has no text ${odd.map((k) => `"${k}"`).join(", ")}. ${describe(template)}`);

  const slots = Object.keys(files);
  const bad: string[] = [];
  (await lookAtFiles(slots.map((s) => files[s]))).forEach((seen, i) => {
    const slot = template.slots.find((s) => s.id === slots[i])!;
    const wrong = seen.asset && (slot.kind === "audio" ? seen.asset.kind === "image" : seen.asset.kind === "audio");
    if (seen.error || wrong) bad.push(`${slot.id}: ${seen.path} ${wrong ? `is ${seen.asset!.kind}, and this place takes ${slot.kind === "audio" ? "a sound" : "a video or a photo"}` : `is ${seen.error}`}`);
  });
  if (bad.length) throw new VideoToolError(`Nothing was made. These files can't be used:\n${bad.join("\n")}`);

  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : template.name;
  const made = await makeFromTemplate(workspace, template, { name, files, texts });
  const note = [
    made.unfilled.length ? `Places still with the template's example (replace_media fills them): ${made.unfilled.join(", ")}.` : "",
    made.failed.length ? `Couldn't be brought in: ${made.failed.map((f) => `${f.path} (${f.error})`).join("; ")}.` : "",
    made.missing.length ? `The template had lost these files, and the video was made without them: ${made.missing.join(", ")}.` : "",
    made.covers ? "The template covers areas of its footage (a face, a number plate): they are where they were, and this footage is another. Look at several frames and move them with frame before anything is exported." : "",
  ];
  return { made, note: note.filter(Boolean).join("\n") };
}
