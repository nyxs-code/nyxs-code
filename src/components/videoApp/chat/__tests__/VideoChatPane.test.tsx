// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat } from "@/lib/chatStore";
import { getTranslations } from "@/lib/i18n";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emit: vi.fn(), emitTo: vi.fn() }));
// The engine's own module brings the whole agent: the pane only needs its error.
vi.mock("../useVideoEngine", () => ({
  VideoChatSendError: class extends Error {
    reason = "model";
  },
}));

/** The guess of the next message, which has its own tests. */
const guess = vi.hoisted(() => ({ text: undefined as string | undefined, asked: [] as unknown[] }));
vi.mock("@/lib/usePromptSuggestion", () => ({
  usePromptSuggestion: (input: unknown) => {
    guess.asked.push(input);
    return guess.text;
  },
}));

const { VideoChatPane } = await import("../VideoChatPane");
const { VideoChatsContext } = await import("../videoChatsContext");
const { VideoChatSendError } = await import("../useVideoEngine");
type VideoEngine = import("../useVideoEngine").VideoEngine;
type Props = Parameters<typeof VideoChatPane>[0];

const t = getTranslations("en-US");
const project = { slug: "neon", name: "Neon light", path: "C:/work/videos/neon" };
const named = { workspace: "C:/work", ...project };
const chat = (over: Partial<Chat> = {}): Chat => ({
  id: "c1",
  title: "Lyrics and cuts",
  workspace: "C:/work",
  messages: [
    { id: "u1", role: "user", content: "Cut the silences at the start" },
    { id: "a1", role: "assistant", content: "Done: three silences went." },
  ],
  ...over,
});

const actions = {
  openFor: vi.fn(async (): Promise<string | null> => "c1"),
  show: vi.fn(),
  send: vi.fn(async (): Promise<string | null> => "c1"),
  stop: vi.fn(),
  steer: vi.fn(),
  applyPlan: vi.fn(),
  continueCut: vi.fn(),
};
const respondPermission = vi.fn();
let change: (patch: object) => void = () => {};

/** The pane over an engine whose state the test changes. */
function Pane({ engine, ...props }: Partial<Props> & { engine?: object }) {
  const [state, setState] = useState<object>({
    chats: [chat()],
    busyIds: new Set(),
    turnSide: {},
    compactingIds: new Set(),
    compactingSince: new Map(),
    pending: [],
    pendingQuestion: null,
    respondPermission,
    respondQuestion: vi.fn(),
    queue: { items: [], delivering: [], paused: false, edit: vi.fn(), remove: vi.fn(), move: vi.fn(), sendNow: vi.fn(), resume: vi.fn() },
    actions,
    ...engine,
  });
  useLayoutEffect(() => {
    change = (patch) => act(() => setState((s) => ({ ...s, ...patch })));
  }, []);
  return (
    <VideoChatsContext value={state as VideoEngine}>
      <VideoChatPane workspace="C:/work" project={project} {...props} />
    </VideoChatsContext>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  actions.openFor.mockResolvedValue("c1");
  actions.send.mockResolvedValue("c1");
});
afterEach(cleanup);

describe("Nyxs Video's chat", () => {
  it("opens the project's chat, puts it on screen for the tools and follows it", async () => {
    const onSession = vi.fn();
    const { unmount } = render(<Pane onSession={onSession} />);
    expect(screen.getByText(t.videoApp.chatEmpty)).toBeTruthy();
    expect(await screen.findByText("Done: three silences went.")).toBeTruthy();
    expect(actions.openFor).toHaveBeenCalledWith(named, undefined);
    expect(actions.show).toHaveBeenLastCalledWith("c1", named);
    expect(onSession).toHaveBeenLastCalledWith({ id: "c1", title: "Lyrics and cuts" });

    change({ chats: [chat({ messages: [...chat().messages, { id: "a2", role: "assistant", content: "Moving the cuts to the beat." }] })] });
    expect(await screen.findByText("Moving the cuts to the beat.")).toBeTruthy();

    // The project closes: no chat is on screen, and its agent goes on.
    unmount();
    expect(actions.show).toHaveBeenLastCalledWith(null);
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it("suggests the next message in the box, and Tab writes it", () => {
    guess.text = "add music";
    render(<Pane chatId="c1" />);
    expect(guess.asked.at(-1)).toMatchObject({ activeId: "c1", streaming: false, enabled: true });
    const box = screen.getByPlaceholderText("add music");
    fireEvent.keyDown(box, { key: "Tab" });
    expect((box as HTMLTextAreaElement).value).toBe("add music");
    guess.text = undefined;
  });

  it("goes on at once with the chat whose agent opened the project", () => {
    render(<Pane chatId="c1" />);
    expect(actions.show).toHaveBeenCalledWith("c1", named);
    expect(screen.getByText("Done: three silences went.")).toBeTruthy();
  });

  it("shows only its own chat's permission card", async () => {
    render(<Pane />);
    await screen.findByText("Done: three silences went.");
    const ask = (id: string, chatId: string) => ({ id, chatId, toolName: "Bash", input: { command: "ffmpeg -version" }, label: "ffmpeg -version", resolve: vi.fn() });
    change({ busyIds: new Set(["c1", "c2"]), pending: [ask("p1", "c2")] });
    expect(screen.queryByRole("button", { name: new RegExp(t.app.reject) })).toBeNull();
    change({ pending: [ask("p1", "c2"), ask("p2", "c1")] });
    fireEvent.click(screen.getByRole("button", { name: new RegExp(t.app.reject) }));
    expect(respondPermission).toHaveBeenCalledWith({ allow: false, rule: null });
  });

  it("sends the start's request once, as the project's first message, with what it asked for", async () => {
    actions.openFor.mockResolvedValue(null);
    const done = vi.fn();
    const first = { text: "A 30 second clip of the concert", model: "m", effort: "high" as const, files: [], pastedContent: [], format: "vertical", duration: 30 };
    render(<Pane firstMessage={first} onFirstMessageSent={done} />);
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(actions.send).toHaveBeenCalledTimes(1);
    expect(actions.send).toHaveBeenCalledWith(expect.objectContaining({
      chatId: null, project: named, effort: "high", start: { format: "vertical", duration: 30 }, payload: expect.objectContaining({ message: "A 30 second clip of the concert", model: "m" }),
    }));
    expect(actions.show).toHaveBeenLastCalledWith("c1", named);
  });

  it("sends a second message to the chat the first one is making", async () => {
    actions.openFor.mockResolvedValue(null);
    let made: (id: string) => void = () => {};
    actions.send.mockImplementationOnce(() => new Promise((r) => { made = r; }));
    render(<Pane />);
    const box = screen.getByRole("textbox", { name: t.videoApp.chatPlaceholder });
    for (const value of ["Make a teaser", "With captions"]) {
      fireEvent.change(box, { target: { value } });
      fireEvent.keyDown(box, { key: "Enter" });
    }
    await waitFor(() => expect(actions.send).toHaveBeenCalledTimes(1));
    await act(async () => made("c1"));
    await waitFor(() => expect(actions.send).toHaveBeenCalledTimes(2));
    expect(actions.send).toHaveBeenLastCalledWith(expect.objectContaining({ chatId: "c1" }));
  });

  it("says why a message didn't go and gives it back", async () => {
    actions.send.mockRejectedValueOnce(new VideoChatSendError("model"));
    render(<Pane />);
    await screen.findByText("Done: three silences went.");
    const box = screen.getByRole("textbox", { name: t.videoApp.chatPlaceholder }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Make the cuts land on the beat" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByText(t.videoApp.chatModelUnusable)).toBeTruthy();
    await waitFor(() => expect(box.value).toBe("Make the cuts land on the beat"));
  });

  it("shows the plan and approves it here", async () => {
    const plan = { id: "a2", role: "assistant" as const, content: "Here is the plan.⟦PLAN⟧" };
    render(<Pane engine={{ chats: [chat({ plan: "# Three scenes", messages: [...chat().messages, plan] })] }} />);
    fireEvent.click(await screen.findByRole("button", { name: t.message.viewPlan }));
    expect(screen.getByText("Three scenes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.app.applyPlan }));
    expect(actions.applyPlan).toHaveBeenCalledWith("c1");
    expect(screen.queryByText("Three scenes")).toBeNull();
  });

  it("has no card for the changes of code", async () => {
    render(<Pane engine={{ chats: [chat({ messages: [{ id: "a1", role: "assistant", content: "Done.", changedFiles: ["C:/work/videos/neon/scenes/Title.tsx"] }] })] }} />);
    await screen.findByText("Done.");
    expect(screen.queryByText(/Title\.tsx/)).toBeNull();
  });
});
