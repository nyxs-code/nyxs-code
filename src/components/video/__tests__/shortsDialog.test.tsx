// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";
import type { WordTiming } from "@/lib/video/captions";

const fake = vi.hoisted(() => ({
  notes: {} as Record<string, string | null>,
  problem: null as Error | null,
  prompts: [] as string[],
  answers: [] as string[],
  release: null as (() => void) | null,
  hold: false,
}));
vi.mock("@/lib/ai", () => ({
  askModelOnce: async (_id: string, _s: unknown, prompt: string) => {
    fake.prompts.push(prompt);
    return fake.answers.shift() ?? "none";
  },
}));
vi.mock("@/lib/models", async (original) => ({ ...(await original<object>()), getModel: (id: string) => (id === "m" ? { id, name: "Modelo 5" } : undefined) }));
vi.mock("@/lib/video/reframeApi", () => ({ lookForFaces: async () => { throw new Error("no detector here"); }, cancelReframe: async () => undefined }));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  readTranscriptNote: async (_w: string, _s: string, _a: string, kind: string) => fake.notes[kind] ?? null,
  writeTranscriptNote: async (_w: string, _s: string, _a: string, kind: string, json: string) => void (fake.notes[kind] = json),
}));
vi.mock("@/lib/video/assetTranscript", async (original) => {
  const real = await original<typeof import("@/lib/video/assetTranscript")>();
  return {
    ...real,
    transcriptProblem: async () => fake.problem,
    transcribeAsset: async ({ signal }: { signal?: AbortSignal }) => {
      if (fake.hold) await new Promise<void>((resolve, reject) => {
        fake.release = resolve;
        signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")));
      });
      return { words: spoken, durationMs: 600_000, doneMs: 600_000 };
    },
  };
});
vi.mock("../shorts/ShortPreview", () => ({ ShortPreview: () => <div data-testid="preview" /> }));

import { CompositionMenu } from "../CompositionMenu";
import { openShorts, resetShortsForTests } from "../shorts/shortsActions";
import { ShortsHost } from "../shorts/ShortsHost";
import { readClock } from "../shorts/clock";
import { TranscriptError } from "@/lib/video/assetTranscript";
import { emptyTimeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions, useTimelineStore } from "@/lib/video/timelineStore";
import { setVideoModelSource } from "@/lib/video/videoChats";

const t = getTranslations("en-US").videoPanel;
/** Twelve sentences of 8 s, with a second between them. */
const spoken: WordTiming[] = Array.from({ length: 12 }, (_, s) => ["This", "is", `number${s + 1}`, "here."].map((text, w) => ({ text, startMs: s * 9000 + w * 2000, endMs: s * 9000 + w * 2000 + 1900 }))).flat();
const comps = () => getTimelineState().timeline!.compositions;

function Header() {
  const timeline = useTimelineStore((s) => s.timeline);
  const comp = useTimelineStore((s) => s.timeline?.compositions.find((c) => c.id === s.compositionId));
  return timeline && comp ? <CompositionMenu timeline={timeline} comp={comp} compact={false} /> : null;
}

beforeEach(async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 1000 });
  Object.assign(fake, { notes: {}, problem: null, hold: false, release: null });
  fake.prompts.length = fake.answers.length = 0;
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  tl.compositions[0].name = "The talk";
  tl.assets = [{ id: "a", kind: "video", src: "media/a.mp4", name: "talk.mp4", durationInFrames: 18_000, fps: 30, width: 1920, height: 1080 }];
  let json = JSON.stringify(tl);
  resetShortsForTests();
  resetTimelineStoreForTests();
  setTimelineIo({ read: async () => json, write: async (_w, _s, next) => void (json = next), watch: () => () => undefined });
  await openTimeline("/w", "p");
  setVideoModelSource(() => ({ modelId: "m", settings: {} as never }));
  render(<><Header /><ShortsHost workspace="/w" slug="p" visible /></>);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

const find = async (...answers: string[]) => {
  fake.answers.push(...answers);
  await act(async () => void (await openShorts("a")));
  await act(async () => void fireEvent.click(screen.getByText(t.shortsSearch)));
};
const TWO = "1-4 | 9 | The first mistake | Opens with a question.\n6-9 | 8 | The second one | Ends well.";

describe("making shorts", () => {
  it("says what it will use before starting, and that the known part is free", async () => {
    await act(async () => void (await openShorts("a")));
    expect(screen.getByText(t.shortsListenFirst.replace("{n}", "1").replace("{model}", "Modelo 5"))).toBeTruthy();
    expect(fake.prompts).toHaveLength(0);
  });

  it("proposes, lets choose and makes each one a composition, in one undo step", async () => {
    await find(TWO);
    await waitFor(() => expect(screen.getByText("The second one")).toBeTruthy());
    expect(screen.getByText(t.shortsCreate.replace("{n}", "2"))).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "The first mistake" }));
    await act(async () => void fireEvent.click(screen.getByText(t.shortsCreateOne)));
    await waitFor(() => expect(comps()).toHaveLength(2));
    expect(comps()[1]).toMatchObject({ name: "The second one", width: 1080, height: 1920 });
    // It stays where the user was, and offers to go.
    expect(getTimelineState().compositionId).toBe("Main");
    expect(screen.getByRole("status").textContent).toContain(t.shortsMadeOne);
    await act(async () => void fireEvent.click(screen.getByText(t.shortsOpenIt)));
    expect(getTimelineState().compositionId).toBe(comps()[1].id);
    act(() => timelineActions.undo());
    expect(comps()).toHaveLength(1);
  });

  it("moves an end from sentence to sentence, with the keyboard or typing the time", async () => {
    await find(TWO);
    await waitFor(() => expect(screen.getAllByRole("slider")).toHaveLength(2));
    const [start, end] = screen.getAllByRole("slider");
    expect(end.getAttribute("aria-valuenow")).toBe("4");
    fireEvent.keyDown(end, { key: "ArrowRight" });
    expect(screen.getAllByRole("slider")[1].getAttribute("aria-valuenow")).toBe("5");
    fireEvent.keyDown(start, { key: "ArrowRight" });
    fireEvent.keyDown(screen.getAllByRole("slider")[0], { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getAllByRole("slider")[0], { key: "ArrowLeft" });
    expect(screen.getAllByRole("slider")[0].getAttribute("aria-valuenow")).toBe("1");
    const field = screen.getByLabelText(t.shortsEnd, { selector: "input" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "0:40" } });
    fireEvent.blur(field);
    expect((screen.getByLabelText(t.shortsEnd, { selector: "input" }) as HTMLInputElement).value).toBe("0:40.0");
  });

  it("brings others without repeating, and says when there are no more", async () => {
    await find(TWO, "1-4 | 9 | Again the same | x\n10-12 | 7 | A third one | y", "none");
    await waitFor(() => expect(screen.getByText("The second one")).toBeTruthy());
    expect(screen.getByText(t.shortsMoreHint.replace("{model}", "Modelo 5"))).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByText(t.shortsMore)));
    await waitFor(() => expect(screen.getByText("A third one")).toBeTruthy());
    expect(fake.prompts[1]).toContain("The first mistake");
    expect(screen.queryByText("Again the same")).toBeNull();
    await act(async () => void fireEvent.click(screen.getByText(t.shortsMore)));
    await waitFor(() => expect(screen.getByText(t.shortsNoMore)).toBeTruthy());
    expect(screen.getByText("The first mistake")).toBeTruthy();
  });

  it("remembers the proposals without asking the model again", async () => {
    await find(TWO);
    await waitFor(() => expect(fake.notes.moments).toBeTruthy());
    fake.notes.words = JSON.stringify({ version: 1, durationMs: 600_000, doneMs: 600_000, words: [] });
    resetShortsForTests();
    await act(async () => void (await openShorts("a")));
    expect(screen.getByText("The first mistake")).toBeTruthy();
    expect(fake.prompts).toHaveLength(1);
  });

  it.each([
    ["too-long", t.shortsTooLong],
    ["not-signed-in", t.shortsNotSignedIn],
    ["no-audio", t.shortsNoVoice],
    ["unavailable", t.shortsServiceDown],
  ] as const)("says why it can't before using the model (%s)", async (reason, text) => {
    fake.problem = new TranscriptError(reason, "x");
    await find();
    expect(screen.getByRole("alert").textContent).toBe(text);
    expect(fake.prompts).toHaveLength(0);
  });

  it("says there is no model before transcribing", async () => {
    setVideoModelSource(() => null);
    await act(async () => void (await openShorts("a")));
    expect(screen.getByRole("alert").textContent).toContain("Settings › Providers");
    expect((screen.getByText(t.shortsSearch) as HTMLButtonElement).disabled).toBe(true);
  });

  it("goes on with the dialog closed and tells when it's done; stopping leaves it at the start", async () => {
    fake.hold = true;
    await find(TWO);
    await waitFor(() => expect(screen.getByText(t.shortsListening)).toBeTruthy());
    fireEvent.click(screen.getByText(t.shortsKeep));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => fake.release!());
    await waitFor(() => expect(screen.getByText(t.shortsFound.replace("{n}", "2"))).toBeTruthy());
    fireEvent.click(screen.getByText(t.shortsSee));
    expect(screen.getByText("The first mistake")).toBeTruthy();

    act(() => resetShortsForTests());
    fake.notes = {};
    await find();
    await act(async () => void fireEvent.click(screen.getByText(t.shortsStop)));
    await waitFor(() => expect(screen.getByText(t.shortsSearch)).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the compositions menu", () => {
  const make = async () => {
    await find(TWO);
    await waitFor(() => expect(screen.getByText("The second one")).toBeTruthy());
    await act(async () => void fireEvent.click(screen.getByText(t.shortsCreate.replace("{n}", "2"))));
    await waitFor(() => expect(comps()).toHaveLength(3));
  };
  const open = () => fireEvent.click(screen.getByLabelText(t.composition));

  it("shows with more than one, and goes to a short and back", async () => {
    expect(screen.queryByLabelText(t.composition)).toBeNull();
    await make();
    open();
    expect(screen.getAllByRole("menuitemradio").map((e) => e.textContent)).toEqual(["The talk0:10", "The first mistake0:35", "The second one0:35"]);
    await act(async () => void fireEvent.click(screen.getByText("The first mistake")));
    expect(getTimelineState().compositionId).toBe(comps()[1].id);
    open();
    await act(async () => void fireEvent.click(screen.getByText("The talk")));
    expect(getTimelineState().compositionId).toBe("Main");
  });

  it("deletes the short on screen, shows the original, and undoing brings it back on screen", async () => {
    await make();
    const id = comps()[1].id;
    act(() => timelineActions.setComposition(id));
    open();
    await act(async () => void fireEvent.click(screen.getByText(t.compositionDeleteShort)));
    await waitFor(() => expect(comps()).toHaveLength(2));
    expect(getTimelineState().compositionId).toBe("Main");
    act(() => timelineActions.undo());
    expect(comps()).toHaveLength(3);
    expect(getTimelineState().compositionId).toBe(id);
  });

  it("says which one goes when it isn't a short, and renames", async () => {
    await make();
    open();
    expect(screen.getByText(t.compositionDelete.replace("{name}", "The talk"))).toBeTruthy();
    fireEvent.click(screen.getByText(t.compositionRename));
    const field = screen.getByLabelText(t.compositionRename);
    fireEvent.change(field, { target: { value: "Whole talk" } });
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    await waitFor(() => expect(comps()[0].name).toBe("Whole talk"));
  });
});

it("reads a time as people write it", () => {
  expect(["14:08,4", "1:02:03", "848.5", " 7 "].map(readClock)).toEqual([848_400, 3_723_000, 848_500, 7000]);
  expect(["", "a", "1:2:3:4"].map(readClock)).toEqual([null, null, null]);
});
