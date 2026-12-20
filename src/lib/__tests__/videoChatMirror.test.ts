import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/components/Message";
import { applyUpdate, diffChat, EMPTY_MIRROR, videoChatNote, type MirrorState, type VideoChatHead } from "@/lib/videoChatMirror";

const head = (over: Partial<VideoChatHead> = {}): VideoChatHead => ({ title: "Clip", working: false, pending: [], question: null, ...over });
const msg = (id: string, content: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "assistant", content, ...over });

/** Sends every change from Nyxs' side and applies it on Video's, as the two windows do. */
function mirror() {
  let sent: Parameters<typeof diffChat>[0] = null;
  let state: MirrorState = EMPTY_MIRROR;
  const updates: ReturnType<typeof diffChat>[] = [];
  return {
    push(chatId: string | null, messages: ChatMessage[], h: VideoChatHead | null = head()) {
      const out = diffChat(sent, chatId, messages, h);
      updates.push(out);
      if (!out) return null;
      sent = out.next;
      const applied = applyUpdate(state, JSON.parse(JSON.stringify(out.update)));
      if (applied === "resubscribe") throw new Error("missed an update");
      state = applied;
      return out.update;
    },
    get state() {
      return state;
    },
  };
}

describe("video chat mirror", () => {
  it("sends the whole chat first, then nothing while it doesn't change", () => {
    const m = mirror();
    const messages = [msg("u1", "hi", { role: "user" }), msg("a1", "hello")];
    const first = m.push("c1", messages);
    expect(first?.reset).toBe(true);
    expect(m.state.messages.map((x) => x.content)).toEqual(["hi", "hello"]);
    expect(m.push("c1", messages)).toBeNull();
  });

  it("sends only the new text of a reply being written", () => {
    const m = mirror();
    m.push("c1", [msg("a1", "Hel", { streaming: true })]);
    const update = m.push("c1", [msg("a1", "Hello there", { streaming: true })]);
    expect(update?.patches).toEqual([{ id: "a1", append: "lo there" }]);
    expect(update?.ids).toBeUndefined();
    const done = m.push("c1", [msg("a1", "Hello there")]);
    expect(done?.patches).toEqual([{ id: "a1", unset: ["streaming"] }]);
    expect(m.state.messages[0]).toEqual({ id: "a1", role: "assistant", content: "Hello there" });
  });

  it("never sends what the model got back", () => {
    const m = mirror();
    const update = m.push("c1", [msg("a1", "ok", { responseMessages: [{ role: "assistant", content: "x" }] as ChatMessage["responseMessages"] })]);
    expect(JSON.stringify(update)).not.toContain("responseMessages");
  });

  it("keeps the rows nothing changed", () => {
    const m = mirror();
    const u1 = msg("u1", "first", { role: "user" });
    m.push("c1", [u1, msg("a1", "one")]);
    const kept = m.state.messages[0];
    m.push("c1", [u1, msg("a1", "one"), msg("u2", "second", { role: "user" })]);
    expect(m.state.messages[0]).toBe(kept);
    expect(m.state.messages.map((x) => x.id)).toEqual(["u1", "a1", "u2"]);
  });

  it("sends the cards waiting for an answer and when the turn ends", () => {
    const m = mirror();
    m.push("c1", [], head({ working: true }));
    const asked = m.push("c1", [], head({ working: true, pending: [{ id: "p1", toolName: "Bash", input: { command: "ls" }, label: "ls" }] }));
    expect(asked?.head?.pending).toHaveLength(1);
    m.push("c1", [], head());
    expect(m.state.head).toEqual(head());
  });

  it("starts over for another chat, and asks to subscribe again after a missed update", () => {
    const m = mirror();
    m.push("c1", [msg("a1", "one")]);
    const other = m.push("c2", [msg("b1", "two")]);
    expect(other?.reset).toBe(true);
    expect(m.state.messages.map((x) => x.id)).toEqual(["b1"]);
    expect(applyUpdate(m.state, { chatId: "c2", seq: m.state.seq + 2, patches: [] })).toBe("resubscribe");
    expect(applyUpdate(m.state, { chatId: "c3", seq: m.state.seq + 1 })).toBe("resubscribe");
  });

  it("says a project without a chat as an empty one", () => {
    const m = mirror();
    expect(m.push(null, [], null)?.reset).toBe(true);
    expect(m.state).toEqual({ chatId: null, seq: 1, head: null, messages: [] });
    expect(m.push(null, [], null)).toBeNull();
  });

  it("tells the agent which project it edits and what the start asked for", () => {
    const project = { workspace: "C:/videos", slug: "clip", name: "Clip", path: "C:/videos/clip" };
    expect(videoChatNote(project)).toContain('video project "Clip" (slug clip, folder C:/videos/clip), open in Nyxs Video');
    expect(videoChatNote(project, { format: "vertical", duration: 30 })).toContain("format vertical, about 30 seconds long");
  });
});
