import { invoke } from "@/lib/ipc";
import { folderOf, showFileNotice } from "@/lib/fileNotices";
import { withoutOldToolImages } from "@/lib/toolImageHistory";
import { messageLine } from "@/lib/messageLine";
import { withoutRepeated } from "@/lib/chatMessages";
import type { ChatMessage } from "@/components/Message";
import type { SerializedFileHistory } from "@/lib/fileHistory";
import type { PermissionMode } from "@/components/ui/claude-style-chat-input";
import type { EffortLevel } from "@/lib/effort";
import type { ChatGoal } from "@/lib/goal";
import type { ProjectSessionFields } from "@/lib/projects/types";
import type { TokenTotals } from "@/lib/projects/projectUsage";
import type { SyncedTranscript } from "@/lib/sessionSync";

/** A Nyxs Video project: the folder its projects live in and its slug there. */
export interface VideoProjectRef {
  workspace: string;
  slug: string;
}

/** `ProjectSessionFields`: a project's coordinator or one of its threads (src/lib/projects). */
export interface Chat extends ProjectSessionFields {
  id: string;
  title: string;
  workspace?: string | null;
  model?: string;
  permissionMode?: PermissionMode;
  messages: ChatMessage[];
  /** The Nyxs Video project this chat edits: reopening the project finds its chat by it. */
  videoProject?: VideoProjectRef;
  contextTokens?: number;
  plan?: string;
  summary?: string;
  compactedUpTo?: number;
  /** Each compaction that finished (`/compact`, or Nyxs' or Claude Code's automatic one mid-turn),
   *  drawn as a divider in the conversation. */
  compactions?: CompactionMark[];
  fileHistory?: SerializedFileHistory;
  /** The session works in its own git worktree (the composer's Worktree switch):
   *  the agent, terminal, diff and PR bar use `path`, while the session stays listed (and
   *  saved) under its project, `workspace`. */
  worktree?: SessionWorktree;
  /** The repositories it works with besides its own. The agent has them as folders of the session's
   *  (sessionFolders.ts). */
  repos?: SessionRepo[];
  /** The worktree the session will work in, made on its first write (a model Nyxs runs itself
   *  on a local folder): until then its turns run in `workspace` and only read it. */
  worktreePending?: PendingWorktree;
  /** The saved environment the session started from: its turns get that environment's variables. */
  environmentId?: string;
  /** The session whose agent created this one (CreateSession): Recents nests it under that one. */
  parentId?: string;
  /** The effort its turns run at: the app's when it was created (or CreateSession's pick), then
   *  whatever the user chooses in it. Sessions from before this was kept use the app's. */
  effort?: EffortLevel;
  /** The goal set with `/goal`: the agent keeps working, turn after turn, until it is met. */
  goal?: ChatGoal;
  /** Its tokens since it started, added up as each turn ends (runAssistantTurn): a project's
   *  Usage settings read it, and the saved session's meta keeps it. */
  usageTotals?: TokenTotals;
  /** The session in the cloud it goes on as, or that it comes from. */
  cloudLink?: CloudLink;
}

/** A session that changed sides is another one there (src/lib/cloud/crossings.ts). */
export interface CloudLink {
  /** The session in the cloud where its work goes on: this one can only be read. */
  to?: string;
  /** The session in the cloud that was brought here as this one. */
  from?: string;
}

export interface CompactionMark {
  /** The message the divider follows. Tied to an id, not an index, so a rewind or an edit
   *  that removes that message takes its divider along. */
  afterId: string;
  /** How long it took. */
  ms: number;
  /** The context before and after, when known. */
  beforeTokens?: number;
  afterTokens?: number;
}

export interface SessionWorktree {
  path: string;
  branch: string;
  /** Of a folder that was in the cloud computer already: its remote's address, where the branch can
   *  go to leave it. */
  remote?: string;
  /** And how many files without a commit came from that folder. */
  brought?: number;
}

/** Another repository a session works with, besides its own (`Chat.repos`). */
export interface SessionRepo {
  url: string;
  /** Its project's folder. */
  workspace: string;
  /** Where the session works in it: a worktree of its own, or the folder when it has no commits. */
  path: string;
  /** The worktree's branch. */
  branch?: string;
}

export interface PendingWorktree extends SessionWorktree {
  /** The branch it starts from (the one picked in the composer); the project's HEAD when unset. */
  base?: string;
}

interface PersistedState {
  version: 1;
  activeId: string | null;
  chats: Chat[];
}

type ChatMeta = Omit<Chat, "messages" | "fileHistory">;

interface IndexState {
  version: 2;
  activeId: string | null;
  chats: ChatMeta[];
  /** Set by the backend instead of the list when the index was corrupt: where it was moved. */
  setAside?: string;
}

interface ChatFile {
  messages: ChatMessage[];
  fileHistory?: SerializedFileHistory;
  /** The version of the session's transcript these messages come from. */
  synced?: SyncedTranscript;
}

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function metaOf(c: Chat): ChatMeta {
  const { messages: _m, fileHistory: _f, ...meta } = c;
  return meta;
}

/** `failed`: the file is there but couldn't be read, so saving over it would lose it. */
export interface LoadedChats {
  chats: Chat[];
  activeId: string | null;
  failed?: boolean;
}

export async function loadChats(): Promise<LoadedChats> {
  if (!isTauri) return { chats: [], activeId: null };
  try {
    const raw = await invoke<string>("nyxs_load_chats");
    if (!raw) return { chats: [], activeId: null };
    const parsed = JSON.parse(raw) as PersistedState | null;
    const chats = (parsed?.chats ?? []).map((c) => ({
      ...c,
      messages: (c.messages ?? []).map((m) => ({ ...m, streaming: false })),
    }));
    return { chats, activeId: parsed?.activeId ?? null };
  } catch (e) {
    console.error("Couldn't load the chats", e);
    return { chats: [], activeId: null, failed: true };
  }
}

/** With `failed` set, the index must not be saved this run: it would replace the real list. */
export async function loadChatIndex(): Promise<LoadedChats> {
  if (!isTauri) return { chats: [], activeId: null };
  try {
    const raw = await invoke<string>("nyxs_load_chat_index");
    if (raw) {
      const parsed = JSON.parse(raw) as IndexState | null;
      if (parsed?.setAside) {
        showFileNotice({ kind: "chatIndexSetAside", file: parsed.setAside, folder: folderOf(parsed.setAside) });
      }
      const chats = (parsed?.chats ?? []).map((m) => ({ ...m, messages: [] as ChatMessage[] }));
      return { chats, activeId: parsed?.activeId ?? null };
    }
    return await migrateLegacyToIndex();
  } catch (e) {
    console.error("Couldn't load the chat index", e);
    return { chats: [], activeId: null, failed: true };
  }
}

async function migrateLegacyToIndex(): Promise<LoadedChats> {
  const legacy = await loadChats();
  if (legacy.failed) return legacy;
  if (!legacy.chats.length) {
    await saveChatIndex([], null);
    return { chats: [], activeId: null };
  }
  for (const c of legacy.chats) await saveChatFile(c);
  await saveChatIndex(legacy.chats, legacy.activeId);
  const chats = legacy.chats.map((c) => ({ ...c, messages: [] as ChatMessage[], fileHistory: undefined }));
  return { chats, activeId: legacy.activeId };
}

/** With `failed` set, the chat's file is still on disk unread: it must not be saved over. */
export async function loadChatMessages(
  id: string,
): Promise<{ messages: ChatMessage[]; fileHistory?: SerializedFileHistory; synced?: SyncedTranscript; failed?: boolean }> {
  if (!isTauri) return { messages: [] };
  try {
    // Raw bytes, parsed once (a string came escaped in the IPC's JSON and was parsed twice).
    const body = await invoke<ArrayBuffer | string>("nyxs_load_chat", { id });
    const raw = typeof body === "string" ? body : new TextDecoder().decode(body);
    if (!raw) return { messages: [] };
    const parsed = JSON.parse(raw) as ChatFile | null;
    return {
      messages: withoutRepeated((parsed?.messages ?? []).map((m) => ({ ...m, streaming: false }))),
      fileHistory: parsed?.fileHistory,
      synced: parsed?.synced,
    };
  } catch (e) {
    console.error(`Couldn't load the chat ${id}`, e);
    return { messages: [], failed: true };
  }
}

const writeQueues = new Map<string, Promise<unknown>>();

/** Runs the writes of one file one after another. The backend runs them on worker threads, where
 *  two sent together could finish in either order and leave the older content on disk. */
function queued<T>(file: string, write: () => Promise<T>): Promise<T> {
  const next = (writeQueues.get(file) ?? Promise.resolve()).then(write, write);
  const tail = next.catch(() => undefined);
  writeQueues.set(file, tail);
  void tail.then(() => {
    if (writeQueues.get(file) === tail) writeQueues.delete(file);
  });
  return next;
}

/** Resolves once the chat writes asked for so far have ended. */
export async function chatWritesDone(): Promise<void> {
  await Promise.all(writeQueues.values());
}

/** Each file-history snapshot's JSON, by the snapshot object. A snapshot holds the backup of every
 *  file the session tracks and isn't changed once made (a change replaces it), so a long session's
 *  history was serialized whole on every save of its chat: a second and more of the window's time
 *  in the error reports. */
const snapshotJson = new WeakMap<object, string>();

/** `JSON.stringify(fileHistory)`, with the snapshots' JSON reused from earlier saves. */
export function fileHistoryJson(fh: SerializedFileHistory): string {
  const { snapshots, trackedFiles, snapshotSequence } = fh;
  // Only the shape `serializeFileHistory` makes; anything else as it is.
  const plain =
    Object.keys(fh).join() === "snapshots,trackedFiles,snapshotSequence" &&
    Array.isArray(snapshots) &&
    snapshots.every((s) => s !== null && typeof s === "object") &&
    trackedFiles !== undefined &&
    snapshotSequence !== undefined;
  if (!plain) return JSON.stringify(fh);
  const items = snapshots.map((s) => {
    let json = snapshotJson.get(s);
    if (json === undefined) {
      json = JSON.stringify(s);
      snapshotJson.set(s, json);
    }
    return json;
  });
  return `{"snapshots":[${items.join(",")}],"trackedFiles":${JSON.stringify(trackedFiles)},"snapshotSequence":${JSON.stringify(snapshotSequence)}}`;
}

/** What `nyxs_save_chat` answers: the file as it is now, or that it has to be sent whole. */
interface ChatSave {
  stamp: { len: number; mtime: number } | null;
  needsWhole: boolean;
}

/** Each chat's file as this window last wrote it: its version and the messages in it. */
const written = new Map<string, { stamp: { len: number; mtime: number }; messages: ChatMessage[] }>();

/** Lets go of what is kept of a chat's file: its messages leave memory. */
export function forgetChatFile(id: string): void {
  written.delete(id);
}

/** The messages after the first `keep`, each in a line of its own, and the end of the file. Rust finds
 *  where a message starts by its lines (`save_chat_end`). */
function fileEnd(chat: Chat, messages: ChatMessage[], keep: number, synced?: SyncedTranscript): string {
  const lines = messages.slice(keep).map((m, i) => `${keep + i ? "," : ""}${messageLine(m)}\n`).join("");
  const fh = chat.fileHistory === undefined ? "" : `,"fileHistory":${fileHistoryJson(chat.fileHistory)}`;
  const from = synced ? `,"synced":${JSON.stringify(synced)}` : "";
  return `${lines}]${fh}${from}}`;
}

/** Whether the chat's file was written. Only what changed since this window last wrote it is sent: a
 *  long chat (31 MB seen) went over whole every 15 s of a reply, and with the PC short of memory
 *  bringing all of it back from the disk held the window for up to two minutes. */
export async function saveChatFile(chat: Chat, synced?: SyncedTranscript): Promise<boolean> {
  if (!isTauri) return true;
  return queued(`chat ${chat.id}`, async () => {
    const messages = withoutOldToolImages(chat.messages);
    // As raw bytes: as an argument, the chat was escaped again into the IPC's JSON (and parsed back
    // in Rust) on every save. The id goes in a header, as Rust keeps it: only letters, digits, `_`
    // and `-`.
    const send = (text: string, more: Record<string, string> = {}) =>
      invoke<ChatSave | null>("nyxs_save_chat", new TextEncoder().encode(text), {
        headers: { "x-chat-id": chat.id.replace(/[^A-Za-z0-9_-]/g, ""), ...more },
      });
    try {
      const last = written.get(chat.id);
      // Until this one is known to be there.
      written.delete(chat.id);
      let keep = 0;
      while (last && keep < messages.length && messages[keep] === last.messages[keep]) keep++;
      let saved =
        last && keep
          ? await send(fileEnd(chat, messages, keep, synced), {
              "x-keep": String(keep),
              "x-len": String(last.stamp.len),
              "x-mtime": String(last.stamp.mtime),
            })
          : null;
      if (!saved || saved.needsWhole) saved = await send(`{"messages":[\n${fileEnd(chat, messages, 0, synced)}`);
      if (saved?.stamp) written.set(chat.id, { stamp: saved.stamp, messages });
      return true;
    } catch (e) {
      console.error(`Couldn't save the chat ${chat.id}`, e);
      return false;
    }
  });
}

/** The index as `saveChatIndex` writes it, so a caller can tell when it hasn't changed. */
export function chatIndexJson(chats: Chat[], activeId: string | null): string {
  const state: IndexState = { version: 2, activeId, chats: chats.map(metaOf) };
  return JSON.stringify(state);
}

/** Whether the index was written. */
export async function saveChatIndex(chats: Chat[], activeId: string | null, json = chatIndexJson(chats, activeId)): Promise<boolean> {
  if (!isTauri) return true;
  return queued("index", async () => {
    try {
      await invoke("nyxs_save_chat_index", { json });
      return true;
    } catch (e) {
      console.error("Couldn't save the chat index", e);
      return false;
    }
  });
}

export async function deleteChatFile(id: string): Promise<void> {
  if (!isTauri) return;
  // Behind the chat's pending saves, or one of them would write the file back.
  await queued(`chat ${id}`, async () => {
    forgetChatFile(id);
    try {
      await invoke("nyxs_delete_chat", { id });
    } catch (e) {
      console.error(`Couldn't delete the chat ${id}`, e);
    }
  });
}
