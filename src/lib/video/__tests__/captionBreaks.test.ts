import { describe, expect, it } from "vitest";
import { withPageEnds } from "@/lib/video/captionBreaks";
import { captionPages } from "@/lib/video/captionLook";
import { captionPages as auditPages } from "../../../../src-tauri/resources/video-template/nyxs/lib/audit.mjs";
import type { Caption } from "@/lib/video/timelineSchema";

/** 280 ms a word, with a pause where the text has a "|". */
function say(text: string): Caption[] {
  let ms = 0;
  return text.split(" ").flatMap((w, i) => {
    if (w === "|") {
      ms += 500;
      return [];
    }
    const c = { text: i ? ` ${w}` : w, startMs: ms, endMs: ms + 280 };
    ms += 280;
    return [c];
  });
}
const pages = (captions: Caption[], mode: "line" | "karaoke" = "line") => captionPages({ captions, mode }).map((p) => p.text);
const TALK = "Yo creo que nadie de los que estudiamos la entonces Ingeniería en Producción Musical, o sea, teníamos como un plan. Y ya está.";

describe("withPageEnds", () => {
  it("changes screen after a comma, a pause or a sentence, and never after a short word", () => {
    const shown = pages(withPageEnds(say(TALK)));
    expect(shown.join(" ")).toBe(TALK);
    for (const page of shown) {
      expect(page).not.toMatch(/(^| )\p{L}{1,3}$/u);
      expect(page.length).toBeLessThanOrEqual(46);
    }
    expect(shown.some((p) => p.endsWith("Musical,"))).toBe(true);
    expect(shown.at(-1)).toMatch(/Y ya está\.$/);
    expect(pages(withPageEnds(say("Salimos de la casa vieja temprano. Bajamos hasta el lago andando despacio.")))).toEqual(["Salimos de la casa vieja temprano.", "Bajamos hasta el lago andando despacio."]);
    expect(pages(withPageEnds(say("primero vimos la casa vieja | y después bajamos hasta el lago")))).toEqual(["primero vimos la casa vieja", "y después bajamos hasta el lago"]);
  });

  it("uses where the transcription ended its phrases when nothing is written", () => {
    const flat = say("uno llega tarde siempre digo otra persona viene luego dice algo raro");
    expect(pages(withPageEnds(flat, new Set([4])))[0]).toBe("uno llega tarde siempre digo");
  });

  it("only counts for captions read line by line, and nothing changes for the ones without marks", () => {
    const plain = say(TALK);
    const marked = withPageEnds(plain);
    expect(pages(marked, "karaoke")).toEqual(pages(plain, "karaoke"));
    expect(pages(marked)).not.toEqual(pages(plain));
    expect(captionPages({ captions: marked, mode: "line", maxWords: 3 })).toEqual(captionPages({ captions: plain, mode: "line", maxWords: 3 }));
  });

  it("doesn't leave a screen for ever when a cut takes its mark away", () => {
    const left = withPageEnds(say("palabra ".repeat(60).trim())).map(({ pageEnd, ...c }, i) => (i < 30 ? c : { ...c, pageEnd }));
    for (const p of captionPages({ captions: left, mode: "line" })) expect(p.endMs - p.startMs).toBeLessThan(6000);
  });

  it("is paged alike by the check of the render", () => {
    const captions = withPageEnds(say(TALK));
    expect(auditPages({ captions, mode: "line", from: 0, durationInFrames: 900 }, 30).map((p: { text: string }) => p.text)).toEqual(pages(captions));
  });

  it("takes a word longer than a screen, and nothing at all", () => {
    expect(withPageEnds([])).toEqual([]);
    expect(pages(withPageEnds(say(`${"a".repeat(80)} y más`)))[0]).toBe("a".repeat(80));
  });
});
