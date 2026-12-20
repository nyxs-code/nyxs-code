// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";
import type { VideoProjectInfo } from "@/lib/video/videoApi";
import { VideoHome, type VideoHomeProps } from "../../VideoHome";

const h = vi.hoisted(() => ({ projects: [] as VideoProjectInfo[], listed: [] as string[] }));

vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  listProjects: vi.fn(async (workspace: string) => {
    h.listed.push(workspace);
    return h.projects;
  }),
  onThumbnailReady: vi.fn(async () => () => {}),
}));

const t = getTranslations("en-US");
const tv = t.videoApp;

const project = (name: string, width: number, height: number, seconds: number): VideoProjectInfo => ({
  slug: name.toLowerCase().replace(/\W+/g, "-"),
  kind: "nyxs",
  path: `C:/work/videos/${name}`,
  name,
  compositions: [{ id: "main", name: "Main", width, height, fps: 30, durationInFrames: seconds * 30, source: "timeline" }],
  updatedAt: Date.now() - 12 * 60_000,
  thumbnail: null,
  installed: true,
});

function renderHome(props: Partial<VideoHomeProps> = {}) {
  const calls = { onOpenProject: vi.fn(), onNewVideo: vi.fn(), onAsk: vi.fn(), onIdea: vi.fn() };
  render(<VideoHome workspace="C:/work" {...calls} {...props} />);
  return calls;
}

beforeEach(() => {
  localStorage.clear();
  h.listed = [];
  h.projects = [project("Neon light", 1920, 1080, 208), project("Composer short", 1080, 1920, 58)];
});
afterEach(cleanup);

describe("Nyxs Video's start", () => {
  it("asks for a video and lists the folder's projects with their size, length and last edit", async () => {
    renderHome();
    expect(screen.getByRole("heading", { level: 1, name: tv.title })).toBeTruthy();
    expect(await screen.findByText("Neon light")).toBeTruthy();
    expect(screen.getByText("1920×1080 · 30 fps · 3:28")).toBeTruthy();
    expect(screen.getByText("1080×1920 · 30 fps · 0:58")).toBeTruthy();
    expect(h.listed).toEqual(["C:/work"]);
  });

  it("opens a project by its folder", async () => {
    const calls = renderHome();
    fireEvent.click(await screen.findByText("Composer short"));
    expect(calls.onOpenProject).toHaveBeenCalledWith("C:/work/videos/Composer short");
  });

  it("starts from scratch in the chips' format and length, or from a video the user has", async () => {
    const calls = renderHome();
    fireEvent.click(screen.getByRole("button", { name: `${tv.format}: ${t.videoPanel.presetVertical} 9:16` }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(`^${t.videoPanel.presetSquare} 1:1`) }));
    fireEvent.click(screen.getByRole("button", { name: `${tv.duration}: ${tv.seconds.replace("{n}", "30")}` }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(`^${tv.minutes.replace("{n}", "1")}`) }));
    fireEvent.click(screen.getByRole("button", { name: tv.startBlank }));
    expect(calls.onNewVideo).toHaveBeenLastCalledWith({ from: "blank", format: "square", duration: 60 });
    fireEvent.click(screen.getByRole("button", { name: tv.editExisting }));
    expect(calls.onNewVideo).toHaveBeenLastCalledWith({ from: "existing" });
    await screen.findByText("Neon light");
  });

  it("sends what was typed with the format and length, and empties the box", async () => {
    const calls = renderHome();
    const box = screen.getByRole("textbox", { name: tv.placeholder }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "A 30-second launch video" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(calls.onAsk).toHaveBeenCalledTimes(1);
    const [text, options] = calls.onAsk.mock.calls[0];
    expect(text).toBe("A 30-second launch video");
    expect(options).toMatchObject({ format: "vertical", duration: 30, files: [], pastedContent: [] });
    expect(box.value).toBe("");
    // An empty box sends nothing.
    fireEvent.keyDown(box, { key: "Enter" });
    expect(calls.onAsk).toHaveBeenCalledTimes(1);
    await screen.findByText("Neon light");
  });

  it("writes a picked idea in the composer and sets the chips to its format and length", async () => {
    const calls = renderHome();
    const ideas = screen.getByRole("region", { name: tv.ideasTitle });
    expect(within(ideas).getAllByRole("button")).toHaveLength(6);
    fireEvent.click(within(ideas).getByRole("button", { name: new RegExp(tv.ideaPodcast) }));
    expect(calls.onIdea).toHaveBeenCalledWith("podcast");
    const box = screen.getByRole("textbox", { name: tv.placeholder }) as HTMLTextAreaElement;
    expect(box.value).toBe(tv.ideaPodcastPrompt);
    expect(screen.getByRole("button", { name: `${tv.format}: ${t.videoPanel.presetLandscape} 16:9` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `${tv.duration}: ${tv.minutes.replace("{n}", "10")}` })).toBeTruthy();
    await screen.findByText("Neon light");
  });

  it("shows the projects it is given without listing them again, and a project being made", () => {
    renderHome({
      library: { projects: [project("Given", 1080, 1080, 15)], loading: false, error: null, thumbs: {}, refresh: async () => {} },
      pending: { name: "Launch", line: null, error: null },
    });
    expect(screen.getByText("Given")).toBeTruthy();
    expect(screen.getByText(t.videoPanel.creating.replace("{name}", "Launch"))).toBeTruthy();
    expect(h.listed).toEqual([]);
  });

  it("says how to see videos when no folder is open, without listing any", () => {
    renderHome({ workspace: null });
    expect(screen.getByText(tv.noFolder)).toBeTruthy();
    expect(h.listed).toEqual([]);
  });
});
