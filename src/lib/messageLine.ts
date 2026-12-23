import type { ChatMessage } from "@/components/Message";

interface Line {
  json: string;
}

/** Each message's saved JSON, by the message object: a message is replaced on every change, so a
 *  save during a reply serializes only what changed, not the whole transcript again. Held weakly
 *  once it isn't in use: what was saved already is rarely asked for again (a save sends only what
 *  changed), and keeping it doubled the memory of every loaded chat. */
const lines = new WeakMap<ChatMessage, WeakRef<Line>>();

/** How long a line stays for sure after it was last used. */
const IN_USE_MS = 60_000;
/** The lines used since the last turn, and in the one before: these sets keep them alive. */
let current = new Set<Line>();
let previous = new Set<Line>();
let turning: ReturnType<typeof setTimeout> | null = null;

function turn(): void {
  previous = current;
  current = new Set();
  // Another turn lets go of these, unless something uses them.
  turning = previous.size ? setTimeout(turn, IN_USE_MS) : null;
}

/** The message as saved (one line of a session's transcript, one item of a chat's file), without
 *  its `streaming` flag: a message read back from disk is never streaming. */
export function messageLine(message: ChatMessage): string {
  let line = lines.get(message)?.deref();
  if (!line) {
    const { streaming: _streaming, ...rest } = message as ChatMessage & { streaming?: boolean };
    line = { json: JSON.stringify(rest) };
    lines.set(message, new WeakRef(line));
  }
  current.add(line);
  turning ??= setTimeout(turn, IN_USE_MS);
  return line.json;
}
