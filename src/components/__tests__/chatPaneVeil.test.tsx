// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { ChatPane as Pane } from "@/components/ChatPane";
import type { Chat } from "@/lib/chatStore";

vi.mock("@/lib/ipc", async (load) => ({ ...(await load<object>()), invoke: async () => null }));
vi.mock("@/components/ChatTranscript", () => ({ ChatTranscript: () => null }));
vi.mock("@/components/TurnPrompts", () => ({ TurnPrompts: () => null }));
vi.mock("@/components/ui/claude-style-chat-input", () => ({ ClaudeChatInput: () => null }));

const { ChatPane } = await import("@/components/ChatPane");
const { CLEARED_NOTICE_MS } = await import("@/lib/clearedChats");

const chat = (over: Partial<Chat> = {}): Chat => ({ id: "c1", title: "t", workspace: "/ws", messages: [], ...over });
const written = chat({ messages: [{ id: "a", role: "user", content: "hola", createdAt: 0 }] });
const pane = (c: Chat, over: Partial<ComponentProps<typeof Pane>> = {}) => {
  const props = {
    chat: c, split: false, focused: true, streaming: false, compacting: false, pending: [], question: null,
    transcript: { widthClass: "max-w-3xl", queue: { items: [], delivering: [], paused: false } },
    prompts: { planReady: false }, input: { models: [], selectedModel: "" }, ...over,
  };
  return <ChatPane {...(props as unknown as ComponentProps<typeof Pane>)} />;
};
const veiled = () => !document.querySelector(".mod-chat-veil")!.hasAttribute("data-off");
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("takes the veil off a chat left empty and puts it back with the first message", () => {
  const { rerender } = render(pane(written));
  wait(CLEARED_NOTICE_MS * 2);
  expect(veiled()).toBe(true);
  rerender(pane(chat()));
  wait(CLEARED_NOTICE_MS - 1);
  expect(veiled()).toBe(true);
  wait(1);
  expect(veiled()).toBe(false);
  rerender(pane(written));
  expect(veiled()).toBe(true);
  // Emptied again, it counts from the start.
  rerender(pane(chat()));
  expect(veiled()).toBe(true);
});

it("keeps it where there is something to read without messages", () => {
  render(pane(chat({ projectRole: "coordinator" })));
  wait(CLEARED_NOTICE_MS * 2);
  expect(veiled()).toBe(true);
});
