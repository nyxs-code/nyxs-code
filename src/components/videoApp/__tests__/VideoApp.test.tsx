// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VideoHomeHost } from "@/components/video/VideoView";
import { getTranslations } from "@/lib/i18n";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import type { PageHost } from "../pageHost";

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
  /** The project of each chat, as the engine says it. */
  projects: {} as Record<string, { workspace: string; slug: string }>,
  made: [] as string[],
  opened: [] as string[],
  edited: [] as string[],
  listeners: {} as Record<string, (e: { payload: unknown }) => void>,
  /** What `app_take_open` hands over next. */
  waiting: null as null | Record<string, string>,
  /** The saved folder, what the picker answers, and the folders saved since. */
  folder: "C:/work" as string | null,
  picked: null as string | null,
  saved: [] as (string | null)[],
  /** What each file picker answers, and what was left for the editor. */
  files: [] as (string | string[])[],
  openings: [] as [string, unknown][],
  card: () => {},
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
// The chats' engine has its own tests (chat/__tests__/useVideoEngine.test.tsx).
vi.mock("../chat/VideoChats", async () => {
  const { ChatProjectsContext } = await import("../chat/videoChatsContext");
  const projectOf = (id: string) => h.projects[id];
  return { VideoChats: ({ children }: { children: ReactNode }) => <ChatProjectsContext value={projectOf}>{children}</ChatProjectsContext> };
});
vi.mock("../ThemeScene", () => ({ ThemeScene: () => null }));
vi.mock("../pages/TemplatesPreview", () => ({ TemplatesPreview: ({ host: page }: { host: PageHost }) => <button onClick={() => page.startIdea("podcast")}>podcast idea</button> }));
vi.mock("../pages/LibraryPreview", () => ({ LibraryPreview: () => null }));
vi.mock("../pages/LibraryPage", () => ({ LibraryPage: ({ host: page }: { host: PageHost }) => <button onClick={() => page.openProject("neon", h.card)}>use the card</button> }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => h.files.shift() ?? null }));
vi.mock("@/components/video/editorOpening", () => ({ openEditorWith: (at: { slug: string }, opening: unknown) => void h.openings.push([at.slug, opening]) }));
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
  loadRecentWorkspaces: () => ["C:/work", "D:/clips"],
  workspaceName: (path: string) => path.split("/").pop(),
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
    if (cmd !== "app_take_open") return null;
    const req = h.waiting;
    h.waiting = null;
    return req;
  }),
}));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  createFromMedia: vi.fn(async (_ws: string, paths: string[]) => {
    h.made.push(paths.join(" + "));
    return info("from-media");
  }),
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
  actions: { renaming: null, busy: null, error: null } as unknown as VideoHomeHost["actions"],
  install: () => {},
  installing: null,
};

const { VideoApp } = await import("../VideoApp");
const { requestVideoOpen } = await import("@/lib/video/videoOpen");
const { setVideoChatContext } = await import("@/lib/video/videoChats");
const tv = getTranslations("en-US").videoApp;

beforeEach(() => {
  localStorage.clear();
  Object.assign(h, { view: null, pane: null, projects: {}, made: [], opened: [], edited: [], listeners: {}, waiting: null, folder: "C:/work", picked: null, saved: [], files: [], openings: [] });
  setVideoChatContext({ active: () => undefined, workspaceOf: () => undefined });
});
afterEach(cleanup);

describe("Nyxs Video's window", () => {
  it("opens a project from the sidebar and from its card", () => {
    render(<VideoApp />);
    for (const row of screen.getAllByText("neon")) fireEvent.click(row);
    expect(h.opened).toEqual(["neon", "neon"]);
  });

  it("goes back from a project to the page it was opened from, and keeps what was being written", async () => {
    render(<VideoApp />);
    fireEvent.change(screen.getByRole("textbox", { name: tv.placeholder }), { target: { value: "half a request" } });
    fireEvent.click(screen.getByRole("button", { name: tv.yourVideos }));
    expect(screen.getByRole("heading", { level: 1, name: tv.yourVideos })).toBeTruthy();
    act(() => h.view?.onProjectChange?.(info("neon")));
    act(() => h.view?.onProjectChange?.(null));
    expect(screen.getByRole("button", { name: tv.yourVideos }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: tv.navHome }));
    expect((screen.getByRole("textbox", { name: tv.placeholder }) as HTMLTextAreaElement).value).toBe("half a request");
  });

  it("opens a project from the library with its card ready", async () => {
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: tv.navLibrary })));
    fireEvent.click(await screen.findByText("use the card"));
    expect(h.openings).toEqual([["neon", h.card]]);
    expect(h.opened).toEqual(["neon"]);
  });

  it("writes an idea in the composer, with its format and length", async () => {
    render(<VideoApp />);
    fireEvent.click(await screen.findByText("podcast idea"));
    const box = screen.getByRole("textbox", { name: tv.placeholder }) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe(tv.ideaPodcastPrompt));
    expect(screen.getByRole("button", { name: `${tv.duration}: ${tv.minutes.replace("{n}", "10")}` })).toBeTruthy();
  });

  it("asks a quick action's files, makes the video with them and leaves its tool ready", async () => {
    h.files = [["C:/a.mp4", "C:/b.jpg"], "C:/song.mp3"];
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByText(tv.qaBeat)));
    expect(h.made).toEqual(["C:/a.mp4 + C:/b.jpg + C:/song.mp3"]);
    expect(h.openings).toEqual([["from-media", "beat"]]);
  });

  it("makes nothing when a quick action's second picker is cancelled", async () => {
    h.files = [["C:/a.mp4"]];
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByText(tv.qaBeat)));
    expect(h.made).toEqual([]);
    expect(h.openings).toEqual([]);
  });

  it("records on an empty video", async () => {
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByText(tv.qaRecord)));
    expect(h.made).toEqual([tv.untitled]);
    expect(h.openings).toEqual([["untitled-video", "record"]]);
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

  it("gives the chat's session to the editor, and shows its title", async () => {
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByText(tv.startBlank)));
    expect(h.made).toHaveLength(1);
    const onSession = h.pane!.onSession as (s: { id: string; title: string }) => void;
    act(() => onSession({ id: "chat-1", title: "Lyrics and cuts" }));
    expect(h.view?.chatId).toBe("chat-1");
    expect(screen.getByText("Lyrics and cuts")).toBeTruthy();
    // Back at the start: no chat column.
    act(() => h.view?.onProjectChange?.(null));
    expect(screen.queryByTestId("chat-pane")).toBeNull();
  });

  it("makes a project from a file Nyxs Code asks it to edit, also one asked before it listened", async () => {
    h.waiting = { file: "C:/work/first.mp4" };
    render(<VideoApp />);
    await act(async () => {});
    expect(h.edited).toEqual(["C:/work/first.mp4"]);
    h.waiting = { file: "C:/work/clip.mp4" };
    await act(async () => h.listeners["app-open-request"]({ payload: null }));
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

  it("opens the project of the chat whose notification was clicked, in its folder", async () => {
    h.projects = { "chat-1": { workspace: "D:/other", slug: "teaser" } };
    const asked: string[] = [];
    const count = (e: Event) => asked.push((e as CustomEvent<{ slug: string }>).detail.slug);
    window.addEventListener("nyxs:open-video", count);
    render(<VideoApp />);
    await act(async () => h.listeners["notification-open"]({ payload: "gone" }));
    expect(asked).toEqual([]);
    await act(async () => h.listeners["notification-open"]({ payload: "chat-1" }));
    await waitFor(() => expect(asked).toEqual(["teaser"]));
    expect(h.view?.workspace).toBe("D:/other");
    window.removeEventListener("nyxs:open-video", count);
  });

  it("without a folder, offers the picker and keeps the folder for the next start", async () => {
    h.folder = null;
    h.picked = "C:/picked";
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getAllByRole("button", { name: tv.pickFolder })[0]));
    expect(h.saved).toEqual(["C:/picked"]);
    expect(h.view?.workspace).toBe("C:/picked");
  });

  it("asked for a video without a folder, picks one first and then makes it", async () => {
    h.folder = null;
    h.picked = "C:/picked";
    render(<VideoApp />);
    await act(async () => fireEvent.click(screen.getByText(tv.qaRecord)));
    expect(h.view?.workspace).toBe("C:/picked");
    expect(h.made).toHaveLength(1);
    expect(screen.getByTestId("chat-pane")).toBeTruthy();
  });

  it("changes the folder from the sidebar, among the last ones", async () => {
    render(<VideoApp />);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(tv.folderHint) }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "clips" })));
    expect(h.saved).toEqual(["D:/clips"]);
    expect(h.view?.workspace).toBe("D:/clips");
  });

  it("opens a file of another folder there, which is its folder from then on", async () => {
    h.waiting = { workspace: "D:/next", file: "D:/next/clip.mp4" };
    render(<VideoApp />);
    await waitFor(() => expect(h.edited).toEqual(["D:/next/clip.mp4"]));
    expect(h.view?.workspace).toBe("D:/next");
    expect(h.saved).toEqual(["D:/next"]);
  });
});
