// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  templates: [] as unknown[],
  packages: [] as unknown[],
  exports: [] as unknown[],
  connected: false,
  picked: null as string[] | null,
  from: [] as unknown[],
  previews: [] as string[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => fake.picked }));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<object>()),
  listTemplates: async () => fake.templates,
  templateTimeline: async () => JSON.stringify((await import("@/lib/video/timelineSchema")).emptyTimeline({ width: 1080, height: 1920, fps: 30, durationInFrames: 90 })),
  createFromMedia: async (...a: unknown[]) => void fake.from.push(a),
}));
vi.mock("@/lib/video/publishApi", async (original) => ({
  ...(await original<object>()),
  listPackages: async () => fake.packages,
  listExports: async () => fake.exports,
  videoFrame: async () => "frame.jpg",
  deletePackage: async (_w: string, id: string) => void (fake.packages = fake.packages.filter((p) => (p as { id: string }).id !== id)),
}));
vi.mock("@/lib/video/youtubeAuth", async (original) => ({
  ...(await original<object>()),
  isYouTubeConnected: async () => fake.connected,
  youtubeChannel: async () => ({ id: "UC1", title: "Mi canal", thumbnail: null }),
}));
vi.mock("@/lib/video/channelMemory", async (original) => {
  const real = await original<typeof import("@/lib/video/channelMemory")>();
  return { ...real, loadMemory: async () => ({ ...real.emptyMemory(), videos: [{ ...real.newCard(), id: "card", packageId: "up", videoId: "yt1" }], ideas: [{ id: "i", title: "The crop circles", subject: "", pitch: "Two men and a plank", state: "chosen", why: "", explore: false, at: 1 }] }) };
});
vi.mock("@/lib/video/channelYouTube", async (original) => ({
  ...(await original<object>()),
  youtubeNow: async () => ({ data: { channelId: "UC1", channelTitle: "Mi canal", readAt: Date.now(), videos: [{ card: "card", publishedAt: "", privacy: "public", now: { views: 1234, likes: 56, comments: 7 }, windows: {}, curve: [] }] }, problem: null }),
}));
vi.mock("@/lib/video/assetLibraryTool", async (original) => ({
  ...(await original<object>()),
  assetLibrary: async () => ({ assets: [{ id: "polyhaven.bananas", kind: "model", name: "Bananas", tags: ["fruit"], status: "ready", license: "CC0-1.0", credit: null, use: "" }] }),
}));
vi.mock("@/components/video/library/soundActions", async (original) => ({
  ...(await original<object>()),
  loadLibrary: async () => ({ first: new Map([["hit", { id: "h", kind: "hit", secs: 0.4, url: "hit.mp3" }]]), missing: new Set(["thud"]) }),
  playPreview: (id: string) => void fake.previews.push(id),
}));

import { getTranslations, setLanguage } from "@/lib/i18n";
import { currentReview, closePublishReview } from "@/lib/video/publishReview";
import { emptyPackage } from "@/lib/video/publishApi";
import type { NewProject, PageHost } from "../../pageHost";
import { ChannelPage } from "../ChannelPage";
import { LibraryPage } from "../LibraryPage";
import { LibraryPreview } from "../LibraryPreview";
import { TemplatesPage } from "../TemplatesPage";
import { TemplatesPreview } from "../TemplatesPreview";

const all = getTranslations("en-US");
const { videoApp: t, videoLibrary: tl, videoPanel: tp, videoPublish: tpub } = all;
const project = (slug: string) => ({ slug, name: `Video ${slug}`, path: `/w/videos/${slug}`, kind: "nyxs", compositions: [], updatedAt: 1, installed: true, thumbnail: null }) as unknown as NonNullable<PageHost["projects"]>[number];
const makeHost = () => ({
  workspace: "/w",
  projects: [project("one"), project("two")],
  thumbs: {},
  openProject: vi.fn<PageHost["openProject"]>(),
  newProject: vi.fn<(o?: NewProject) => void>(),
  startIdea: vi.fn<PageHost["startIdea"]>(),
  goTo: vi.fn<PageHost["goTo"]>(),
});
const show = (ui: React.ReactElement) => act(async () => void render(ui));
const click = (el: HTMLElement) => act(async () => void fireEvent.click(el, { detail: 1 }));
const card = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const item = (name: string) => screen.getByRole("menuitem", { name });

beforeEach(async () => {
  await setLanguage("en-US");
  Object.assign(fake, { templates: [], packages: [], exports: [], connected: false, picked: null, from: [], previews: [] });
});
afterEach(() => {
  cleanup();
  closePublishReview();
});

describe("Library", () => {
  it("shows each section and finds by name, group and tags", async () => {
    await show(<LibraryPage host={makeHost()} />);
    for (const name of [tl.music, tl.effects, tl.transitions, t.libModels]) expect(screen.getByRole("heading", { name })).toBeTruthy();
    const search = screen.getByRole("textbox", { name: t.libSearch });
    fireEvent.change(search, { target: { value: "fruit" } });
    expect(card("Bananas")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText(t.libNone.replace("{query}", "zzz"))).toBeTruthy();
  });

  it("has the clips' and the texts' animations, with the editor's names", async () => {
    await show(<LibraryPage host={makeHost()} />);
    await click(screen.getByRole("button", { name: tl.viewMoves }));
    expect(screen.getAllByRole("listitem")).toHaveLength(27);
    expect(screen.getAllByRole("button", { name: new RegExp(`^${tl.moveSlide}`) })).toHaveLength(2);
    await click(screen.getByRole("button", { name: tl.textMotionsName }));
    expect(card(tl.textMotions.ripple)).toBeTruthy();
    expect(card(tp.animations.typewriter)).toBeTruthy();
  });

  it("opens a recent project with the card, or a new one asking for its footage", async () => {
    const host = makeHost();
    await show(<LibraryPreview host={host} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(10);
    await click(card(tl.transitionCards.cube));
    await click(item("Video two"));
    expect(host.openProject).toHaveBeenCalledWith("two", expect.any(Function));
    // A song needs no footage.
    await click(card(tl.moods.calm));
    await click(item(tp.newVideo));
    expect(host.newProject).toHaveBeenLastCalledWith({ opening: expect.any(Function) });
    // A color look goes on a clip: without files, nothing is made.
    await click(card(tl.colorStyles.cinematic));
    await click(item(tp.newVideo));
    expect(host.newProject).toHaveBeenCalledTimes(1);
    fake.picked = ["C:\\clips\\beach.mp4"];
    await click(card(tl.colorStyles.cinematic));
    await click(item(tp.newVideo));
    const made = host.newProject.mock.lastCall![0]!;
    expect(made.name).toBe("beach");
    await made.make!("/w");
    expect(fake.from).toEqual([["/w", ["C:\\clips\\beach.mp4"]]]);
  });

  it("plays a sound only with its button, and offers to record one that isn't there", async () => {
    await show(<LibraryPage host={makeHost()} />);
    await click(screen.getByRole("button", { name: tl.effects }));
    await act(async () => void fireEvent.mouseEnter(card(tl.kinds.hit)));
    expect(fake.previews).toEqual([]);
    await click(screen.getByRole("button", { name: t.libListen.replace("{name}", tl.kinds.hit) }));
    expect(fake.previews).toEqual(["sfx:hit"]);
    expect((card(tl.kinds.thud) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: tl.record })).toBeTruthy();
  });
});

describe("Templates", () => {
  const template = { id: "t1", name: "Lyrics", createdAt: 1, slots: [], texts: [{ key: "a", text: "Title" }], fixed: [], missing: [], bytes: 2_000_000, cover: null, examples: {}, width: 1080, height: 1920, seconds: 12, broken: false };
  it("starts an idea, and makes a video from a template once it's filled", async () => {
    fake.templates = [template];
    const host = makeHost();
    await show(<TemplatesPage host={host} />);
    await click(card(t.ideaTutorial));
    expect(host.startIdea).toHaveBeenCalledWith("tutorial");
    await click(card("Lyrics"));
    await click(within(screen.getByRole("dialog")).getByRole("button", { name: tp.tplCreate }));
    expect(host.newProject).toHaveBeenCalledWith({ name: "Lyrics", make: expect.any(Function) });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("filters, and its menu deletes only after asking", async () => {
    fake.templates = [template];
    await show(<TemplatesPreview host={makeHost()} />);
    await click(screen.getByRole("button", { name: t.tplYours }));
    expect(screen.queryByText(t.ideaTutorial)).toBeNull();
    await click(screen.getByRole("button", { name: tp.tplOptions.replace("{name}", "Lyrics") }));
    await click(item(tp.deleteProject));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });
});

describe("Channel", () => {
  it("offers to connect, and still shows what is prepared and remembered", async () => {
    fake.packages = [{ ...emptyPackage(), id: "d", title: "Draft one", videoPath: "a.mp4" }];
    await show(<ChannelPage host={makeHost()} />);
    expect(screen.getByRole("button", { name: tpub.connect })).toBeTruthy();
    expect(screen.getByText("The crop circles")).toBeTruthy();
    await click(screen.getByRole("button", { name: t.chReview }));
    expect(currentReview()).toEqual({ workspace: "/w", id: "d" });
  });

  it("shows YouTube's numbers of what is there, and removes from the list after asking", async () => {
    fake.connected = true;
    fake.packages = [{ ...emptyPackage(), id: "up", title: "Uploaded one", videoPath: "b.mp4", status: "uploaded", visibility: "public", videoId: "yt1", uploadedAt: 1_760_000_000_000 }];
    await show(<ChannelPage host={makeHost()} />);
    expect(screen.getByText("Mi canal")).toBeTruthy();
    expect(screen.getByText("1,234 views · 56 likes · 7 comments")).toBeTruthy();
    await click(screen.getByRole("button", { name: t.chOptions.replace("{title}", "Uploaded one") }));
    await click(item(t.chRemove));
    await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: tp.removeConfirm }));
    expect(screen.queryByText("Uploaded one")).toBeNull();
  });

  it("publishes a project's newest export, and says when there is none", async () => {
    await show(<ChannelPage host={makeHost()} />);
    await click(screen.getByRole("button", { name: t.chPublish }));
    await click(item("Video one"));
    expect(screen.getByText(new RegExp(`Video one: ${tpub.exportFirst}`))).toBeTruthy();
    fake.exports = [{ path: "/w/videos/one/out/a.mp4", name: "a.mp4", modifiedAt: 2 }];
    await click(screen.getByRole("button", { name: t.chPublish }));
    await click(item("Video one"));
    expect(currentReview()).toEqual({ workspace: "/w", videoPath: "/w/videos/one/out/a.mp4", project: "one", projectName: "Video one" });
  });
});
