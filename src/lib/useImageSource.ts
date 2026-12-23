import { useContext, useEffect, useState } from "react";
import { imagePath } from "@/lib/chatImagePath";
import { currentWorkspace } from "@/lib/filePaths";
import { invoke } from "@/lib/ipc";
import { ReplyFiles, ReplyFilesReader } from "@/lib/replyFiles";

/** A web address or inline data the webview can load as is (the CSP's img-src allows them). */
const DIRECT = /^(https?:|data:image\/|blob:)/i;

/** Loaded local images, so scrolling a long chat back doesn't read the same file again. Blob
 *  addresses: the bytes stay with the browser, not as a data URL string a third bigger. The ones
 *  used last go at the end. */
const loaded = new Map<string, { url: string; size: number }>();
/** How many pictures on the page show each one. */
const shown = new Map<string, number>();
/** What the images nobody shows any more may take: the rest are read again when they're needed. */
const KEEP_BYTES = 64 * 1024 * 1024;
/** Long enough for a chat being changed for another that shows the same image. */
const TRIM_AFTER_MS = 5000;
let trimTimer: ReturnType<typeof setTimeout> | undefined;

function trim(): void {
  trimTimer = undefined;
  let kept = 0;
  for (const [key, { url, size }] of [...loaded].reverse()) {
    if (shown.has(key) || (kept += size) <= KEEP_BYTES) continue;
    loaded.delete(key);
    URL.revokeObjectURL(url);
  }
}

/** Notes that `key` is on the page, until the returned function is called. */
function show(key: string): () => void {
  shown.set(key, (shown.get(key) ?? 0) + 1);
  return () => {
    const left = shown.get(key)! - 1;
    if (left) return void shown.set(key, left);
    shown.delete(key);
    const image = loaded.get(key);
    if (!image) return;
    loaded.delete(key);
    loaded.set(key, image);
    trimTimer ??= setTimeout(trim, TRIM_AFTER_MS);
  };
}

const MEDIA_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp" };

/** A file the reply names before it is on disk: looked for again every READ_RETRY_MS, up to
 *  READ_TRIES times (about ten seconds). */
const NOT_THERE_YET = /not found|no such file|cannot find|can't find|couldn't open|os error 2|empty/i;
const READ_RETRY_MS = 1200;
const READ_TRIES = 8;

export type ImageSource = { state: "loading" } | { state: "ready"; url: string } | { state: "failed" };

async function fromDisk(path: string): Promise<Blob> {
  const bytes = await invoke<ArrayBuffer>("nyxs_chat_image_bytes", { path });
  return new Blob([bytes], { type: MEDIA_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "" });
}

async function contentOf(key: string, read: () => Promise<Blob>): Promise<string> {
  const known = loaded.get(key);
  if (known) return known.url;
  const image = await read();
  // Another picture of the same file may have read it meanwhile.
  const meanwhile = loaded.get(key);
  if (meanwhile) return meanwhile.url;
  const url = URL.createObjectURL(image);
  loaded.set(key, { url, size: image.size });
  return url;
}

/** What the webview can draw for an image of a reply: its address, or the content of a file, of this
 *  PC or, when the reply was written in another computer, of the server. */
export function useImageSource(src: string): ImageSource {
  const direct = DIRECT.test(src.trim());
  const fromServer = useContext(ReplyFilesReader);
  const kept = useContext(ReplyFiles)?.[src.trim()];
  const fid = fromServer && kept && "fid" in kept ? kept.fid : null;
  // Its name here: a path, or the server's id, which no path looks like.
  const path = direct ? null : fromServer ? fid && `cloud:${fid}` : imagePath(src, currentWorkspace());
  const [read, setRead] = useState<{ path: string; source: ImageSource } | null>(() => (path && loaded.has(path) ? { path, source: { state: "ready", url: loaded.get(path)!.url } } : null));
  useEffect(() => {
    if (direct || !path) return;
    let alive = true;
    let timer = 0;
    let tries = 0;
    const gone = show(path);
    // Any folder on this computer (a CLI agent saves its pictures in its own): the reply only
    // draws the user a picture of their own machine. A file not written yet when the reply names
    // it (a picture still being saved) is looked for again for a few seconds.
    const readFile = () =>
      void contentOf(path, () => (fromServer && fid ? fromServer(fid) : fromDisk(path)))
        .then((url) => {
          if (alive) setRead({ path, source: { state: "ready", url } });
        })
        .catch((e) => {
          if (!alive) return;
          if (NOT_THERE_YET.test(String((e as { message?: string })?.message ?? e)) && ++tries < READ_TRIES) timer = window.setTimeout(readFile, READ_RETRY_MS);
          else setRead({ path, source: { state: "failed" } });
        });
    readFile();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      gone();
    };
  }, [direct, path, fromServer, fid]);
  if (direct) return { state: "ready", url: src.trim() };
  // Named by the reply, and its file isn't in the server yet.
  if (fromServer && !kept) return { state: "loading" };
  if (!path) return { state: "failed" };
  return read?.path === path ? read.source : { state: "loading" };
}
