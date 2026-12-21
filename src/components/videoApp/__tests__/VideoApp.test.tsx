// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VideoHomeHost } from "@/components/video/VideoView";
import { getTranslations } from "@/lib/i18n";
import type { VideoProjectInfo } from "@/lib/video/videoApi";

const info = (slug: string): VideoProjectInfo => ({
  slug,
  kind: "nyxs",
  path: `C:/work/videos/${slug}`,
  name: slug,
  compositions: [{ id: "main", name: "Main", width: 1080, height: 1920, fps: 30, durationInFrames: 900, source: "timeline" }],
  updatedAt: 1,
  thumbnail: null,
  installed: true,
});

const h = vi.hoisted(() => ({
  view: null as null | { workspace: string | null; chatId?: string; home?: (host: VideoHomeHost) => ReactNode; onProjectChange?: (p: VideoProjectInfo | null) => void },
  pane: null as null | Record<string, unknown>,
  toolChat: [] as (string | undefined)[],
  made: [] as string[],
  opened: [] as string[],
  edited: [] as string[],
  listeners: {} as Record<string, (e: { payload: unknown }) => void>,
  /** What `video_app_take_open` hands over next. */
  waiting: null as null | Record<string, string>,
  /** Nyxs' open folder, what its picker answers, and the folders saved as Nyxs'. */
  folder: "C:/work" as string | null,
  picked: null as string | null,
  saved: [] as (string | null)[],
}));

vi.mock("@/components/video/VideoView", () => ({
  VideoView: (props: NonNullable<typeof h.view>) => {
    h.view = props;
    return props.home ? props.home({ ...host, workspace: props.workspace }) : null;
  },
}));
vi.mock("../chat/VideoChatPane", () => ({
  VideoChatPane: (props: Record<string, unknown>) => {
    h.pane = props;
    return <div data-testid="chat-pane" />;
  },
}));
vi.mock("../chat/VideoModelDialogs", () => ({ VideoModelDialogs: () => null }));
vi.mock("../useToolHost", () => ({ useToolHost: (chat: string | undefined) => void h.toolChat.push(chat) }));
vi.mock("../ThemeScene", () => ({ ThemeScene: () => null }));
vi.mock("@/components/video/publish/PublishHost", () => ({ PublishHost: () => null }));
vi.mock("@/components/titlebar/WindowControls", () => ({ WindowControls: () => null }));
vi.mock("@/lib/workspace", () => ({
  loadWorkspace: () => h.folder,
  allowWorkspaceAccess: async () => {},
  pickWorkspace: async () => h.picked,
  saveWorkspace: (path: string | null) => {
    h.saved.push(path);
    h.folder = path;
  },
  addRecentWorkspace: () => [],
}));
vi.mock("@/components/video/editVideoFile", async (original) => ({
  ...(await original<typeof import("@/components/video/editVideoFile")>()),
  requestEditVideoFile: (path: string) => void h.edited.push(path),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners[name] = cb;
    return () => {};
  },
}));
vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<typeof import("@/lib/ipc")>()),
  invoke: vi.fn(async (cmd: string) => {
    if (cmd !== "video_app_take_open") return null;
    const req = h.waiting;
    h.waiting = null;
    return req;
  }),
}));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  createProject: vi.fn(async (_ws: string, name: string) => {
    h.made.push(name);
    return info(name.toLowerCase().replace(/\W+/g, "-"));
  }),
}));

/** The Video view's side of the start: making a project opens it, as `runPending` does. */
const host: VideoHomeHost = {
  workspace: "C:/work",
  projects: [info("neon")],
  loading: false,
  error: null,
  pending: null,
  dismissPending: () => {},
  thumbs: {},
  refresh: async () => {},
  open: (slug) => void h.opened.push(slug),
  make: async (_name, make) => {
    const made = await make();
    act(() => h.view?.onProjectChange?.(made));
    return made;
  },
  openVideoFile: async () => null,
  notice: null,
};

const { VideoApp } = await import("../VideoApp");
const { requestVideoOpen } = await import("@/lib/video/videoOpen");
const { setVideoChatContext } = await import("@/lib/video/videoChats");
const tv = getTranslations("en-US").videoApp;

beforeEach(() => {
  localStorage.clear();
  Object.assign(h, { view: null, pane: null, toolChat: [], made: [], opened: [], edited: [], listeners: {}, waiting: null, folder: "C:/work", picked: null, saved: [] });
  setVideoChatContext({ active: () => undefined, workspaceOf: () => undefined });
});
afterEach(cleanup);

describe("Nyxs Video's window", () => {
  it("opens a project of the start by its folder", () => {
    render(<VideoApp />);
    fireEvent.click(screen.getByText("neon"));
    expect(h.opened).toEqual(["neon"]);
  });

  it("makes a project from a request and opens its chat with the request as its first message", async () => {
    render(<VideoApp />);
    expect(screen.queryByTestId("chat-pane")).toBeNull();
    const box = screen.getByRole("textbox", { name: tv.placeholder });
    fireEvent.change(box, { target: { value: "Launch teaser for the app" } });
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    expect(h.made).toEqual(["Launch teaser for the app"]);
    expect(screen.getByTestId("chat-pane")).toBeTruthy();
    expect(h.pane).toMatchObject({ workspace: "C:/work", project: { slug: "launch-teaser-for-the-app" }, firstMessage: { text: "Launch teaser for the app", format: "vertical", duration: 30 } });
  });

  it("gives the chat's session to the editor and the tools, and shows its title", async () => {
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: tv.startBlank })));
    expect(h.made).toHaveLength(1);
    expect(h.toolChat.at(-1)).toBeUndefined();
    const onSession = h.pane!.onSession as (s: { id: string; title: string }) => void;
    act(() => onSession({ id: "chat-1", title: "Lyrics and cuts" }));
    expect(h.view?.chatId).toBe("chat-1");
    expect(h.toolChat.at(-1)).toBe("chat-1");
    expect(screen.getByText("Lyrics and cuts")).toBeTruthy();
    // Back at the start: no chat column, no chat for the tools.
    act(() => h.view?.onProjectChange?.(null));
    expect(screen.queryByTestId("chat-pane")).toBeNull();
    expect(h.toolChat.at(-1)).toBeUndefined();
  });

  it("makes a project from a file Nyxs asks it to edit, also one asked before it listened", async () => {
    h.waiting = { file: "C:/work/first.mp4" };
    render(<VideoApp />);
    await act(async () => {});
    expect(h.edited).toEqual(["C:/work/first.mp4"]);
    h.waiting = { file: "C:/work/clip.mp4" };
    await act(async () => h.listeners["video-app-open"]({ payload: null }));
    expect(h.edited).toEqual(["C:/work/first.mp4", "C:/work/clip.mp4"]);
  });

  it("shows the chat whose agent opened the project, in that chat's folder", async () => {
    setVideoChatContext({ active: () => undefined, workspaceOf: (chat) => (chat === "agent-1" ? "D:/other" : undefined) });
    const asked: string[] = [];
    const count = (e: Event) => asked.push((e as CustomEvent<{ slug: string }>).detail.slug);
    window.addEventListener("nyxs:open-video", count);
    render(<VideoApp />);
    await act(async () => requestVideoOpen({ chat: "agent-1", slug: "neon" }));
    // The window moves to the agent's folder and asks again there.
    expect(h.view?.workspace).toBe("D:/other");
    expect(asked).toEqual(["neon", "neon"]);
    act(() => h.view?.onProjectChange?.(info("neon")));
    expect(h.pane).toMatchObject({ chatId: "agent-1", project: { slug: "neon" } });
    window.removeEventListener("nyxs:open-video", count);
  });

  it("without a folder, offers Nyxs' picker and keeps the folder as Nyxs'", async () => {
    h.folder = null;
    h.picked = "C:/picked";
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: tv.pickFolder })));
    expect(h.saved).toEqual(["C:/picked"]);
    expect(h.view?.workspace).toBe("C:/picked");
  });

  it("asked for a video without a folder, picks one first and then makes it", async () => {
    h.folder = null;
    h.picked = "C:/picked";
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: tv.startBlank })));
    expect(h.view?.workspace).toBe("C:/picked");
    expect(h.made).toHaveLength(1);
    expect(screen.getByTestId("chat-pane")).toBeTruthy();
  });

  it("follows the folder Nyxs opens, but not under an open project", async () => {
    render(<VideoApp />);
    h.folder = "D:/next";
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "optimicer.workspace.v1::7" })));
    expect(h.view?.workspace).toBe("D:/next");
    act(() => h.view?.onProjectChange?.(info("neon")));
    h.folder = "E:/later";
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "optimicer.workspace.v1::7" })));
    expect(h.view?.workspace).toBe("D:/next");
    act(() => h.view?.onProjectChange?.(null));
    expect(h.view?.workspace).toBe("E:/later");
  });
});
