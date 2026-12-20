// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";
import type { CaptionsClip, Timeline } from "@/lib/video/timelineSchema";

const fake = vi.hoisted(() => ({ prompts: [] as string[], answer: null as ((text: string) => void) | null, saved: [] as [string, string][], savePath: null as string | null }));
vi.mock("@/lib/ai", () => ({
  askModelOnce: (_id: string, _s: unknown, prompt: string, { signal }: { signal?: AbortSignal }) =>
    new Promise<string>((resolve, reject) => {
      fake.prompts.push(prompt);
      fake.answer = resolve;
      signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")));
    }),
}));
vi.mock("@/lib/models", async (original) => ({ ...(await original<object>()), getModel: (id: string) => (id === "m" ? { id, name: "Modelo 5" } : undefined) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => fake.savePath }));
vi.mock("@/lib/video/captionAudio", () => ({ compositionPauses: async () => [] }));
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  writeSubtitleFile: async (path: string, content: string) => void fake.saved.push([path, content]),
}));

import { CaptionsPanel } from "../library/CaptionsPanel";
import { cancelImport, clearCaptionNote } from "../library/captionLanguageActions";
import { emptyTimeline } from "@/lib/video/timelineSchema";
import { getTimelineState, openTimeline, resetTimelineStoreForTests, setTimelineIo, timelineActions } from "@/lib/video/timelineStore";
import { setVideoModelSource } from "@/lib/video/videoChats";

const t = getTranslations("en-US").videoLibrary;
const SRT = "1\n00:00:01,000 --> 00:00:03,000\nHola a todos los que estáis aquí\n\n2\n00:00:04,000 --> 00:00:06,000\n¿Vamos a la montaña?\n";
const bytesOf = (text: string) => new TextEncoder().encode(text);
const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
/** A file of the user's; jsdom's has no arrayBuffer in every version. */
const file = (name: string, bytes: Uint8Array) => Object.assign(new File([], name), { arrayBuffer: async () => bytes.slice().buffer });
const captions = () => getTimelineState().timeline!.compositions[0].tracks.flatMap((x) => x.clips).filter((c): c is CaptionsClip => c.type === "captions");
const pick = async (f: File) => {
  await act(async () => void fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [f] } }));
};

beforeEach(async () => {
  let json = JSON.stringify(emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 }) satisfies Timeline);
  resetTimelineStoreForTests();
  setTimelineIo({ read: async () => json, write: async (_w, _s, next) => void (json = next), watch: () => () => undefined });
  await openTimeline("/w", "trip");
  fake.prompts.length = fake.saved.length = 0;
  setVideoModelSource(() => ({ modelId: "m", settings: {} as never }));
  localStorage.clear();
  render(<CaptionsPanel workspace="/w" slug="trip" />);
});
afterEach(() => {
  act(() => {
    cancelImport();
    clearCaptionNote();
  });
  cleanup();
});

describe("the Subtitles tab", () => {
  it("puts a file in at once when there is nothing to ask", async () => {
    await pick(file("charla.srt", bytesOf(SRT)));
    await waitFor(() => expect(captions()).toHaveLength(1));
    expect(captions()[0].name).toBe("charla");
    expect(screen.getByText("Spanish")).toBeTruthy();
    expect(screen.getByText("2 phrases")).toBeTruthy();
    act(() => timelineActions.undo());
    expect(captions()).toHaveLength(0);
  });

  it("shows the letters of an old file before it goes in, and reads it in another language's", async () => {
    await pick(file("viejo.srt", latin(SRT)));
    expect(screen.getByText(t.subsLooksWrong)).toBeTruthy();
    expect(screen.getByText("¿Vamos a la montaña?")).toBeTruthy();
    expect(captions()).toHaveLength(0);
    fireEvent.click(screen.getByLabelText(t.subsLooksWrong));
    fireEvent.click(screen.getByText("Русский, Українська…"));
    expect(screen.queryByText("¿Vamos a la montaña?")).toBeNull();
    fireEvent.click(screen.getByText(t.subsCancel));
    expect(screen.queryByText(t.subsLooksWrong)).toBeNull();
    expect(captions()).toHaveLength(0);
  });

  it("offers a second file as the second language", async () => {
    await pick(file("es.srt", bytesOf(SRT)));
    await waitFor(() => expect(captions()).toHaveLength(1));
    await pick(file("en.srt", bytesOf(SRT.replace("Hola a todos los que estáis aquí", "Hello to all of you who are here").replace("¿Vamos a la montaña?", "Are we going to the mountain?"))));
    fireEvent.click(screen.getByText(t.subsAdd));
    await waitFor(() => expect(captions()[0].second?.language).toBe("en"));
    expect(captions()).toHaveLength(1);
  });

  it("says what is wrong with a file", async () => {
    await pick(file("notas.srt", bytesOf("hola")));
    expect(screen.getByRole("alert").textContent).toContain(t.subsErrFormat);
    await pick(file("foto.png", bytesOf("hola")));
    expect(screen.getByRole("alert").textContent).toContain(t.subsErrFormat);
  });

  it("names the model before translating, and adds the language in one step", async () => {
    await pick(file("es.srt", bytesOf(SRT)));
    await waitFor(() => expect(captions()).toHaveLength(1));
    fireEvent.click(screen.getByText(t.subsAddSecond));
    expect(screen.getByText(t.subsModel.replace("{model}", "Modelo 5"))).toBeTruthy();
    expect(fake.prompts).toHaveLength(0);
    await act(async () => void fireEvent.click(screen.getByText(t.subsTranslate)));
    expect(screen.getByText("0 of 2")).toBeTruthy();
    await waitFor(() => expect(fake.prompts).toHaveLength(1));
    await act(async () => fake.answer!("1| Hello everyone here\n2| Shall we go to the mountain?"));
    await waitFor(() => expect(captions()[0].second?.captions.map((c) => c.text)).toEqual(["Hello everyone here", "Shall we go to the mountain?"]));
    fireEvent.click(screen.getByText(t.subsAbove));
    expect(captions()[0].second?.position).toBe("above");
    fireEvent.click(screen.getByLabelText(t.subsHide));
    expect(captions()[0].second?.hidden).toBe(true);
    act(() => { timelineActions.undo(); timelineActions.undo(); timelineActions.undo(); });
    expect(captions()[0].second).toBeUndefined();
  });

  it("stops a translation without leaving anything", async () => {
    await pick(file("es.srt", bytesOf(SRT)));
    await waitFor(() => expect(captions()).toHaveLength(1));
    fireEvent.click(screen.getByText(t.subsAddSecond));
    await act(async () => void fireEvent.click(screen.getByText(t.subsTranslate)));
    await waitFor(() => expect(fake.prompts).toHaveLength(1));
    await act(async () => void fireEvent.click(screen.getByText(t.subsCancel)));
    await waitFor(() => expect(screen.getByText(t.subsAddSecond)).toBeTruthy());
    expect(captions()[0].second).toBeUndefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("doesn't let translate without a model, and says where to connect one", async () => {
    setVideoModelSource(() => null);
    await pick(file("es.srt", bytesOf(SRT)));
    await waitFor(() => expect(captions()).toHaveLength(1));
    fireEvent.click(screen.getByText(t.subsAddSecond));
    expect((screen.getByText(t.subsTranslate) as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toContain("Settings › Providers");
  });

  it("saves the file where the user says", async () => {
    await pick(file("es.srt", bytesOf(SRT)));
    await waitFor(() => expect(captions()).toHaveLength(1));
    fake.savePath = "C:\\Users\\a\\trip.es.srt";
    fireEvent.click(screen.getByText(t.subsSave));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Spanish" })));
    expect(fake.saved).toEqual([["C:\\Users\\a\\trip.es.srt", SRT.replace(/\n/g, "\r\n")]]);
    expect(screen.getByText(t.subsSaved.replace("{file}", "trip.es.srt"))).toBeTruthy();
  });
});
