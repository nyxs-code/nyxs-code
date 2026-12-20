// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations, setLanguage } from "@/lib/i18n";
import { templateContent } from "@/lib/video/templates";
import { validateTimeline, type Asset, type Timeline } from "@/lib/video/timelineSchema";
import type { ChosenFile, TemplateInfo, VideoProjectInfo } from "@/lib/video/videoApi";

const files = new Map<string, string>();
const importMedia = vi.fn<(ws: string, slug: string, paths: string[]) => Promise<Asset[]>>();
const saveTemplate = vi.fn();
const deleteTemplate = vi.fn(async () => {});
const look = vi.fn<(paths: string[]) => Promise<ChosenFile[]>>();
const picked = vi.fn<() => Promise<string[] | string | null>>();
let templates: TemplateInfo[] = [];
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: () => picked() }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<typeof import("@tauri-apps/api/core")>()), convertFileSrc: (p: string) => p }));
vi.mock("../../useAssetThumbnail", () => ({ useAssetThumbnail: () => null }));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  readTimeline: async (_ws: string, slug: string) => files.get(slug)!,
  writeTimeline: async (_ws: string, slug: string, json: string) => void files.set(slug, json),
  listTemplates: async () => templates,
  templateNeeds: async () => ({ sizes: { "media/song": 18_000_000, "media/lake": 900_000_000 }, sceneBytes: 0, sceneMedia: [] }),
  templateTimeline: async () => files.get("template")!,
  createFromTemplate: async (_ws: string, _id: string, name: string, timeline: Timeline) => {
    files.set("made", JSON.stringify(timeline));
    return { project: { ...project, slug: "made", name }, missing: templates[0].missing };
  },
  saveTemplate,
  deleteTemplate,
  importMedia,
  lookAtFiles: look,
}));
const { SaveTemplateDialog } = await import("../SaveTemplateDialog");
const { NewVideoDialog } = await import("../../NewVideoDialog");
const { MadeNotice } = await import("../MadeNotice");
const { tellMade } = await import("../madeStore");
const { makeFromTemplate } = await import("@/lib/video/templateCreate");
const t = getTranslations("en-US").videoPanel;

const project = { slug: "trip", kind: "nyxs", path: "ws/videos/trip", name: "Trip", compositions: [], updatedAt: 0, installed: true } as unknown as VideoProjectInfo;
const file = (id: string, kind: Asset["kind"], secs = 0): Asset => ({ id, kind, src: `media/${id}`, name: id, ...(secs ? { durationInFrames: secs * 30, fps: 30 } : {}) });
const doc: Timeline = {
  version: 1,
  assets: [file("lake", "video", 31), file("boat", "video", 22), file("song", "audio", 40)],
  compositions: [
    {
      id: "Main", name: "Trip", width: 1920, height: 1080, fps: 30, durationInFrames: 600, background: "#000", markers: [],
      tracks: [
        { id: "m", name: "Music", kind: "audio", clips: [{ id: "music-1", type: "audio", assetId: "song", from: 0, durationInFrames: 600, trimStart: 0 }] },
        { id: "v", name: "Video", kind: "video", clips: [{ id: "a", type: "video", assetId: "lake", from: 0, durationInFrames: 300, trimStart: 0 }, { id: "b", type: "video", assetId: "boat", from: 300, durationInFrames: 300, trimStart: 0 }] },
        { id: "x", name: "Text", kind: "text", clips: [{ id: "title", type: "text", from: 30, durationInFrames: 60, text: "Alps", style: { fontFamily: "Inter", fontSize: 80, fontWeight: 700, color: "#fff", align: "center" } }] },
      ],
    },
  ],
};
const content = templateContent(doc, ["lake", "boat"], ["title"]);
const template = (extra: Partial<TemplateInfo> = {}): TemplateInfo => ({
  id: "trip-t-1", name: "Trip", createdAt: 1, slots: content.slots, texts: content.texts, fixed: content.fixed, missing: [], bytes: 18_400_000, cover: null,
  examples: { lake: "C:/t/examples/lake.jpg", boat: "C:/t/examples/boat.jpg" }, width: 1920, height: 1080, seconds: 20, broken: false, ...extra,
});
const chosen = (path: string, kind: Asset["kind"], secs = 0): ChosenFile => ({ path, asset: { ...file(path, kind, secs), name: path.replace(/^.*\/|\..*$/g, "") }, error: null, picture: null });
const bad = (path: string): ChosenFile => ({ path, asset: null, error: "unreadable", picture: null });
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r))));
const made = () => {
  const r = validateTimeline(JSON.parse(files.get("made")!));
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.timeline.compositions[0].tracks.flatMap((x) => x.clips);
};

beforeEach(() => {
  setLanguage("en-US");
  files.clear();
  files.set("trip", JSON.stringify(doc));
  files.set("template", JSON.stringify(content.timeline));
  templates = [];
  importMedia.mockImplementation(async (_ws, _slug, [path]) => [{ ...file(`new-${path}`, path.endsWith(".jpg") ? "image" : "video", path.endsWith(".jpg") ? 0 : 30), src: `media/${path.replace(/^.*\//, "")}` }]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("saving a video as a template", () => {
  it("marks the footage and the texts, says what it takes, and saves what is marked", async () => {
    saveTemplate.mockResolvedValue(template());
    render(<SaveTemplateDialog workspace="ws" project={project} onClose={() => {}} />);
    await settle();
    const on = (name: string) => screen.getByRole("switch", { name }).getAttribute("aria-checked");
    expect([on("lake"), on("boat"), on("Alps"), on("song")]).toEqual(["true", "true", "true", "false"]);
    expect(document.body.textContent).toContain(t.tplTakesOne.replace("{size}", "18 MB").replace("{names}", "song"));
    fireEvent.click(screen.getByRole("switch", { name: "boat" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: t.tplSave })));
    const sent = saveTemplate.mock.calls[0][2];
    expect(sent).toMatchObject({ name: "Trip", replaces: null, texts: [{ key: "title" }] });
    expect(sent.slots.map((s: { id: string }) => s.id)).toEqual(["lake"]);
    expect(sent.fixed.map((f: { src: string }) => f.src)).toEqual(["media/boat", "media/song"]);
    expect(screen.getByRole("status").textContent).toContain("Trip");
  });

  it("says it takes the place of the one with that name", async () => {
    templates = [template({ name: "trip" })];
    saveTemplate.mockResolvedValue(template());
    render(<SaveTemplateDialog workspace="ws" project={project} onClose={() => {}} />);
    await settle();
    expect(document.body.textContent).toContain(t.tplReplaces);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: t.tplReplace })));
    expect(saveTemplate.mock.calls[0][2]).toMatchObject({ replaces: "trip-t-1" });
  });

  it("keeps the dialog and says why when it couldn't be saved", async () => {
    saveTemplate.mockRejectedValue(new Error("disk full"));
    render(<SaveTemplateDialog workspace="ws" project={project} onClose={() => {}} />);
    await settle();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: t.tplSave })));
    expect(screen.getByRole("alert").textContent).toContain("disk full");
  });
});

describe("a new video from a template", () => {
  const onCreate = vi.fn();
  async function open() {
    render(<NewVideoDialog open workspace="ws" onClose={() => {}} onCreate={() => {}} onCreateFromTemplate={onCreate} />);
    await settle();
    fireEvent.click(screen.getByRole("radio", { name: t.tplFrom }));
  }
  async function fillStep() {
    templates = [template()];
    await open();
    fireEvent.click(screen.getByRole("button", { name: t.tplNext }));
    await settle();
  }
  const choose = async (button: string | RegExp, paths: string[], found: ChosenFile[]) => {
    picked.mockResolvedValue(paths);
    look.mockResolvedValue(found);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: button })));
    await settle();
  };
  const submit = () => act(async () => fireEvent.click(screen.getByRole("button", { name: t.tplCreate })));

  it("says how to make the first one when there are none", async () => {
    await open();
    expect(document.body.textContent).toContain(t.tplNoneHint);
    expect((screen.getByRole("button", { name: t.tplNext }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows what one weighs and deletes it after asking", async () => {
    templates = [template(), template({ id: "x", name: "x", broken: true })];
    await open();
    fireEvent.click(screen.getByRole("button", { name: t.tplOptions.replace("{name}", "Trip") }));
    expect(screen.getByRole("menuitem", { name: t.tplWeighs.replace("{size}", "18 MB") })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: t.deleteProject }));
    expect(deleteTemplate).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: t.deleteProject })));
    expect(deleteTemplate).toHaveBeenCalledWith("trip-t-1");
    // One that can't be read can still be deleted, and never chosen.
    expect((screen.getByRole("radio", { name: "x" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("fills the places in order, tells a short file and marks only the damaged one", async () => {
    await fillStep();
    await choose(t.tplPickMany, ["C:/one.mp4", "C:/broken.mp4", "C:/three.mp4"], [chosen("C:/one.mp4", "video", 7), bad("C:/broken.mp4"), chosen("C:/three.mp4", "video", 30)]);
    expect(document.body.textContent).toContain(t.tplWillSlow.replace("{secs}", "7 s"));
    expect(document.body.textContent).toContain(t.tplUnreadable);
    expect(document.body.textContent).toContain(t.tplExtraOne);
    expect(document.body.textContent).toContain(t.tplLeftOne);
    fireEvent.change(screen.getByLabelText("Alps"), { target: { value: "Asturias" } });
    fireEvent.change(screen.getByPlaceholderText("Trip"), { target: { value: "North" } });
    await submit();
    expect(onCreate.mock.calls[0][1]).toEqual({ name: "North", files: { lake: "C:/one.mp4" }, texts: { title: "Asturias" } });
  });

  it("changes one place's file, says when it isn't for it, and swaps two by dragging", async () => {
    await fillStep();
    await choose(t.tplPickMany, ["C:/one.mp4", "C:/two.mp4"], [chosen("C:/one.mp4", "video", 30), chosen("C:/two.mp4", "video", 30)]);
    const slot = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name},`) });
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => void data.set(k, v), getData: (k: string) => data.get(k) ?? "", types: [], files: [], effectAllowed: "" };
    for (const [type, name] of [["dragStart", "lake"], ["drop", "boat"]] as const) {
      const e = createEvent[type](slot(name));
      Object.defineProperty(e, "dataTransfer", { value: dataTransfer });
      fireEvent(slot(name), e);
    }
    await submit();
    expect(onCreate.mock.calls[0][1].files).toEqual({ lake: "C:/two.mp4", boat: "C:/one.mp4" });
    await choose(/^lake,/, ["C:/song.mp3"], [chosen("C:/song.mp3", "audio", 30)]);
    expect(document.body.textContent).toContain(t.tplWrongPicture);
  });
});

describe("making the video", () => {
  it("puts the files and the words in, with the example where there is no file", async () => {
    templates = [template()];
    const steps: number[] = [];
    const r = await makeFromTemplate("ws", templates[0], { name: "North", files: { lake: "C:/one.mp4" }, texts: { title: "Asturias" } }, (done) => steps.push(done));
    expect(r).toMatchObject({ project: { slug: "made" }, unfilled: ["boat"], failed: [], missing: [] });
    expect(steps).toEqual([1, 2]);
    const clips = made();
    expect(clips.find((c) => c.id === "a")).toMatchObject({ type: "video", assetId: "new-C:/one.mp4" });
    expect(clips.find((c) => c.id === "b")).toMatchObject({ type: "image", assetId: "new-C:/t/examples/boat.jpg", from: 300, durationInFrames: 300 });
    expect(clips.find((c) => c.id === "title")).toMatchObject({ text: "Asturias" });
  });

  it("goes on without a file that fails or one the template lost, and tells both", async () => {
    templates = [template({ missing: [{ src: "media/song", name: "song" }] })];
    const usual = importMedia.getMockImplementation()!;
    importMedia.mockImplementation(async (ws, slug, paths) => {
      if (paths[0] === "C:/bad.mp4") throw new Error("damaged");
      return usual(ws, slug, paths);
    });
    const r = await makeFromTemplate("ws", templates[0], { name: "North", files: { lake: "C:/bad.mp4", boat: "C:/two.mp4" } });
    expect(r.failed).toEqual([{ slot: "lake", path: "C:/bad.mp4", error: "damaged" }]);
    expect(r.missing).toEqual(["song"]);
    const clips = made();
    expect(clips.some((c) => c.id === "music-1")).toBe(false);
    expect(clips.find((c) => c.id === "a")).toMatchObject({ type: "image" });
    expect(clips.find((c) => c.id === "b")).toMatchObject({ assetId: "new-C:/two.mp4" });
    act(() => tellMade("ws", r));
    render(<MadeNotice workspace="ws" slug="made" />);
    expect(screen.getByRole("status").textContent).toContain("song");
    expect(screen.getByRole("status").textContent).toContain("bad.mp4");
  });
});
