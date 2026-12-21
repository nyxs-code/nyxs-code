// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VideoHomeHost } from "@/components/video/VideoView";
import { getTranslations } from "@/lib/i18n";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import type { PageHost } from "../../pageHost";
import { VideoHome } from "../../VideoHome";
import type { ComposerHandle } from "../HomeComposer";
import { bannersOf, closeBanner } from "../news";
import { QUICK_ACTIONS } from "../quickTools";
import type { StartLook } from "../startLook";

vi.mock("@/lib/useInstalledVersion", () => ({ useInstalledVersion: () => "0.9.20" }));
vi.mock("../../pages/TemplatesPreview", () => ({ TemplatesPreview: () => null }));
vi.mock("../../pages/LibraryPreview", () => ({ LibraryPreview: () => null }));

const t = getTranslations("en-US");
const tv = t.videoApp;
const DAY = 86_400_000;

const project = (name: string): VideoProjectInfo => ({
  slug: name.toLowerCase().replace(/\W+/g, "-"),
  kind: "nyxs",
  path: `C:/work/videos/${name}`,
  name,
  compositions: [{ id: "main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 208 * 30, source: "timeline" }],
  updatedAt: Date.now() - 12 * 60_000,
  thumbnail: null,
  installed: true,
});

function renderHome(over: Partial<VideoHomeHost> = {}) {
  const calls = { open: vi.fn(), onAsk: vi.fn(), onQuickAction: vi.fn(), onEditExisting: vi.fn(), onPickFolder: vi.fn(), newProject: vi.fn(), goTo: vi.fn() };
  const host = {
    workspace: "C:/work", projects: [project("Neon light"), project("Composer short")], loading: false, error: null, pending: null, thumbs: {}, notice: null, installing: null,
    refresh: async () => {}, dismissPending: () => {}, install: () => {}, make: async () => null, openVideoFile: async () => null,
    actions: { renaming: null, busy: null, error: null } as unknown as VideoHomeHost["actions"],
    open: calls.open,
    ...over,
  } satisfies VideoHomeHost;
  const page = { workspace: host.workspace, projects: host.projects, thumbs: {}, openProject: calls.open, newProject: calls.newProject, startIdea: () => {}, goTo: calls.goTo } satisfies PageHost;
  function Home() {
    const [look, setLook] = useState<StartLook>({ format: "vertical", duration: 30 });
    const composer = useRef<ComposerHandle | null>(null);
    return <VideoHome host={host} page={page} look={look} onLook={setLook} composerRef={composer} onAsk={calls.onAsk} onQuickAction={calls.onQuickAction} onEditExisting={calls.onEditExisting} onPickFolder={calls.onPickFolder} />;
  }
  render(<Home />);
  return calls;
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Nyxs Video's start", () => {
  it("lists the folder's videos with their size, length and last edit, and opens one", () => {
    const calls = renderHome();
    expect(screen.getAllByText("1920×1080 · 30 fps · 3:28")).toHaveLength(2);
    fireEvent.click(screen.getByText("Composer short"));
    expect(calls.open).toHaveBeenCalledWith("composer-short");
    fireEvent.click(screen.getByRole("button", { name: tv.editExisting }));
    expect(calls.onEditExisting).toHaveBeenCalledTimes(1);
  });

  it("says what an empty video will be, following the composer's chips", () => {
    const calls = renderHome();
    expect(screen.getByText(`${t.videoPanel.presetVertical} 9:16 · ${tv.seconds.replace("{n}", "30")}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `${tv.duration}: ${tv.seconds.replace("{n}", "30")}` }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(`^${tv.minutes.replace("{n}", "1")}`) }));
    fireEvent.click(screen.getByText(`${t.videoPanel.presetVertical} 9:16 · ${tv.minutes.replace("{n}", "1")}`));
    expect(calls.newProject).toHaveBeenCalledTimes(1);
  });

  it("sends what was typed with the format and length, and empties the box", () => {
    const calls = renderHome();
    const box = screen.getByRole("textbox", { name: tv.placeholder }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "A 30-second launch video" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(calls.onAsk.mock.calls[0][0]).toBe("A 30-second launch video");
    expect(calls.onAsk.mock.calls[0][1]).toMatchObject({ format: "vertical", duration: 30, files: [], pastedContent: [] });
    expect(box.value).toBe("");
  });

  it("offers the ten quick actions", () => {
    const calls = renderHome();
    const quick = within(screen.getByRole("region", { name: tv.quickTitle }));
    for (const a of QUICK_ACTIONS) expect(quick.getByText(tv[a.name])).toBeTruthy();
    fireEvent.click(quick.getByText(tv.qaShorts));
    expect(calls.onQuickAction.mock.calls[0][0].tool).toBe("shorts");
  });

  it("without a folder, offers to pick one", () => {
    const calls = renderHome({ workspace: null, projects: null });
    fireEvent.click(screen.getByRole("button", { name: tv.pickFolder }));
    expect(calls.onPickFolder).toHaveBeenCalledTimes(1);
  });

  it("shows the version's banners until each is closed", async () => {
    renderHome();
    const news = within(await screen.findByRole("list", { name: tv.whatsNew }));
    expect(news.getAllByRole("listitem")).toHaveLength(3);
    fireEvent.click(news.getByRole("button", { name: tv.newsClose.replace("{title}", "Shorts from long videos") }));
    await waitFor(() => expect(news.getAllByRole("listitem")).toHaveLength(2));
    expect(screen.queryByText(tv.newsShorts)).toBeNull();
  });
});

describe("a version's banners", () => {
  it("last a week from the first time the version ran here, and the closed ones stay closed", () => {
    const start = 1_800_000_000_000;
    expect(bannersOf("0.9.20", start)).toHaveLength(3);
    closeBanner("0.9.20", 0);
    expect(bannersOf("0.9.20", start + 6 * DAY).map((b) => b.slide)).toEqual([1, 2]);
    expect(bannersOf("0.9.20", start + 7 * DAY)).toEqual([]);
    expect(bannersOf("9.9.9", start + 7 * DAY)).toEqual([]);
  });
});
