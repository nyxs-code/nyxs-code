// The images a reply shows are files of this computer, which nobody else can open. As soon as one is
// named a copy is kept for the server (the journal sends it before the event that says so), and the
// message says what became of it in `cloudFiles`. One without an entry is still on its way.
import type { ChatMessage } from "@/components/Message";
import { imagePath } from "@/lib/chatImagePath";
import type { Chat } from "@/lib/chatStore";
import type { CloudFile } from "@/lib/cloud/sessionEvents";
import { imageRefs } from "@/lib/cloud/sessionHistory";
import type { HostIO } from "./protocol";

/** How long after a change of the reply its text is looked through again. */
const LOOK_EVERY_MS = 300;
/** A copy of a file takes nothing; a turn doesn't wait for a disk that doesn't answer. */
const SETTLE_MS = 20_000;

export interface PicturesDeps {
  session: string;
  io: HostIO;
  chat: () => Chat | null;
  /** Where the paths of a reply start from. */
  folder: () => string | null;
  change: (fn: (chat: Chat) => Chat) => void;
}

export class Pictures {
  private deps: PicturesDeps;
  /** The messages looked through as they are. */
  private seen = new WeakSet<ChatMessage>();
  /** What was found, by message and path, and the ones whose file wasn't there. */
  private found = new Set<string>();
  private absent = new Map<string, { message: string; ref: string }>();
  private working = new Set<Promise<void>>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: PicturesDeps) {
    this.deps = deps;
  }

  /** The chat changed. */
  look(): void {
    this.timer ??= setTimeout(() => this.lookNow(), LOOK_EVERY_MS);
  }

  /** The reply is over: all of its images are accounted for. */
  async settle(): Promise<void> {
    this.lookNow();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((r) => (timer = setTimeout(r, SETTLE_MS)));
    await Promise.race([late, this.settled()]);
    clearTimeout(timer);
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async settled(): Promise<void> {
    await Promise.all(this.working);
    // Named before it was written.
    const again = [...this.absent.values()];
    this.absent.clear();
    await Promise.all(again.map((one) => this.keep(one.message, one.ref, true)));
  }

  private lookNow(): void {
    this.close();
    for (const m of this.deps.chat()?.messages ?? []) {
      if (this.seen.has(m)) continue;
      this.seen.add(m);
      for (const ref of imageRefs(m)) {
        const key = `${m.id}\n${ref}`;
        if (m.cloudFiles?.[ref] || this.found.has(key)) continue;
        this.found.add(key);
        const work = this.keep(m.id, ref, false).finally(() => this.working.delete(work));
        this.working.add(work);
      }
    }
  }

  private async keep(message: string, ref: string, last: boolean): Promise<void> {
    const { session, io } = this.deps;
    const path = imagePath(ref, this.deps.folder());
    const fid = crypto.randomUUID();
    let file: CloudFile;
    try {
      if (!path) throw new Error("gone");
      file = { fid, ...(await io.keepImage(session, fid, path)) };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      if (why.includes("too_large")) file = { missing: "too_large" };
      else if (last) file = { missing: "gone" };
      else {
        this.absent.set(`${message}\n${ref}`, { message, ref });
        return;
      }
    }
    this.deps.change((c) => withFile(c, message, ref, file));
  }
}

const withFile = (chat: Chat, message: string, ref: string, file: CloudFile): Chat => ({
  ...chat,
  messages: chat.messages.map((m) => (m.id === message ? { ...m, cloudFiles: { ...m.cloudFiles, [ref]: file } } : m)),
});

/** The server doesn't keep the file `fid`: whoever waited for it is told why. */
export function withoutFile(chat: Chat, fid: string, why: "too_large" | "no_room"): Chat {
  const named = (m: ChatMessage) => Object.values(m.cloudFiles ?? {}).some((f) => "fid" in f && f.fid === fid);
  const attached = (m: ChatMessage) => m.images?.some((i) => "fid" in i && i.fid === fid);
  if (!chat.messages.some((m) => named(m) || attached(m))) return chat;
  return {
    ...chat,
    messages: chat.messages.map((m) => {
      if (named(m)) {
        const files = Object.entries(m.cloudFiles!).map(([ref, f]): [string, CloudFile] => [ref, "fid" in f && f.fid === fid ? { missing: why } : f]);
        return { ...m, cloudFiles: Object.fromEntries(files) };
      }
      if (!attached(m)) return m;
      return { ...m, images: m.images!.map((i) => ("fid" in i && i.fid === fid ? { ...i, fid: undefined } : i)) };
    }),
  };
}
