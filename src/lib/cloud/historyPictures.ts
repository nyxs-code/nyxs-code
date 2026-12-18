import type { ChatMessage } from "@/components/Message";
import { blobToBase64, bytesToBase64 } from "@/lib/base64";
import { imagePath } from "@/lib/chatImagePath";
import type { Chat } from "@/lib/chatStore";
import { invoke } from "@/lib/ipc";
import { imageRefs, type HistoryImage } from "./sessionHistory";

// The pictures of a conversation that changes computers. A reply names the files of the one it was
// written in, which the other doesn't have: they go inside the conversation to the cloud, and come
// back as files of the server.

/** The whole conversation may take 50 MB. One without some old picture is better than none. */
const MAX_ALL = 30_000_000;
const MAX_ONE = 14_000_000;
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif" };

/** The pictures its replies show, the last ones first if they don't all fit. */
export async function picturesOf(chat: Chat): Promise<Record<string, HistoryImage>> {
  const folder = chat.worktree?.path ?? chat.workspace ?? null;
  const out: Record<string, HistoryImage> = {};
  let size = 0;
  for (const message of [...chat.messages].reverse()) {
    for (const ref of imageRefs(message)) {
      const path = ref in out ? null : imagePath(ref, folder);
      const name = path?.split(/[\\/]/).at(-1) ?? "";
      const mime = TYPES[name.split(".").at(-1)?.toLowerCase() ?? ""];
      if (!path || !mime) continue;
      const bytes = await invoke<ArrayBuffer>("nyxs_chat_image_bytes", { path }).catch(() => null);
      const data = bytes?.byteLength ? bytesToBase64(new Uint8Array(bytes)) : "";
      if (!data || data.length > MAX_ONE || size + data.length > MAX_ALL) continue;
      size += data.length;
      out[ref] = { name, mime, data };
    }
  }
  return out;
}

type Attached = NonNullable<ChatMessage["images"]>[number] & { fid?: string };

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const saveHere = (data: string, mime: string): Promise<string> => {
  const ext = EXTENSIONS[mime];
  return ext ? invoke<string>("nyxs_generated_image_save", { data, ext }) : Promise.reject(new Error(`not kept: ${mime}`));
};

/** As Markdown takes it: a space or a parenthesis ends an address. */
const asAddress = (path: string) => encodeURI(path.replace(/\\/g, "/")).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29"));

function withRef(m: ChatMessage, ref: string, path: string): ChatMessage {
  const address = asAddress(path);
  const content = m.content.split(`](${ref}`).join(`](${address}`).split(`](<${ref}`).join(`](<${address}`);
  const toolData = m.toolData && Object.fromEntries(Object.entries(m.toolData).map(([id, d]) => [id, d.thumbnail === ref ? { ...d, thumbnail: path } : d]));
  return { ...m, content, ...(toolData ? { toolData } : {}) };
}

/** The messages with their pictures in this PC. One that can't be had shows as missing, as it would
 *  if its file had been deleted. */
export async function withPicturesHere(messages: ChatMessage[], images: Record<string, HistoryImage>, file: (id: string) => Promise<Blob>): Promise<ChatMessage[]> {
  const kept = new Map<string, string | null>();
  const keep = async (key: string, read: () => Promise<{ data: string; mime: string }>): Promise<string | null> => {
    const known = kept.get(key);
    if (known !== undefined) return known;
    const path = await read().then((r) => saveHere(r.data, r.mime)).catch(() => null);
    kept.set(key, path);
    return path;
  };
  const out: ChatMessage[] = [];
  for (const message of messages) {
    const { cloudFiles, ...own } = message;
    let m: ChatMessage = own;
    for (const ref of imageRefs(message)) {
      const there = cloudFiles?.[ref];
      const image = images[ref];
      const path = image
        ? await keep(ref, async () => image)
        : there && "fid" in there
          ? await keep(there.fid, async () => ({ data: await blobToBase64(await file(there.fid)), mime: there.mime }))
          : null;
      if (path) m = withRef(m, ref, path);
    }
    if (m.images?.some((i: Attached) => i.fid)) {
      const attached: Attached[] = [];
      for (const { fid, ...image } of m.images as Attached[]) {
        const bytes = fid && !image.dataUrl ? await file(fid).then(blobToBase64).catch(() => null) : null;
        attached.push(bytes ? { ...image, dataUrl: `data:${image.mediaType};base64,${bytes}` } : image);
      }
      m = { ...m, images: attached };
    }
    out.push(m);
  }
  return out;
}
