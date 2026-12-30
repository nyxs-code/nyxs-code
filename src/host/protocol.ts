// What crosses the host's channel with the server (docs/nube-spec.md, "Canal del host"): one JSON
// message per line of this process's stdin and stdout.
import type { AskAnswer } from "@/lib/agentTools";
import type { CompactWindow } from "@/lib/claudeCodeCompactWindow";
import type { SessionDelta } from "@/lib/cloud/sessionEvents";

export const PROTOCOL = 1;

/** What it takes to make a session. Comes with every message: the computer may have been wiped. */
export interface SessionStart {
  title?: string | null;
  repo?: { url: string; branch?: string | null } | null;
  /** The other repositories it works with. The user can add one at any moment: it comes with the next
   *  message. */
  repos?: { url: string; branch?: string | null }[] | null;
  /** The branch of the session's worktrees. */
  branch?: string | null;
  /** The user's settings without any key: `{ providers, nyxs, permissionMode, language… }`. */
  settings?: {
    providers?: unknown;
    nyxs?: unknown;
    permissionMode?: string | null;
    language?: string | null;
    /** A folder of this computer to work in, instead of a repository to clone. */
    folder?: string | null;
    [key: string]: unknown;
  } | null;
}

/** What the user attached. Its bytes come before the message, in `file`s; `host.ts` joins them. */
export interface MessageFile {
  id: string;
  name: string;
  type: string;
  bytes?: Uint8Array<ArrayBuffer>;
}

export interface UserMessage {
  type: "message";
  session: string;
  id: string;
  device?: string | null;
  text: string;
  files?: MessageFile[] | null;
  model?: string | { id: string; provider?: string | null; effort?: string | null } | null;
  effort?: string | null;
  mode?: string | null;
  /** The size the user wants Claude Code to compact at, from this message on. */
  compactWindow?: CompactWindow | null;
  start?: SessionStart | null;
}

/** A conversation of one of the user's computers goes on here. Its file is the text of
 *  `exportHistory` (lib/cloud/sessionHistory.ts). */
export interface ImportRequest {
  type: "import";
  session: string;
  id: string;
  device?: string | null;
  files?: MessageFile[] | null;
  start?: SessionStart | null;
}

/** One of the user's computers takes the session: its work goes to the remote. */
export interface HandoffRequest {
  type: "handoff";
  session: string;
  id: string;
  device?: string | null;
  /** The user knows that the session's commits have files with keys. */
  allowSecrets?: boolean | null;
}

export type ToHost =
  | { type: "hello"; protocol: number; account: number; acked?: Record<string, number> }
  | UserMessage
  /** A piece of a file of `message` (or of an `import`), in base64, with where it goes. */
  | { type: "file"; session: string; message: string; id: string; size: number; offset: number; data: string }
  | ImportRequest
  | HandoffRequest
  /** A file of ours that the server doesn't keep. */
  | { type: "refused"; session: string; id: string; why: string }
  | { type: "withdraw"; id: string; session?: string }
  | { type: "stop"; id?: string; session: string }
  | { type: "answer"; id?: string; session: string; question: string; answers: AskAnswer[] | null; device?: string | null }
  | { type: "delete"; id?: string; session: string }
  | { type: "ack"; session: string; n: number }
  | { type: "secrets"; req: number; items: { key: string; value: string }[] | Record<string, string> };

export type FromHost =
  | { type: "ready"; protocol: number; running: string[] }
  | { type: "taken" | "withdrawn"; id: string }
  | { type: "event"; session: string; n: number; kind: string; data: unknown }
  /** What goes before the event `n` was lost here: the server takes it as the next one. */
  | { type: "gap"; session: string; n: number }
  | { type: "delta"; session: string; data: SessionDelta }
  /** A piece of a file that the next event names. */
  | { type: "file"; session: string; id: string; name: string; mime: string; size: number; offset: number; data: string }
  | { type: "busy"; turns: number }
  | { type: "secrets"; req: number };

/** This process's hands: the channel, the journals on disk and the memory for the keys. */
export interface HostIO {
  /** The next lines from the server. `stop`: save and leave. */
  read: () => Promise<{ lines: string[]; stop: boolean }>;
  /** Queues lines for the server; answers how many bytes wait to go out. */
  write: (lines: string[]) => Promise<number>;
  journals: () => Promise<string[]>;
  readJournal: (session: string) => Promise<string>;
  appendJournal: (session: string, text: string) => Promise<void>;
  replaceJournal: (session: string, text: string) => Promise<void>;
  /** Keeps a copy of a picture, under an id, to send it. The error's text is why it can't be. */
  keepImage: (session: string, id: string, path: string) => Promise<{ name: string; mime: string; size: number }>;
  /** Keeps bytes, in base64. */
  keepFile: (session: string, id: string, data: string) => Promise<void>;
  /** Up to `len` bytes of a kept file, and how long it is. Null when it isn't here. */
  readFile: (session: string, id: string, offset: number, len: number) => Promise<{ size: number; data: string } | null>;
  forgetFiles: (session: string, which: { ids: string[] } | { but: string[] }) => Promise<void>;
  keepSecrets: (items: Record<string, string>) => Promise<void>;
  log: (line: string) => void;
}

/** A session's id comes from outside and names files. */
export const isSessionId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
