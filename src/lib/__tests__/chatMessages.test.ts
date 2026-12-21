import { describe, it, expect } from "vitest";
import type { ChatMessage } from "@/components/Message";
import {
  canResendBefore,
  dropInterruptedReply,
  interruptedReply,
  shownReply,
  stripToolMarkers,
  lastParts,
  replyIdOf,
  withNextSegment,
  withoutEmptyReply,
  withoutRepeated,
} from "@/lib/chatMessages";

const user = (id: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "user", content: id, createdAt: 0, ...extra });
const reply = (id: string, content = "", extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "assistant", content, createdAt: 0, ...extra });

describe("chatMessages", () => {
  it("drops a saved message repeated under the same id, keeping the last", () => {
    const saved = [user("u"), reply("a", "x"), user("mail"), reply("a", "x")];
    expect(withoutRepeated(saved).map((m) => m.id)).toEqual(["u", "mail", "a"]);
    const clean = [user("u"), reply("a", "x")];
    expect(withoutRepeated(clean)).toBe(clean);
  });

  it("can resend a reply unless its user message had images", () => {
    expect(canResendBefore([user("u"), reply("a", "x")], 1)).toBe(true);
    expect(canResendBefore([user("u", { images: [{} as never] }), reply("a", "x")], 1)).toBe(false);
    expect(canResendBefore([reply("a", "x")], 0)).toBe(false);
  });

  it("drops the replies after the last user message", () => {
    const msgs = [user("u1"), reply("a1", "x"), user("u2"), reply("a2", "cortada")];
    expect(dropInterruptedReply(msgs).map((m) => m.id)).toEqual(["u1", "a1", "u2"]);
    // A turn Claude Code started on its own comes after the reply before it, which ended whole.
    const woken = [user("u1"), reply("a1", "ok", { responseMessages: [{}] as never }), reply("a2", "cortada")];
    expect(dropInterruptedReply(woken).map((m) => m.id)).toEqual(["u1", "a1"]);
    const whole = [user("u1")];
    expect(dropInterruptedReply(whole)).toBe(whole);
  });

  it("strips the tool, todo and plan markers", () => {
    expect(stripToolMarkers("Hecho ⟦TOOL⟧x⟦/TOOL⟧\n\n\n\nfin⟦PLAN⟧")).toBe("Hecho \n\nfin");
  });

  it("drops a reply only when it is empty", () => {
    const msgs = [user("u"), reply("a"), reply("b", "", { toolData: {} })];
    expect(withoutEmptyReply(msgs, "a").map((m) => m.id)).toEqual(["u", "b"]);
    expect(withoutEmptyReply(msgs, "b").map((m) => m.id)).toEqual(["u", "a", "b"]);
  });

  it("starts a new reply after messages delivered mid-turn", () => {
    const msgs = [user("u"), reply("a", "parcial", { streaming: true })];
    const next = withNextSegment(msgs, "a", [user("q")], "b", 5);
    expect(next.map((m) => m.id)).toEqual(["u", "a", "q", "b"]);
    expect(next[1].streaming).toBe(false);
    expect(next[3]).toMatchObject({ role: "assistant", content: "", streaming: true, startedAt: 5 });
    expect(withNextSegment([user("u"), reply("a")], "a", [], "b", 5).map((m) => m.id)).toEqual(["u", "b"]);
  });

  it("knows every part of a reply cut several times as the same one, and which is the last", () => {
    let chat = withNextSegment([user("u"), reply("a", "x")], "a", [user("q")], "b", 5);
    chat = withNextSegment(chat.map((m) => (m.id === "b" ? { ...m, content: "y" } : m)), "b", [user("r")], "c", 6);
    chat = [...chat, user("v"), reply("d", "z")];
    expect(chat.filter((m) => m.role === "assistant").map(replyIdOf)).toEqual(["a", "a", "a", "d"]);
    expect([...lastParts(chat)]).toEqual([["a", "c"], ["d", "d"]]);
  });

  it("says a reply was stopped in the app's language, old chats' too, without touching what is kept", () => {
    const old = "texto\n\n_⏹ Interrumpido por el usuario._";
    expect(shownReply(old, "Interrupted by the user.")).toBe("texto\n\n_⏹ Interrupted by the user._");
    expect(shownReply(`${old}\n`, "ユーザーが中断しました。")).toBe("texto\n\n_⏹ ユーザーが中断しました。_");
    // Only as the mark of its end: a reply that quotes it is left alone.
    const quoted = `${old}\n\ny sigue`;
    expect(shownReply(quoted, "Interrupted by the user.")).toBe(quoted);
  });

  it("marks a stopped reply", () => {
    expect(interruptedReply(reply("a", "texto  ", { streaming: true }))).toMatchObject({
      content: "texto\n\n_⏹ Interrumpido por el usuario._",
      streaming: false,
    });
    expect(interruptedReply(reply("a")).content).toBe("_⏹ Interrumpido por el usuario._");
  });
});
