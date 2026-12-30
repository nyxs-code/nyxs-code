// What a cloud session's host tells the app, and how the app turns it back into a chat
// (docs/nube-spec.md, "Sesiones en la nube"). Both ends use this file: the host gives
// `createSessionWriter` its chat as it changes, and the app folds what arrives with `applyEvent` and
// `applyDelta`.
//
// The host runs the same turn as the app, so there is nothing to translate: an event is a change of
// the chat itself (its messages with their tools, diffs, reasoning and to-dos). A cloud session looks
// as a local one because it is made of the same `ChatMessage`s, also the ones with fields added later.
//
// - Events are stored, and are enough on their own: folded from the first one they give the chat.
// - Deltas only go ahead of them (the text as it is written, a command's progress). The server says
//   after which event each one goes, and it is left out for an app that isn't there (`view.seq`);
//   and each text says where it goes (`at`), so after a lost one nothing lands in the wrong place.
//   The next event, at most `STORE_MS` later, says it all again.
import type { ChatMessage } from "@/components/Message";
import type { AskAnswer, AskQuestion } from "@/lib/agentTools";
import type { Chat } from "@/lib/chatStore";
import type { CompactWindow } from "@/lib/claudeCodeCompactWindow";
import type { ContextBreakdown } from "@/lib/claudeCodeUsage";
import type { DiffLine, ToolDetail } from "@/lib/toolDetail";
import type { ImageAttachment } from "@/lib/turnInput";
import type { TurnSide } from "@/lib/useStreamingChats";
import type { VideoSelection } from "@/lib/video/editorSelection";

export type SessionStatus = "queued" | "working" | "needs_input" | "done" | "failed" | "stopped";

/** A question of the agent that waits for the user. */
export interface SessionQuestion {
  id: string;
  questions: AskQuestion[];
}

/** An image of a reply, in the server. `missing` is why it isn't: it wasn't there any more, it is over
 *  what the server takes and can't be made smaller, or the account is out of space. */
export type CloudFile = { fid: string; name: string; mime: string; size: number } | { missing: "gone" | "too_large" | "no_room" };

/**
 * What became of bringing the session to a computer (`id` is the request's). Its work is in `branch`
 * at `sha`, unless it has no repository. `left`: files with keys that weren't sent. `history`: the file
 * with the whole conversation (sessionHistory.ts), when it isn't too large.
 */
export type SessionHandoff =
  | { id: string; branch?: string; sha?: string; left?: number; history?: string; repos?: HandedRepo[] }
  /** `url`: of the repository that couldn't be, when it isn't the session's own. */
  | { id: string; error: "rejected" | "denied" | "offline" | "failed"; detail?: string; url?: string }
  /** The agent committed files that look like they hold keys (`files` has the first of `total`):
   *  nothing is sent until it is asked for again with `allowSecrets`. */
  | { id: string; error: "secrets_committed"; files: string[]; total: number; url?: string };

/** Where the work in one of the session's other repositories went. */
export interface HandedRepo {
  url: string;
  branch: string;
  sha: string;
}

/** What fills the conversation's context. Only its computer can measure it: Claude Code runs there. */
export interface SessionContext {
  /** The model it was measured with. */
  model: string;
  /** The chat's own token count then: what came after is the difference (cloudContext.ts). */
  tokens: number;
  /** The size Claude Code was told to compact at. */
  compactWindow?: CompactWindow | null;
  details: ContextBreakdown;
}

/** The fields of the chat, besides its messages, that the app shows. */
const CHAT_FIELDS = [
  "plan",
  "compactions",
  "compactedUpTo",
  "contextTokens",
  "usageTotals",
  "goal",
  "worktree",
  "repos",
  "model",
  "effort",
  "permissionMode",
] as const;
type ChatFields = Pick<Chat, (typeof CHAT_FIELDS)[number]>;

/** A cloud session as the app has it, made only from what arrived. */
export interface SessionView extends ChatFields {
  /** The server's number of the last event in it: what to ask for the ones after. */
  seq: number;
  title: string;
  status: SessionStatus;
  /** Why it is `failed`, or what it needs. */
  detail?: string;
  /** The last thing it said, in a line. */
  preview: string;
  messages: ChatMessage[];
  question: SessionQuestion | null;
  /** The last one asked for. */
  handoff?: SessionHandoff;
  context?: SessionContext;
  /** What the running turn reports on the side (compacting, retrying). Only in deltas. */
  side?: TurnSide;
}

/** `at` characters stay and `add` goes after them. */
interface TextPatch {
  at: number;
  add: string;
}

/** What changed in one message. */
export interface MessagePatch {
  id: string;
  set?: Partial<ChatMessage>;
  unset?: string[];
  text?: TextPatch;
  reasoning?: Record<string, TextPatch>;
  /** Each one whole. */
  tools?: Record<string, ToolDetail>;
}

export interface SessionEvents {
  status: { status: SessionStatus; detail?: string };
  title: { title: string };
  preview: { text: string };
  /** One that opens has `questions`; one that closes has `closed`, with the answers if there were and
   *  the computer they came from. */
  question: { id: string; questions: AskQuestion[] } | { id: string; closed: true; answers?: AskAnswer[] | null; device?: string };
  /** A message, whole: a new one, after the message `after` (first when null, last without it), or,
   *  when the chat has that id already, in its place. */
  message: { message: ChatMessage; after?: string | null };
  patch: MessagePatch;
  /** Messages that are gone: a reply that ended empty, a chat taken back. */
  remove: { ids: string[] };
  chat: { set?: Partial<ChatFields>; unset?: string[] };
  handoff: SessionHandoff;
  context: SessionContext;
}
export type SessionEventKind = keyof SessionEvents;
export type SessionEvent = { [K in SessionEventKind]: { kind: K; data: SessionEvents[K] } }[SessionEventKind];
/** An event as the server gives it. Of any kind: this app may be older than what wrote it. */
export interface StoredEvent {
  seq: number;
  kind: string;
  data: unknown;
}

export interface SessionDelta {
  messages?: MessagePatch[];
  side?: TurnSide | null;
}

/** An image or a file the user attached: `fid` names it in the server, which has its bytes. */
export type CloudAttachment = { fid?: string };

/** How long changes are gathered before they go out. */
export const DELTA_MS = 50;
/** The longest that text being written goes without an event. */
export const STORE_MS = 3000;
/** The server takes events up to 900 KB; what surrounds `data` is well under the difference. */
export const MAX_EVENT_BYTES = 880 * 1024;
/** A delta over this says so much that it goes as an event (the server takes up to 64 KB). */
const MAX_DELTA_BYTES = 60 * 1024;
/** A piece of text in one event: at most 3 bytes a character in UTF-8, and JSON may escape them. */
const TEXT_PIECE = 100_000;
/** What an image may weigh inside an event when the server doesn't have it apart. */
const MAX_INLINE_IMAGE = 64 * 1024;

export const emptyView = (): SessionView => ({ seq: 0, title: "", status: "queued", preview: "", messages: [], question: null });

// --- what may leave the computer --------------------------------------------------------

/**
 * Hides a turn's secrets. In a text still being written, what could be the start of one is left
 * out until it is known: it would otherwise go out in pieces, each harmless to a search.
 */
export interface Redactor {
  text: (text: string, open?: boolean) => string;
}

/** Shorter values would blank out ordinary words. */
const MIN_SECRET = 6;

export function createRedactor(secrets: Iterable<string>): Redactor {
  const needles = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < MIN_SECRET) continue;
    needles.add(secret);
    // As it is inside a JSON text, which is how most tools print it, and each line of a long one.
    needles.add(JSON.stringify(secret).slice(1, -1));
    for (const line of secret.split(/\r?\n/)) if (line.length >= MIN_SECRET) needles.add(line);
  }
  const list = [...needles].sort((a, b) => b.length - a.length);
  return {
    text(text, open) {
      let out = text;
      for (const n of list) if (out.includes(n)) out = out.split(n).join("[redacted]");
      if (!open) return out;
      let held = 0;
      for (const n of list) {
        for (let len = Math.min(n.length - 1, out.length); len > held; len--) {
          if (out.endsWith(n.slice(0, len))) {
            held = len;
            break;
          }
        }
      }
      return held ? out.slice(0, out.length - held) : out;
    },
  };
}
const NO_SECRETS: Redactor = { text: (t) => t };

// NUL and half surrogate pairs (a text cut in the middle of an emoji) are valid in a JS string and
// in nobody else's: serde_json refuses the pair and Postgres' jsonb the NUL. One character for
// another, so the positions of a text don't move.
// eslint-disable-next-line no-control-regex
const UNFIT = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const fitText = (text: string): string => (text.search(UNFIT) < 0 ? text : text.replace(UNFIT, "\uFFFD"));

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
/** Where to cut `text` at `at` at the most, without splitting a pair. */
const cutAt = (text: string, at: number) => (at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) ? at - 1 : at);

/** A copy of a JSON value without secrets, nor anything another program couldn't read. */
export const withoutSecrets = <T>(value: T, redact: Redactor): T => clean(value, redact);

/** A copy of a JSON value with its texts clean; keys that are undefined are gone, as in JSON. */
function clean<T>(value: T, redact: Redactor): T {
  if (typeof value === "string") return fitText(redact.text(value)) as T;
  if (Array.isArray(value)) return value.map((v) => clean(v ?? null, redact)) as T;
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (v !== undefined) out[fitText(redact.text(k))] = clean(v, redact);
  return out as T;
}

/** An attachment without its bytes when the server has them, or when they don't fit in an event. */
function slimImage<T extends ImageAttachment & CloudAttachment>(image: T): T {
  return image.fid || image.dataUrl.length > MAX_INLINE_IMAGE ? { ...image, dataUrl: "" } : image;
}

/** What was selected in the video editor, without the pictures of what was drawn that don't fit in an event. */
function slimDrawing(video: VideoSelection): VideoSelection {
  const { drawing } = video;
  if (!drawing?.pictures.some((p) => p.dataUrl.length > MAX_INLINE_IMAGE)) return video;
  return { ...video, drawing: { ...drawing, pictures: drawing.pictures.map((p) => (p.dataUrl.length > MAX_INLINE_IMAGE ? { ...p, dataUrl: "" } : p)) } };
}

/**
 * A message as it leaves the computer. Without `responseMessages`: they are the model's own copy
 * of the turn (its tool results whole), which only the host needs to go on. `cleanTool` makes the
 * copy of a tool that is done.
 */
function publicMessage(message: ChatMessage, redact: Redactor, cleanTool?: (tool: ToolDetail) => ToolDetail): ChatMessage {
  const { responseMessages: _own, content, reasoningData, toolData, images, documents, elements, element, video, ...rest } = message;
  const open = message.streaming === true;
  const written = (text: string) => {
    const shown = redact.text(text, open);
    // Half an emoji at the very end: its other half is on its way.
    return fitText(open ? shown.slice(0, isHigh(shown.charCodeAt(shown.length - 1)) ? -1 : undefined) : shown);
  };
  const out: ChatMessage = { ...clean(rest, redact), content: written(content) };
  if (toolData) {
    out.toolData = Object.fromEntries(
      Object.entries(toolData).flatMap(([id, tool]) =>
        tool === undefined ? [] : [[fitText(redact.text(id)), cleanTool && open && tool && !tool.streaming ? cleanTool(tool) : clean(tool, redact)] as const],
      ),
    );
  }
  if (reasoningData) out.reasoningData = Object.fromEntries(Object.entries(reasoningData).map(([id, t]) => [id, written(t)]));
  if (images) out.images = clean(images.map(slimImage), redact);
  if (documents) out.documents = clean(documents.map(({ text: _text, ...d }) => d), redact);
  const slimElement = <T extends { screenshot?: string }>(e: T): T =>
    e.screenshot && e.screenshot.length > MAX_INLINE_IMAGE ? { ...e, screenshot: undefined } : e;
  if (elements) out.elements = clean(elements.map(slimElement), redact);
  if (element) out.element = clean(slimElement(element), redact);
  if (video) out.video = clean(slimDrawing(video), redact);
  return out;
}

// --- the host's side: from the chat to events ----------------------------------------------

/** The session as the host has it. */
export interface HostSession {
  chat: Chat;
  status: SessionStatus;
  detail?: string;
  preview: string;
  question: SessionQuestion | null;
  /** What the question that closed last was answered, and from where. */
  answer?: { answers: AskAnswer[] | null; device?: string };
  handoff?: SessionHandoff;
  context?: SessionContext;
  side?: TurnSide;
}

export interface SessionWriterOptions {
  /** `n` numbers them from the last of `from` on. */
  event: (event: SessionEvent, n: number) => void;
  delta: (delta: SessionDelta) => void;
  redactor?: () => Redactor;
  now?: () => number;
  /** What the events sent so far add up to, for a host that takes a session up again. */
  from?: SessionView;
}

export interface SessionWriter {
  /** The session changed. Goes out within `DELTA_MS`. */
  update: (session: HostSession) => void;
  /** Sends what is waiting now, as events. */
  flush: () => void;
  /** What the events sent so far add up to. */
  stored: () => SessionView;
  /** The next event goes after number `seq`. */
  skipTo: (seq: number) => void;
  /** Nothing else goes out, not even what was waiting. */
  close: () => void;
}

/** Changes that come all the time while something runs, and can wait for the next event. */
const VOLATILE_FIELDS = new Set(["content", "reasoningData", "reasoningTimes", "toolData", "tokens", "writing"]);
const VOLATILE_TOOL = ["progress", "streamBytes", "streamLines", "streamStart", "diff", "added", "removed"] as const;

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

function commonStart(a: string, b: string): number {
  if (b.startsWith(a)) return cutAt(b, a.length);
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return cutAt(b, cutAt(a, i));
}

/** The patch that takes both `a` and `b` to `next`, or null when they are there already. */
function textPatch(a: string, b: string, next: string): TextPatch | null {
  if (a === next && b === next) return null;
  const at = Math.min(commonStart(a, next), commonStart(b, next));
  return { at, add: next.slice(at) };
}

/**
 * What takes a message from how the events left it (`stored`) to how it is, also for an app that has
 * seen the deltas (`live`): a progress that a delta showed and is gone by now has to be said too.
 */
function messagePatch(stored: ChatMessage, live: ChatMessage, next: ChatMessage): MessagePatch | null {
  if (stored === next && live === next) return null;
  const patch: MessagePatch = { id: next.id };
  let changed = false;
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  const at = (m: ChatMessage, key: string) => (m as unknown as Record<string, unknown>)[key];
  for (const key of new Set([...Object.keys(stored), ...Object.keys(live), ...Object.keys(next)])) {
    if (key === "id" || key === "content" || key === "reasoningData" || key === "toolData") continue;
    const value = at(next, key);
    if (same(at(stored, key), value) && same(at(live, key), value)) continue;
    if (value === undefined) unset.push(key);
    else set[key] = value;
  }
  if (Object.keys(set).length) patch.set = set as Partial<ChatMessage>;
  if (unset.length) patch.unset = unset;
  const text = textPatch(stored.content, live.content, next.content);
  if (text) patch.text = text;
  for (const [id, value] of Object.entries(next.reasoningData ?? {})) {
    const one = textPatch(stored.reasoningData?.[id] ?? "", live.reasoningData?.[id] ?? "", value);
    if (one) (patch.reasoning ??= {})[id] = one;
  }
  for (const [id, value] of Object.entries(next.toolData ?? {})) {
    if (same(stored.toolData?.[id], value) && same(live.toolData?.[id], value)) continue;
    (patch.tools ??= {})[id] = value;
  }
  changed = !!(patch.set || patch.unset || patch.text || patch.reasoning || patch.tools);
  return changed ? patch : null;
}

const withoutVolatile = (tool: ToolDetail | undefined) => {
  if (!tool) return undefined;
  const rest: Record<string, unknown> = { ...tool };
  for (const key of VOLATILE_TOOL) delete rest[key];
  return rest;
};

/** Whether a change is worth an event at once: anything but text that grows and progress. */
function isStep(stored: ChatMessage, next: ChatMessage): boolean {
  if (stored === next) return false;
  for (const key of new Set([...Object.keys(stored), ...Object.keys(next)])) {
    if (VOLATILE_FIELDS.has(key)) continue;
    const [a, b] = [stored, next].map((m) => (m as unknown as Record<string, unknown>)[key]);
    if (!same(a, b)) return true;
  }
  // A card's mark in the text (a tool, the plan, the to-dos): without it the app doesn't show it.
  if (next.content.length > stored.content.length && next.content.indexOf("⟦", stored.content.length) >= 0) return true;
  return Object.entries(next.toolData ?? {}).some(
    ([id, tool]) => !tool.streaming && !same(withoutVolatile(stored.toolData?.[id]), withoutVolatile(tool)),
  );
}

const chatFields = (chat: Chat, redact: Redactor): Partial<ChatFields> => {
  const out: Record<string, unknown> = {};
  for (const key of CHAT_FIELDS) if (chat[key] !== undefined) out[key] = chat[key];
  return clean(out, redact) as Partial<ChatFields>;
};

/** A session as everyone else may see it: what the events that tell all of it add up to. */
export function publicView(session: HostSession, seq: number, redact: Redactor = NO_SECRETS, message: (m: ChatMessage, redact: Redactor) => ChatMessage = (m, r) => publicMessage(m, r)): SessionView {
  return {
    seq,
    ...chatFields(session.chat, redact),
    title: clean(session.chat.title, redact),
    status: session.status,
    ...(session.detail ? { detail: clean(session.detail, redact) } : {}),
    preview: clean(session.preview, redact),
    messages: session.chat.messages.map((m) => message(m, redact)),
    question: session.question && clean(session.question, redact),
    ...(session.handoff ? { handoff: clean(session.handoff, redact) } : {}),
    ...(session.context ? { context: clean(session.context, redact) } : {}),
    ...(session.side ? { side: clean(session.side, redact) } : {}),
  };
}

export function createSessionWriter({ event, delta, redactor = () => NO_SECRETS, now = Date.now, from }: SessionWriterOptions): SessionWriter {
  /** The events so far, and the events plus the deltas: what an app that missed nothing has. */
  let stored = from ?? emptyView();
  let live = stored;
  let latest: HostSession | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unstoredSince = 0;
  let closed = false;
  // Each message as it leaves, for the object it was made from: only what changed is made again.
  let made = new WeakMap<ChatMessage, ChatMessage>();
  // The same for the tools that are done of a reply being written: it's another object with each
  // word, and cleaning all of them again took half the time there is between two deltas.
  let madeTools = new WeakMap<ToolDetail, ToolDetail>();
  let madeWith: Redactor | null = null;

  const viewOf = (session: HostSession): SessionView => {
    const redact = redactor();
    if (redact !== madeWith) {
      made = new WeakMap();
      madeTools = new WeakMap();
      madeWith = redact;
    }
    const cleanTool = (tool: ToolDetail) => {
      let out = madeTools.get(tool);
      if (!out) madeTools.set(tool, (out = clean(tool, redact)));
      return out;
    };
    return publicView(session, stored.seq, redact, (m) => {
      let out = made.get(m);
      if (!out) made.set(m, (out = publicMessage(m, redact, cleanTool)));
      return out;
    });
  };

  const store = (one: SessionEvent) => {
    for (const piece of fitted(one)) {
      const next = { seq: stored.seq + 1, ...piece };
      event(piece, next.seq);
      stored = applyEvent(stored, next);
      live = applyEvent(live, next);
    }
  };

  /** Says everything that changed since the last event. */
  const checkpoint = (next: SessionView, answer: HostSession["answer"]) => {
    const keep = new Set(next.messages.map((m) => m.id));
    const gone = stored.messages.filter((m) => !keep.has(m.id)).map((m) => m.id);
    if (gone.length) store({ kind: "remove", data: { ids: gone } });
    // A message in another place goes again, whole; the ones that keep theirs only say what changed.
    next.messages.forEach((m, i) => {
      const had = stored.messages.findIndex((s) => s.id === m.id);
      // The first of a chat that starts goes last: after a computer wiped clean, the app still has
      // what there was before.
      const after = next.messages[i - 1]?.id ?? (stored.messages.length ? null : undefined);
      if (had < 0 || had !== i) {
        if (had >= 0) store({ kind: "remove", data: { ids: [m.id] } });
        store({ kind: "message", data: { message: m, ...(after === undefined ? {} : { after }) } });
        return;
      }
      const patch = messagePatch(stored.messages[i], live.messages.find((l) => l.id === m.id) ?? stored.messages[i], m);
      if (patch) store({ kind: "patch", data: patch });
    });
    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    for (const key of CHAT_FIELDS) {
      if (same(stored[key], next[key])) continue;
      if (next[key] === undefined) unset.push(key);
      else set[key] = next[key];
    }
    if (Object.keys(set).length || unset.length) {
      store({ kind: "chat", data: { ...(Object.keys(set).length ? { set: set as Partial<ChatFields> } : {}), ...(unset.length ? { unset } : {}) } });
    }
    if (next.context && !same(stored.context, next.context)) store({ kind: "context", data: next.context });
    if (stored.question && stored.question.id !== next.question?.id) {
      store({ kind: "question", data: { id: stored.question.id, closed: true, ...(answer ? clean(answer, redactor()) : {}) } });
    }
    if (next.question && stored.question?.id !== next.question.id) store({ kind: "question", data: next.question });
    if (stored.title !== next.title) store({ kind: "title", data: { title: next.title } });
    if (stored.preview !== next.preview) store({ kind: "preview", data: { text: next.preview } });
    // Last, so whoever sees the turn end has the whole turn.
    if (stored.status !== next.status || stored.detail !== next.detail) {
      store({ kind: "status", data: { status: next.status, ...(next.detail ? { detail: next.detail } : {}) } });
    }
    // After all there was to bring.
    if (next.handoff && !same(stored.handoff, next.handoff)) store({ kind: "handoff", data: next.handoff });
    unstoredSince = 0;
  };

  const needsEvent = (next: SessionView): boolean => {
    if (stored.messages.length !== next.messages.length || stored.messages.some((m, i) => m.id !== next.messages[i].id)) return true;
    if (stored.status !== next.status || stored.detail !== next.detail || stored.question?.id !== next.question?.id) return true;
    if (stored.title !== next.title || stored.preview !== next.preview || !same(stored.handoff, next.handoff) || !same(stored.context, next.context)) return true;
    if (CHAT_FIELDS.some((key) => key !== "contextTokens" && !same(stored[key], next[key]))) return true;
    return next.messages.some((m, i) => isStep(stored.messages[i], m));
  };

  /** Sends the deltas. Whether an event has to follow: "now", "later" or not at all. */
  const ahead = (next: SessionView): "now" | "later" | null => {
    const patches: MessagePatch[] = [];
    let behind = !same(stored.contextTokens, next.contextTokens);
    next.messages.forEach((m, i) => {
      const was = live.messages[i];
      const patch = messagePatch(was, was, m);
      if (patch) patches.push(patch);
      behind ||= messagePatch(stored.messages[i], stored.messages[i], m) !== null;
    });
    const side = same(live.side, next.side) ? undefined : (next.side ?? null);
    if (patches.length || side !== undefined) {
      const out: SessionDelta = { ...(patches.length ? { messages: patches } : {}), ...(side !== undefined ? { side } : {}) };
      if (bytesOf(out) > MAX_DELTA_BYTES) return "now";
      delta(out);
      live = applyDelta(live, out);
    }
    return behind ? "later" : null;
  };

  const tick = (force: boolean) => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!latest || closed) return;
    const next = viewOf(latest);
    const side = live.side;
    if (force || needsEvent(next) || (unstoredSince && now() - unstoredSince >= STORE_MS)) {
      checkpoint(next, latest.answer);
      if (!same(side, next.side)) {
        const out: SessionDelta = { side: next.side ?? null };
        delta(out);
        live = applyDelta(live, out);
      }
      return;
    }
    const then = ahead(next);
    if (then === "now") checkpoint(next, latest.answer);
    else if (then) {
      unstoredSince ||= now();
      timer = setTimeout(() => tick(false), Math.max(DELTA_MS, STORE_MS - (now() - unstoredSince)));
      waiting = "store";
    }
  };
  /** What the timer is for: an update doesn't wait for the one of the next event. */
  let waiting: "delta" | "store" = "delta";

  return {
    update(session) {
      latest = session;
      if (closed || (timer && waiting === "delta")) return;
      if (timer) clearTimeout(timer);
      waiting = "delta";
      timer = setTimeout(() => tick(false), DELTA_MS);
    },
    flush: () => tick(true),
    stored: () => stored,
    skipTo(seq) {
      stored = { ...stored, seq };
      live = { ...live, seq };
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

// --- events that fit ------------------------------------------------------------------------

const encoder = new TextEncoder();
const bytesOf = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

/** Lines kept at each end of a diff too long for an event. */
const DIFF_EDGE = 1000;
const MAX_DIFF_LINE = 400;

/** A tool's details cut to fit: the ends of its diff and texts. Its counts stay right. */
function cutTool(tool: ToolDetail): ToolDetail {
  const half = (text: string, max: number) => {
    if (text.length <= max) return text;
    const start = cutAt(text, max / 2);
    return `${text.slice(0, start)}\n…\n${fitText(text.slice(-max / 2))}`;
  };
  const out = { ...tool } as ToolDetail & Record<string, unknown>;
  if (tool.diff) {
    const gap: DiffLine = { type: "hunk", text: "⋯" };
    const lines = tool.diff.length > DIFF_EDGE * 2 ? [...tool.diff.slice(0, DIFF_EDGE), gap, ...tool.diff.slice(-DIFF_EDGE)] : tool.diff;
    out.diff = lines.map((l) => (l.text.length > MAX_DIFF_LINE ? { ...l, text: `${l.text.slice(0, cutAt(l.text, MAX_DIFF_LINE))}…` } : l));
  }
  for (const [key, value] of Object.entries(out)) if (typeof value === "string") out[key] = half(value, 20_000);
  return bytesOf(out) <= MAX_EVENT_BYTES / 2 ? out : { name: tool.name, detail: half(tool.detail, 20_000), startedAt: tool.startedAt, endedAt: tool.endedAt };
}

/** An event as one or more that fit, that together do the same. */
function fitted(one: SessionEvent): SessionEvent[] {
  if (bytesOf(one) <= MAX_EVENT_BYTES) return [one];
  if (one.kind === "message") {
    const { message, after } = one.data;
    const { content, reasoningData, toolData, ...rest } = message;
    const patch: MessagePatch = { id: message.id };
    if (content) patch.text = { at: 0, add: content };
    if (reasoningData) patch.reasoning = Object.fromEntries(Object.entries(reasoningData).map(([id, add]) => [id, { at: 0, add }]));
    if (toolData) patch.tools = toolData;
    const shell = { ...rest, content: "" } as ChatMessage;
    // What is left is what the user attached, already without its bytes: too much is pasted text.
    const base = bytesOf(shell) <= MAX_EVENT_BYTES / 2 ? shell : { ...shell, pasted: undefined, elements: undefined, element: undefined, highlights: undefined };
    return [{ kind: "message", data: { message: clean(base, NO_SECRETS), ...(after === undefined ? {} : { after }) } }, ...fitted({ kind: "patch", data: patch })];
  }
  if (one.kind !== "patch") return [one];

  const { id, text, reasoning, tools, set, unset } = one.data;
  const out: SessionEvent[] = [];
  const push = (data: Omit<MessagePatch, "id">) => out.push({ kind: "patch", data: { id, ...data } });
  const pieces = ({ at, add }: TextPatch, put: (piece: TextPatch) => void) => {
    let from = 0;
    do {
      const to = cutAt(add, Math.min(add.length, from + TEXT_PIECE));
      put({ at: at + from, add: add.slice(from, to) });
      from = to;
    } while (from < add.length);
  };
  for (const [tool, detail] of Object.entries(tools ?? {})) {
    push({ tools: { [tool]: bytesOf(detail) <= MAX_EVENT_BYTES / 2 ? detail : cutTool(detail) } });
  }
  for (const [block, patch] of Object.entries(reasoning ?? {})) pieces(patch, (piece) => push({ reasoning: { [block]: piece } }));
  if (text) pieces(text, (piece) => push({ text: piece }));
  // Each field on its own: one that doesn't fit doesn't take the others with it.
  for (const [key, value] of Object.entries(set ?? {})) if (bytesOf(value) <= MAX_EVENT_BYTES) push({ set: { [key]: value } });
  if (unset?.length) push({ unset });
  return out;
}

// --- the app's side: from events to the chat -------------------------------------------------

/** The text with the patch, or as it was when the patch goes after text that never arrived. */
const patched = (text: string, { at, add }: TextPatch): string => (at > text.length ? text : at === text.length && !add ? text : text.slice(0, at) + add);

function withPatch(message: ChatMessage, patch: MessagePatch): ChatMessage {
  const next: ChatMessage = { ...message, ...patch.set };
  for (const key of patch.unset ?? []) delete (next as unknown as Record<string, unknown>)[key];
  if (patch.text) next.content = patched(message.content, patch.text);
  if (patch.reasoning) {
    const blocks = { ...message.reasoningData };
    for (const [id, one] of Object.entries(patch.reasoning)) blocks[id] = patched(blocks[id] ?? "", one);
    next.reasoningData = blocks;
  }
  if (patch.tools) next.toolData = { ...message.toolData, ...patch.tools };
  return next;
}

function patchMessages(messages: ChatMessage[], patches: MessagePatch[]): ChatMessage[] {
  let next = messages;
  for (const patch of patches) {
    const i = next.findIndex((m) => m.id === patch.id);
    if (i < 0) continue;
    if (next === messages) next = [...messages];
    next[i] = withPatch(next[i], patch);
  }
  return next;
}

/**
 * The session after one event. Messages that don't change keep their object, so only the rows that
 * do are drawn again. An event of a newer version is left out: it adds something this app can't show.
 */
export function applyEvent(was: SessionView, event: StoredEvent): SessionView {
  if (event.seq <= was.seq) return was; // it is in it already
  const view = { ...was, seq: event.seq };
  const one = event as SessionEvent;
  switch (one.kind) {
    case "status": {
      const { detail: _was, side: _side, ...rest } = view;
      const working = one.data.status === "working";
      return { ...rest, ...(working && view.side ? { side: view.side } : {}), status: one.data.status, ...(one.data.detail ? { detail: one.data.detail } : {}) };
    }
    case "title":
      return { ...view, title: one.data.title };
    case "preview":
      return { ...view, preview: one.data.text };
    case "question":
      if ("questions" in one.data) return { ...view, question: { id: one.data.id, questions: one.data.questions } };
      return view.question?.id === one.data.id ? { ...view, question: null } : view;
    case "message": {
      const { message, after } = one.data;
      const had = view.messages.findIndex((m) => m.id === message.id);
      if (had >= 0) return { ...view, messages: view.messages.map((m, i) => (i === had ? message : m)) };
      // After one that isn't there (a part was lost) it goes last rather than nowhere.
      const i = after === null ? 0 : view.messages.findIndex((m) => m.id === after) + 1 || view.messages.length;
      return { ...view, messages: [...view.messages.slice(0, i), message, ...view.messages.slice(i)] };
    }
    case "patch": {
      const messages = patchMessages(view.messages, [one.data]);
      return messages === view.messages ? view : { ...view, messages };
    }
    case "remove": {
      const gone = new Set(one.data.ids);
      return { ...view, messages: view.messages.filter((m) => !gone.has(m.id)) };
    }
    case "chat": {
      const next = { ...view, ...one.data.set };
      for (const key of one.data.unset ?? []) delete (next as unknown as Record<string, unknown>)[key];
      return next;
    }
    case "handoff":
      return { ...view, handoff: one.data };
    case "context":
      return { ...view, context: one.data };
    default:
      return view;
  }
}

/** The session with what is being written right now. `after`: the event it goes after, as the server
 *  says; with another one, the delta isn't for this view. */
export function applyDelta(view: SessionView, delta: SessionDelta, after = view.seq): SessionView {
  if (after !== view.seq) return view;
  const messages = delta.messages ? patchMessages(view.messages, delta.messages) : view.messages;
  const { side: was, ...rest } = view;
  const side = delta.side === undefined ? was : (delta.side ?? undefined);
  if (messages === view.messages && side === was) return view;
  return { ...rest, messages, ...(side ? { side } : {}) };
}
