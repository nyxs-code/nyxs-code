// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
let failInstall = false;
let offline = false;
const card = (id: string, name: string, durationMs = 1000) => ({ id, name, durationMs, pack: `packs/${id}-1.zip`, sha256: "a".repeat(64), bytes: 10, thumb: `thumbs/${id}.jpg`, preview: `previews/${id}.webp` });
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => p,
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    if (offline && cmd.startsWith("video_transition_")) throw new Error("offline");
    if (cmd === "video_transition_categories") return { categories: [{ id: "trending", name: "Tendencias", count: 2 }, { id: "blur", name: "Desenfoque", count: 1 }], total: 3 };
    if (cmd === "video_transition_page") {
      if (args.q) return { items: [card("heart", "Corazón")], total: 1, nextOffset: null };
      return args.category === "trending" ? { items: [card("swirl", "Remolino", 2000), card("heart", "Corazón")], total: 2, nextOffset: null } : { items: [card("haze", "Niebla")], total: 1, nextOffset: null };
    }
    if (cmd === "video_transitions_installed") return [];
    if (cmd === "video_transition_install") {
      if (failInstall) throw new Error("offline");
      return null;
    }
    return null;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));

import { TransitionsPanel } from "../library/TransitionsPanel";
import { applyLibraryTransition, useTransitionNotice } from "../library/transitionActions";
import { setLanguage } from "@/lib/i18n";
import { setTransition } from "@/lib/video/agentEdits";
import { catalogCard, catalogPage, resetCatalogForTests } from "@/lib/video/transitionCatalog";
import { emptyTimeline, type Timeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";

function doc(): Timeline {
  const tl: Timeline = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 900 });
  tl.assets = [{ id: "p", kind: "image", src: "media/p.jpg", name: "p" }];
  tl.compositions[0].tracks = [
    { id: "1", name: "1", kind: "video", clips: [{ id: "a", type: "image", assetId: "p", from: 0, durationInFrames: 90 }, { id: "b", type: "image", assetId: "p", from: 90, durationInFrames: 90 }] },
  ] as Timeline["compositions"][0]["tracks"];
  return tl;
}

async function open(): Promise<void> {
  let json = JSON.stringify(doc());
  setTimelineIo({ read: async () => json, write: async (_w, _s, next) => void (json = next), watch: () => () => undefined });
  await openTimeline("/w", "p");
}

const into = (id: string) => getTimelineState().timeline!.compositions[0].tracks[0].clips.find((c) => c.id === id)!.transitionIn;

beforeEach(async () => {
  calls.length = 0;
  failInstall = false;
  offline = false;
  resetCatalogForTests();
  await setLanguage("es-ES");
});
afterEach(() => {
  cleanup();
  resetTimelineStoreForTests();
  setTimelineIo();
});

it("remembers every card it pages through, to install one that is dropped later", async () => {
  await catalogPage({ category: "trending", offset: 0, lang: "es-ES" });
  expect(catalogCard("swirl")?.name).toBe("Remolino");
  expect(calls.at(-1)).toMatchObject({ cmd: "video_transition_page", args: { category: "trending", offset: 0, limit: 30, q: null, lang: "es-ES" } });
});

it("installs a library transition into the project and sets it, at its own length, in one undo step", async () => {
  await open();
  await catalogPage({ category: "trending", offset: 0, lang: "es-ES" });
  expect(await applyLibraryTransition("swirl", ["b"])).toBe(true);
  expect(calls.find((c) => c.cmd === "video_transition_install")?.args).toMatchObject({ workspace: "/w", slug: "p", id: "swirl", pack: "packs/swirl-1.zip" });
  expect(into("b")).toEqual({ kind: "shader", program: "swirl", durationInFrames: 60 });
  timelineActions.undo();
  expect(into("b")).toBeUndefined();
});

it("says why when it can't be downloaded, and leaves the clip as it was", async () => {
  await open();
  await catalogPage({ category: "trending", offset: 0, lang: "es-ES" });
  failInstall = true;
  expect(await applyLibraryTransition("swirl", ["b"])).toBe(false);
  expect(into("b")).toBeUndefined();
});

it("lets the agent set a library transition only by a program's id", () => {
  const tl = doc();
  expect(() => setTransition(tl, "Main", { clip_id: "b", kind: "shader" })).toThrow(/program/);
  expect(() => setTransition(tl, "Main", { clip_id: "b", kind: "shader", program: "../x" })).toThrow(/program/);
  const r = setTransition(tl, "Main", { clip_id: "b", kind: "shader", program: "swirl", durationInFrames: 20 });
  expect(r.timeline.compositions[0].tracks[0].clips[1].transitionIn).toEqual({ kind: "shader", program: "swirl", durationInFrames: 20 });
});

it("shows the library by category, finds by name, and a double click installs and sets one", async () => {
  await open();
  render(<TransitionsPanel />);
  expect(await screen.findByText("Remolino")).toBeTruthy();
  // The categories are chips and section titles; their cards wait until they're scrolled to.
  expect(screen.getAllByText("Tendencias").length).toBe(2);
  timelineActions.select(["b"]);
  await act(async () => void fireEvent.doubleClick(screen.getByText("Corazón")));
  await vi.waitFor(() => expect(into("b")).toEqual({ kind: "shader", program: "heart", durationInFrames: 30 }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "cora" } });
  await vi.waitFor(() => expect(screen.queryByText("Remolino")).toBeNull());
  expect(await screen.findByText("Corazón")).toBeTruthy();
});

it("offers the transitions that come with the app when the library can't be reached", async () => {
  offline = true;
  await open();
  render(<TransitionsPanel />);
  expect(await screen.findByText("Incluidas")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reintentar" })).toBeTruthy();
});

// Keeps the notice hook imported for its store: a failure above must not leak into the next test.
void useTransitionNotice;
