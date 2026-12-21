import { describe, expect, it } from "vitest";
import { upToDate } from "@/lib/video/oldDocuments";
import { textTemplateClip } from "@/lib/video/textPresets";
import { emptyTimeline, type Clip, type Timeline } from "@/lib/video/timelineSchema";

function titled(name?: string): Timeline {
  const tl = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  const clip = textTemplateClip("big-title", tl.compositions[0], { text: "Hola" });
  tl.compositions[0].tracks = [{ id: "t", name: "Text", kind: "text", clips: [name === undefined ? clip : ({ ...clip, name } as Clip)] }];
  return tl;
}

describe("upToDate", () => {
  it("takes the template's name off an old title, and leaves the rest as it is", () => {
    const right = upToDate(titled("big-title"));
    expect("name" in right.compositions[0].tracks[0].clips[0]).toBe(false);
    for (const tl of [titled(), titled("Portada"), right]) expect(upToDate(tl)).toBe(tl);
  });
});
