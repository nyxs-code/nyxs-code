// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getTranslations, setLanguage } from "@/lib/i18n";

const importMedia = vi.fn(async () => []);
const importSubtitles = vi.fn(async () => {});
vi.mock("@/lib/video/videoApi", async (original) => ({
  ...(await original<typeof import("@/lib/video/videoApi")>()),
  importMedia,
  stageFile: async (_ws: string, f: File) => `C:/staged/${f.name}`,
}));
vi.mock("../library/captionLanguageActions", async (original) => ({ ...(await original<typeof import("../library/captionLanguageActions")>()), importSubtitles }));
const { MediaBin } = await import("../MediaBin");

afterEach(cleanup);

it("sends a subtitle file to the captions, and everything else into the media", async () => {
  await setLanguage("en-US");
  render(<MediaBin workspace="ws" slug="p" />);
  const area = screen.getByText(getTranslations("en-US").videoPanel.media);
  const drop = async (name: string) => {
    const e = createEvent.drop(area);
    Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], files: [new File(["x"], name)] } });
    await act(async () => void fireEvent(area, e));
  };
  await drop("talk.srt");
  expect(importSubtitles).toHaveBeenCalledTimes(1);
  expect(importMedia).not.toHaveBeenCalled();
  await drop("beach.mp4");
  expect(importMedia).toHaveBeenCalledWith("ws", "p", ["C:/staged/beach.mp4"]);
});
