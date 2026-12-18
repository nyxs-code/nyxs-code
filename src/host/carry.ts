// A conversation that changes computers, as it arrives and as it leaves (lib/cloud/sessionHistory.ts).
import type { ChatMessage } from "@/components/Message";
import type { Chat } from "@/lib/chatStore";
import type { CloudAttachment, CloudFile } from "@/lib/cloud/sessionEvents";
import { exportHistory, imageRefs, type CarriedChat, type SessionHistory } from "@/lib/cloud/sessionHistory";
import { base64Of, readText } from "./files";
import type { HostIO } from "./protocol";

/** The conversation as it came, until it is saved in its project: that one may not be cloned yet. */
export const BROUGHT_FILE = "import";
/** What the server takes of a file. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const sizeOf = (base64: string) => Math.floor((base64.length * 3) / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

/** Makes the conversation one of this computer's: its images go to the server from here, for the
 *  user's other devices. */
export async function prepareBrought(io: HostIO, session: string, { chat, from, images }: SessionHistory): Promise<{ chat: CarriedChat; from: string | null }> {
  const messages: ChatMessage[] = [];
  for (const { cloudFiles: _there, ...m } of chat.messages) {
    const files: Record<string, CloudFile> = {};
    for (const ref of imageRefs(m)) {
      const image = images[ref];
      const size = image ? sizeOf(image.data) : 0;
      if (!image || !size || size > MAX_FILE_BYTES) {
        files[ref] = { missing: size > MAX_FILE_BYTES ? "too_large" : "gone" };
        continue;
      }
      const fid = crypto.randomUUID();
      await io.keepFile(session, fid, image.data);
      files[ref] = { fid, name: image.name, mime: image.mime, size };
    }
    messages.push({ ...m, ...(Object.keys(files).length ? { cloudFiles: files } : {}), ...(m.images ? { images: await attached(io, session, m.images) } : {}) });
  }
  const whole = { ...chat, messages };
  await io.keepFile(session, BROUGHT_FILE, base64Of(new TextEncoder().encode(JSON.stringify(whole))));
  return { chat: whole, from };
}

/** What the user attached there has its bytes in it, and no file in the server yet. */
async function attached(io: HostIO, session: string, images: NonNullable<ChatMessage["images"]>): Promise<NonNullable<ChatMessage["images"]>> {
  const out: NonNullable<ChatMessage["images"]> = [];
  for (const { fid: _there, ...image } of images as (NonNullable<ChatMessage["images"]>[number] & CloudAttachment)[]) {
    const data = /^data:[^,]*;base64,(.+)$/s.exec(image.dataUrl)?.[1];
    if (!data || sizeOf(data) > MAX_FILE_BYTES) {
      out.push(image);
      continue;
    }
    const fid = crypto.randomUUID();
    await io.keepFile(session, fid, data);
    out.push({ ...image, fid } as typeof image);
  }
  return out;
}

export async function readBrought(io: HostIO, session: string): Promise<CarriedChat | null> {
  const text = await readText(io, session, BROUGHT_FILE);
  return text ? (JSON.parse(text) as CarriedChat) : null;
}

/** Keeps the whole conversation to send it, and answers its id. Null when it doesn't fit: whoever
 *  takes the session has what the events say. */
export async function keepHistory(io: HostIO, session: string, chat: Chat): Promise<string | null> {
  const bytes = new TextEncoder().encode(exportHistory(chat));
  if (bytes.length > MAX_FILE_BYTES) return null;
  const id = crypto.randomUUID();
  await io.keepFile(session, id, base64Of(bytes));
  return id;
}
