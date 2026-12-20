import { describe, expect, it } from "vitest";
import { isMediaFile, presetFor, projectNameFrom } from "../newProject";

describe("a project made from the start's request", () => {
  it("is named after the request's first line, cut at a word", () => {
    expect(projectNameFrom("A launch video.")).toBe("A launch video");
    expect(projectNameFrom("\n\n  Short   for my channel  \nmore")).toBe("Short for my channel");
    expect(projectNameFrom("Cut the silences at the start and put the song's lyrics as captions")).toBe("Cut the silences at the start and put");
    expect(projectNameFrom("   ")).toBe("");
  });

  it("gets the chips' size and length at 30 frames a second", () => {
    expect(presetFor("vertical", 30)).toEqual({ width: 1080, height: 1920, fps: 30, durationInFrames: 900 });
    expect(presetFor("square", 0.01)).toEqual({ width: 1080, height: 1080, fps: 30, durationInFrames: 1 });
  });

  it("tells media it can be made from apart from documents", () => {
    expect(isMediaFile(new File([""], "clip.MOV"))).toBe(true);
    expect(isMediaFile(new File([""], "song", { type: "audio/mpeg" }))).toBe(true);
    expect(isMediaFile(new File([""], "brief.pdf", { type: "application/pdf" }))).toBe(false);
  });
});
