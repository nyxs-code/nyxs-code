import { invoke } from "@/lib/ipc";
import { readArtifactPage, updateArtifactPage } from "../artifactStore";
import { applyRemoteBoard, applyRemoteDesign, readSavedBoard, readSavedDesign } from "../design/designStore";
import { MAIN_BOARD_ID } from "../design/model";
import type { Artifact } from "../types";

// An artifact's parts on this computer, read and written through the same commands the app's own
// writes use, so whatever shows the artifact (the panel, the design editor) refreshes the way it
// does after a local change. A design's own page is its first artboard, `board:main`.

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The part a local page write is, for this artifact. */
export const pagePart = (a: Pick<Artifact, "type">) => (a.type === "design" ? `board:${MAIN_BOARD_ID}` : "page");

const boardOf = (part: string) => (part.startsWith("board:") ? part.slice(6) : null);
const assetOf = (part: string) => (part.startsWith("asset:") ? part.slice(6) : null);

export interface LocalParts {
  /** The part's content here, or null when it has none. */
  read: (a: Artifact, part: string) => Promise<string | null>;
  write: (a: Artifact, part: string, content: string) => Promise<void>;
  remove: (a: Artifact, part: string) => Promise<void>;
  /** Every part the artifact has here, to publish it. */
  list: (a: Artifact) => Promise<string[]>;
}

const ASSET_REF = /assets\/([A-Za-z0-9._-]{1,128})/g;

export const localParts: LocalParts = {
  read: async (a, part) => {
    const board = boardOf(part);
    const asset = assetOf(part);
    try {
      if (part === "page" || board === MAIN_BOARD_ID) return await readArtifactPage(a.id);
      if (part === "design") return (await readSavedDesign(a.id)) || null;
      if (board) return (await readSavedBoard(a.id, board)) || null;
      if (asset) return isTauri ? await invoke<string>("nyxs_artifact_asset_read", { id: a.id, name: asset }) : null;
    } catch {
      return null;
    }
    return null;
  },
  write: async (a, part, content) => {
    const board = boardOf(part);
    const asset = assetOf(part);
    if (part === "page" || board === MAIN_BOARD_ID) await updateArtifactPage(a.id, content);
    else if (part === "design") await applyRemoteDesign(a.id, content);
    else if (board) await applyRemoteBoard(a.id, board, content);
    else if (asset && isTauri) await invoke("nyxs_artifact_asset_write", { id: a.id, name: asset, base64: content });
  },
  remove: async (a, part) => {
    const board = boardOf(part);
    // The canvas drops a removed artboard through `design`; its page file only goes with it.
    if (board && board !== MAIN_BOARD_ID && isTauri) await invoke("nyxs_artifact_board_delete", { id: a.id, board });
  },
  list: async (a) => {
    if (a.type !== "design") return ["page"];
    const parts = [`board:${MAIN_BOARD_ID}`];
    const design = await readSavedDesign(a.id).catch(() => "");
    if (!design) return parts;
    parts.push("design");
    const texts = [design];
    try {
      const doc = JSON.parse(design) as { pages?: { items?: { kind?: string; id?: string; source?: string }[] }[] };
      for (const p of doc.pages ?? []) {
        for (const i of p.items ?? []) {
          if (i.kind !== "artboard" || typeof i.id !== "string" || i.source === "main") continue;
          parts.push(`board:${i.id}`);
          texts.push(await readSavedBoard(a.id, i.id).catch(() => ""));
        }
      }
    } catch {
      // A design that doesn't read goes up as it is; its artboards can't be found.
    }
    const assets = new Set<string>();
    for (const t of texts) for (const m of t.matchAll(ASSET_REF)) assets.add(m[1]);
    for (const name of [...assets].sort()) parts.push(`asset:${name}`);
    return parts;
  },
};
