// A picture from the disk as a model is given it.

import { invoke } from "@/lib/ipc";

export interface AgentPicture {
  data: string;
  mediaType: string;
}

/** Side of the checks that stand for nothing, in pixels of the picture. */
const CHECK = 16;

/** Whether a PNG says it has transparency: its color type, right after its size. */
function mayBeClear(head: string): boolean {
  const type = atob(head.slice(0, 40)).charCodeAt(25);
  return type === 4 || type === 6;
}

/** Puts a picture over grey checks where it is transparent. A model is shown the colors a PNG keeps under what is
 *  transparent as if they were there: a cut out person came with the background that had been taken out. */
async function overChecks(picture: AgentPicture): Promise<AgentPicture> {
  const bytes = Uint8Array.from(atob(picture.data), (c) => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: picture.mediaType }));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data: points } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let clear = false;
  for (let i = 3; i < points.length && !clear; i += 4) clear = points[i] < 255;
  if (!clear) return picture;
  ctx.globalCompositeOperation = "destination-over";
  for (let y = 0; y < canvas.height; y += CHECK) {
    for (let x = 0; x < canvas.width; x += CHECK) {
      ctx.fillStyle = (x + y) % (CHECK * 2) ? "#c8c8c8" : "#f2f2f2";
      ctx.fillRect(x, y, CHECK, CHECK);
    }
  }
  const [, data] = canvas.toDataURL("image/png").split(",");
  return { data, mediaType: "image/png" };
}

/** Reads a picture for a model. What is transparent in it shows as grey checks. */
export async function readPicture(path: string): Promise<AgentPicture> {
  const read = await invoke<{ base64: string; mediaType: string }>("agent_read_image", { path, scope: null });
  const picture = { data: read.base64, mediaType: read.mediaType };
  if (picture.mediaType !== "image/png" || !mayBeClear(picture.data)) return picture;
  return overChecks(picture);
}
