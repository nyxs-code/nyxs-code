// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";
import { VIDEO_CHAT_EVENT, type SendRequest, type VideoChatUpdate } from "@/lib/videoChatMirror";

/** The windows' events: what this window emits, and a way to deliver one to its listeners. */
const bus = vi.hoisted(() => ({
  emitted: [] as { target: string; event: string; payload: unknown }[],
  listeners: new Map<string, Set<(e: { payload: unknown }) => void>>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  emitTo: vi.fn(async (target: string, event: string, payload: unknown) => {
    bus.emitted.push({ target, event, payload });
  }),
  listen: vi.fn(async (event: string, fn: (e: { payload: unknown }) => void) => {
    let set = bus.listeners.get(event);
    if (!set) bus.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }),
}));

const deliver = (event: string, payload: unknown) => act(() => { for (const fn of bus.listeners.get(event) ?? []) fn({ payload }); });
const sentOf = (event: string) => bus.emitted.filter((e) => e.event === event).map((e) => e.payload);

const { VideoChatPane } = await import("../VideoChatPane");

const t = getTranslations("en-US");
const project = { slug: "neon", name: "Neon light", path: "C:/work/videos/neon" };

beforeEach(() => {
  localStorage.clear();
  bus.emitted = [];
  bus.listeners.clear();
});
afterEach(cleanup);

const reset = (over: Partial<VideoChatUpdate> = {}): VideoChatUpdate => ({
  chatId: "c1",
  seq: 1,
  reset: true,
  head: { title: "Lyrics and cuts", working: false, pending: [], question: null },
  ids: ["u1", "a1"],
  patches: [
    { id: "u1", set: { id: "u1", role: "user", content: "Cut the silences at the start" } },
    { id: "a1", set: { id: "a1", role: "assistant", content: "Done: three silences went." } },
  ],
  ...over,
});

describe("Nyxs Video's chat", () => {
  it("asks Nyxs for the project's chat and shows it as it arrives", async () => {
    const onSession = vi.fn();
    render(<VideoChatPane workspace="C:/work" project={project} onSession={onSession} />);
    await waitFor(() => expect(sentOf(VIDEO_CHAT_EVENT.subscribe)).toEqual([{ project: { workspace: "C:/work", slug: "neon" } }]));
    expect(screen.getByText(t.videoApp.chatEmpty)).toBeTruthy();

    deliver(VIDEO_CHAT_EVENT.update, reset());
    expect(screen.getByText("Cut the silences at the start")).toBeTruthy();
    expect(screen.getByText("Done: three silences went.")).toBeTruthy();
    expect(onSession).toHaveBeenLastCalledWith({ id: "c1", title: "Lyrics and cuts" });

    // A reply being written arrives a piece at a time.
    deliver(VIDEO_CHAT_EVENT.update, { chatId: "c1", seq: 2, ids: ["u1", "a1", "a2"], patches: [{ id: "a2", set: { id: "a2", role: "assistant", content: "Moving the cuts", streaming: true } }] });
    deliver(VIDEO_CHAT_EVENT.update, { chatId: "c1", seq: 3, patches: [{ id: "a2", append: " to the beat." }] });
    // The words of a reply being written are drawn one by one: read the row's text.
    await waitFor(() => expect(document.body.textContent).toContain("Moving the cuts to the beat."));

    // One missed: it asks for the whole chat again.
    deliver(VIDEO_CHAT_EVENT.update, { chatId: "c1", seq: 9, patches: [] });
    expect(sentOf(VIDEO_CHAT_EVENT.subscribe)).toHaveLength(2);
  });

  it("asks for the session whose agent opened the project, when it's given", async () => {
    render(<VideoChatPane workspace="C:/work" project={project} chatId="c5" />);
    await waitFor(() => expect(sentOf(VIDEO_CHAT_EVENT.subscribe)).toEqual([{ project: { workspace: "C:/work", slug: "neon" }, chatId: "c5" }]));
  });

  it("answers the permission card by its id", async () => {
    render(<VideoChatPane workspace="C:/work" project={project} />);
    await waitFor(() => expect(bus.listeners.get(VIDEO_CHAT_EVENT.update)?.size).toBe(1));
    deliver(VIDEO_CHAT_EVENT.update, reset({ head: { title: "T", working: true, pending: [{ id: "p7", toolName: "Bash", input: { command: "ffmpeg -version" }, label: "ffmpeg -version" }], question: null } }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(t.app.reject) }));
    expect(sentOf(VIDEO_CHAT_EVENT.permission)).toEqual([{ id: "p7", decision: { allow: false, rule: null } }]);
  });

  it("sends the start's request once, as the project's first message, with what it asked for", async () => {
    const done = vi.fn();
    const first = { text: "A 30 second clip of the concert", model: "", effort: "high" as const, files: [], pastedContent: [], format: "vertical", duration: 30 };
    render(<VideoChatPane workspace="C:/work" project={project} firstMessage={first} onFirstMessageSent={done} />);
    await waitFor(() => expect(sentOf(VIDEO_CHAT_EVENT.send)).toHaveLength(1));
    const req = sentOf(VIDEO_CHAT_EVENT.send)[0] as SendRequest;
    expect(req).toMatchObject({ chatId: null, effort: "high", start: { format: "vertical", duration: 30 }, project: { workspace: "C:/work", ...project } });
    expect(req.outgoing.userMessage.content).toBe("A 30 second clip of the concert");
    deliver(VIDEO_CHAT_EVENT.sent, { requestId: req.requestId, chatId: "c9" });
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(sentOf(VIDEO_CHAT_EVENT.send)).toHaveLength(1);
  });

  it("says why a message didn't go and gives it back", async () => {
    render(<VideoChatPane workspace="C:/work" project={project} />);
    await waitFor(() => expect(bus.listeners.get(VIDEO_CHAT_EVENT.update)?.size).toBe(1));
    deliver(VIDEO_CHAT_EVENT.update, reset());
    const box = screen.getByRole("textbox", { name: t.videoApp.chatPlaceholder });
    fireEvent.change(box, { target: { value: "Make the cuts land on the beat" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sentOf(VIDEO_CHAT_EVENT.send)).toHaveLength(1));
    const req = sentOf(VIDEO_CHAT_EVENT.send)[0] as SendRequest;
    expect(req.chatId).toBe("c1");
    deliver(VIDEO_CHAT_EVENT.sent, { requestId: req.requestId, error: "model" });
    expect(await screen.findByText(t.videoApp.chatModelUnusable)).toBeTruthy();
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe("Make the cuts land on the beat"));
  });
});
