// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emitTo: vi.fn(async () => undefined) }));

import type { ChatMessage } from "@/components/Message";
import { getTranslations, setLanguage } from "@/lib/i18n";
import { emptyTimeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import { resetVideoControlForTests } from "@/lib/video/videoControl";
import { ReplyChanges } from "../ReplyChanges";
import { ReplyChat } from "../replyChat";

const words = getTranslations("en-US");
const t = words.videoApp;
const reply = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "assistant", content: "Done", ...over });
const markers = () => getTimelineState().timeline!.compositions[0].markers.map((m) => m.label);
const mark = (label: string, by?: string) =>
  act(() => void timelineActions.apply((tl) => ({ ...tl, compositions: [{ ...tl.compositions[0], markers: [...tl.compositions[0].markers, { id: label, frame: tl.compositions[0].markers.length, label }] }] }), { by }));
const show = (messages: ChatMessage[], earlier: string[] = []) =>
  render(
    <ReplyChat value={{ chatId: "c1", earlier }}>
      {messages.map((m) => (
        <ReplyChanges key={m.id} message={m} />
      ))}
    </ReplyChat>,
  );
const undo = () => screen.queryByRole("button", { name: t.undoChanges });
const redo = () => screen.queryByRole("button", { name: t.redoChanges });

beforeEach(async () => {
  setLanguage("en-US");
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  setTimelineIo({ read: async () => JSON.stringify(tl), write: async () => undefined, watch: () => () => undefined });
  await openTimeline("/w", "trip");
});

afterEach(() => {
  cleanup();
  resetTimelineStoreForTests();
  resetVideoControlForTests();
  setTimelineIo();
});

describe("taking back what a reply did to the video", () => {
  it("is only under a reply that changed it", () => {
    show([reply("a1")]);
    expect(undo()).toBeNull();
    mark("one", "c1/a1");
    expect(undo()).not.toBeNull();
    mark("other chat", "c2/a1");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("goes in one press, and then the button brings it back", async () => {
    show([reply("a1")]);
    mark("one", "c1/a1");
    mark("two", "c1/a1");
    fireEvent.click(undo()!);
    await waitFor(() => expect(markers()).toEqual([]));
    expect(undo()).toBeNull();
    fireEvent.click(redo()!);
    await waitFor(() => expect(markers()).toEqual(["one", "two"]));
    expect(undo()).not.toBeNull();
  });

  it("asks first when there are edits after it, and says how many go too", async () => {
    show([reply("a1")]);
    mark("one", "c1/a1");
    mark("mine");
    mark("mine too");
    fireEvent.click(undo()!);
    expect(await screen.findByText(t.undoChangesLater.replace("{n}", "2"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: words.videoPanel.cancel }));
    expect(markers()).toHaveLength(3);
    fireEvent.click(undo()!);
    fireEvent.click(await screen.findByRole("button", { name: words.videoPanel.undo }));
    await waitFor(() => expect(markers()).toEqual([]));
  });

  it("a reply cut in two has it once, under its last part", () => {
    show([reply("a1"), reply("a2", { partOf: "a1" })], ["a1"]);
    mark("one", "c1/a1");
    expect(screen.getAllByRole("button", { name: t.undoChanges })).toHaveLength(1);
  });
});
