import { describe, expect, it } from "vitest";
import { captionPages, phraseAt, sizedStyle } from "@/lib/video/captionLook";
import { captionsFromCues, captionsText, clipFromCues, compositionCues, phrasesOf, secondFromCues, secondFromTranslations, swapLanguages } from "@/lib/video/captionLanguages";
import { cutRanges } from "@/lib/video/cutRanges";
import { emptyTimeline, validateTimeline, type Caption, type CaptionsClip, type Timeline } from "@/lib/video/timelineSchema";
import { splitAt, trimCompositionToRange } from "@/lib/video/timelineOps";

const CUES = [
  { startMs: 1000, endMs: 3000, text: "Hola a todos" },
  { startMs: 4000, endMs: 6000, text: "- ¿Vamos?\n- Vamos." },
];
const style = { fontFamily: "Inter", fontSize: 60, fontWeight: 800, color: "#fff", align: "center" as const };
const transform = { x: 960, y: 900, scale: 1, rotation: 0 };
/** Words said one after another, 300 ms each, from `at`. */
const said = (text: string, at = 0, each = 300): Caption[] => text.split(" ").map((w, i) => ({ text: i ? ` ${w}` : w, startMs: at + i * each, endMs: at + (i + 1) * each }));

function project(clip: Partial<CaptionsClip>): Timeline {
  const t = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  t.compositions[0].tracks = [{ id: "t", name: "Captions", kind: "text", clips: [{ ...clipFromCues(CUES, t.compositions[0], { name: "Captions", style, transform, mode: "line" }), id: "c", second: secondFromCues([{ ...CUES[0], text: "Hello everyone" }, { ...CUES[1], text: "- Shall we?\n- Let's go." }], "en"), language: "es", ...clip }] }];
  return t;
}
const compOf = (t: Timeline) => t.compositions[0];

describe("a file's phrases as captions", () => {
  it("become words inside each phrase's times, with its end marked", () => {
    const captions = captionsFromCues(CUES);
    expect(captions.map((c) => c.text)).toEqual(["Hola", " a", " todos", " -", " ¿Vamos?", "\n-", " Vamos."]);
    expect(captions[0].startMs).toBe(1000);
    expect(captions[2]).toMatchObject({ endMs: 3000, phraseEnd: true });
    expect(captions[6]).toMatchObject({ endMs: 6000, phraseEnd: true });
  });

  it("follow the pauses of the audio when there is one", () => {
    const captions = captionsFromCues([{ startMs: 1000, endMs: 5000, text: "Sí. Extraordinariamente importante." }], [[0, 1000], [1500, 2500]]);
    expect(captions[0].endMs).toBe(1500);
    expect(captions[1].startMs).toBe(2500);
  });

  it("keep the times a VTT has for each word", () => {
    const captions = captionsFromCues([{ startMs: 0, endMs: 2000, text: "uno dos", words: [{ text: "uno", startMs: 0, endMs: 1500 }, { text: "dos", startMs: 1500, endMs: 1800 }] }]);
    expect(captions.map((c) => c.startMs)).toEqual([0, 1500]);
  });

  it("read back as the same phrases", () => {
    expect(phrasesOf(captionsFromCues(CUES))).toEqual(CUES.map((c) => ({ ...c, whole: true })));
    const wide = [{ startMs: 0, endMs: 3000, text: "今天天气很好，我们去公园。" }];
    expect(phrasesOf(captionsFromCues(wide))[0].text).toBe(wide[0].text);
  });

  it("make a valid document", () => {
    const out = validateTimeline(project({}));
    expect(out.ok ? [] : out.errors).toEqual([]);
    expect(validateTimeline(project({ second: { language: "", captions: [{ text: "x", startMs: 5, endMs: 1 }], size: 9 } })).ok).toBe(false);
  });
});

describe("spoken words as phrases", () => {
  it("are sentences, also cut at a long silence", () => {
    const words = [...said("Hoy vamos a subir."), ...said("Y mañana bajamos al valle", 2000), ...said("si no llueve", 6000)];
    expect(phrasesOf(words).map((p) => p.text)).toEqual(["Hoy vamos a subir.", "Y mañana bajamos al valle", "si no llueve"]);
  });

  it("cut a long sentence where it breathes, and join a word left alone", () => {
    const long = "Cuando por fin llegamos a lo más alto de la montaña, el sol ya se estaba escondiendo detrás de las nubes del valle.";
    const list = phrasesOf(said(long));
    expect(list).toHaveLength(2);
    expect(list[0].text.endsWith("montaña,")).toBe(true);
    expect(list.every((p) => p.text.length <= 84)).toBe(true);
    expect(phrasesOf(said("Sí. Claro que podemos ir.", 0, 200)).map((p) => p.text)).toEqual(["Sí. Claro que podemos ir."]);
  });
});

describe("the second language", () => {
  it("shows a long translation in parts", () => {
    const phrases = [{ startMs: 0, endMs: 6000, text: "corta", whole: false }];
    const text = "This is a much longer translation than the original sentence was, so it can't be read in only two lines of text.";
    const second = secondFromTranslations(phrases, [text], "en", { size: 0.6 });
    expect(second.captions.length).toBe(2);
    expect(second.captions.map((c) => c.text).join(" ")).toBe(text);
    expect(second.captions[0].endMs).toBe(second.captions[1].startMs);
    expect(second.captions[1].endMs).toBe(6000);
    expect(second).toMatchObject({ language: "en", size: 0.6 });
  });

  it("doesn't cut one that would only flash by", () => {
    expect(secondFromTranslations([{ startMs: 0, endMs: 1200, text: "a", whole: true }], ["x ".repeat(60).trim()], "en").captions).toHaveLength(1);
  });

  it("changes places with the first one, and back", () => {
    const clip = compOf(project({})).tracks[0].clips[0] as CaptionsClip;
    const swapped = swapLanguages(clip);
    expect(swapped.language).toBe("en");
    expect(swapped.second?.language).toBe("es");
    expect(captionsText(swapped.captions.slice(0, 2))).toBe("Hello everyone");
    expect(phrasesOf(swapLanguages(swapped).captions)).toEqual(phrasesOf(clip.captions));
  });

  it("goes with the cuts", () => {
    const halves = compOf(splitAt(project({}), "Main", 60).timeline ?? project({})).tracks[0].clips as CaptionsClip[];
    expect(halves).toHaveLength(2);
    expect(halves[0].second?.captions).toEqual([{ text: "Hello everyone", startMs: 1000, endMs: 2000, phraseEnd: true }]);
    expect(halves[1].second?.captions.map((c) => [c.startMs, c.endMs])).toEqual([[0, 1000], [2000, 4000]]);
  });
});

describe("compositionCues", () => {
  it("writes each language, or both", () => {
    const comp = compOf(project({}));
    expect(compositionCues(comp)).toEqual(CUES);
    expect(compositionCues(comp, { which: "second" })[0].text).toBe("Hello everyone");
    expect(compositionCues(comp, { which: "both" })[0]).toEqual({ ...CUES[0], text: "Hola a todos\nHello everyone" });
    const above = project({});
    (compOf(above).tracks[0].clips[0] as CaptionsClip).second!.position = "above";
    expect(compositionCues(compOf(above), { which: "both" })[0].text).toBe("Hello everyone\nHola a todos");
  });

  it("uses the finished video's times after a cut", () => {
    const { timeline } = cutRanges(project({}), "Main", [[45, 105]]);
    const comp = compOf(timeline);
    const cues = compositionCues(comp, { which: "second" });
    expect(cues.map((c) => [c.startMs, c.endMs])).toEqual([[1000, 1500], [2000, 4000]]);
    expect(compositionCues(comp).at(-1)).toMatchObject({ startMs: 2000, endMs: 4000 });
  });

  it("writes one entry for a phrase cut in the middle", () => {
    const { timeline } = cutRanges(project({}), "Main", [[45, 60]]);
    expect(compositionCues(compOf(timeline), { which: "second" })[0]).toEqual({ startMs: 1000, endMs: 2500, text: "Hello everyone" });
  });

  it("starts at zero for a part of the video, and follows a moved clip", () => {
    expect(compositionCues(compOf(project({})), { range: [60, 150] })).toEqual([
      { startMs: 0, endMs: 1000, text: "Hola a todos" },
      { startMs: 2000, endMs: 3000, text: CUES[1].text },
    ]);
    expect(compositionCues(compOf(project({ from: 30 })))[0].startMs).toBe(2000);
    expect(compositionCues(compOf(trimCompositionToRange(project({}), "Main", 60, 150)))[0]).toMatchObject({ startMs: 0, endMs: 1000 });
  });

  it("leaves spoken words on screen a little longer, never over the next", () => {
    const comp = compOf(project({ captions: [...said("Hola a todos los demás."), ...said("Vamos ya para casa.", 1700)], second: undefined }));
    expect(compositionCues(comp).map((c) => [c.startMs, c.endMs])).toEqual([[0, 1700], [1700, 3300]]);
  });

  it("has nothing to write without captions", () => {
    expect(compositionCues(compOf(emptyTimeline({ width: 100, height: 100, fps: 30, durationInFrames: 30 })))).toEqual([]);
  });
});

describe("what is on screen", () => {
  it("keeps a file's phrase whole and takes it away at its time", () => {
    const pages = captionPages({ captions: captionsFromCues(CUES), mode: "word-highlight" });
    expect(pages.map((p) => [p.startMs, p.endMs, p.text])).toEqual([[1000, 3000, "Hola a todos"], [4000, 6000, "- ¿Vamos?\n- Vamos."]]);
  });

  it("pages spoken words by time, or a few at a time", () => {
    const words = said("uno dos tres cuatro cinco seis.");
    expect(captionPages({ captions: words, mode: "word-highlight" }).map((p) => p.text)).toEqual(["uno dos tres cuatro cinco", "seis."]);
    expect(captionPages({ captions: words, mode: "line", maxWords: 4 }).map((p) => [p.text, p.endMs])).toEqual([["uno dos tres cuatro", 1200], ["cinco seis.", 1800]]);
  });

  it("adds no spaces to a language without them", () => {
    const tokens = ["今天", "天气", "很好。"].map((text, i) => ({ text, startMs: i * 300, endMs: i * 300 + 300 }));
    expect(captionPages({ captions: tokens, mode: "line" })[0].text).toBe("今天天气很好。");
    // Words without their space, in a language that has them, get it as before.
    expect(captionPages({ captions: [{ text: "uno", startMs: 0, endMs: 1 }, { text: "dos", startMs: 1, endMs: 2 }], mode: "line" })[0].text).toBe("uno dos");
  });

  it("shows the second language until its next phrase, or its own end", () => {
    const spoken = [{ text: "a", startMs: 0, endMs: 500 }, { text: "b", startMs: 900, endMs: 1500 }];
    expect([-1, 700, 1000, 1600].map((ms) => phraseAt(spoken, ms))).toEqual([null, "a", "b", null]);
    expect(phraseAt(spoken.map((c) => ({ ...c, phraseEnd: true })), 700)).toBeNull();
  });

  it("makes the second language smaller with everything it has", () => {
    expect(sizedStyle({ fontSize: 100, strokeWidth: 8, shadow: "0 8px 0 #000", padding: 10 }, 0.5)).toEqual({ fontSize: 50, strokeWidth: 4, shadow: "0 4px 0 #000", padding: 5 });
  });
});
