import { describe, expect, it } from "vitest";
import type { WordTiming } from "@/lib/video/captions";
import { bestMoments, isShort, momentBlocks, momentPrompt, momentSentences, momentTimes, readMoments, sentencesOf, shortComposition } from "@/lib/video/shorts";
import { compositionUser, removalProblem, removeComposition, renameComposition } from "@/lib/video/compositions";
import type { ReframeAnalysis } from "@/lib/video/reframe";
import { emptyTimeline, validateTimeline, type Asset, type CaptionsClip, type Timeline, type VideoClip } from "@/lib/video/timelineSchema";

/** Words of 400 ms; after a full stop, 600 ms of silence. */
function speech(text: string, at = 1000): WordTiming[] {
  let ms = at;
  return text.split(" ").map((w) => {
    const word = { text: w, startMs: ms, endMs: ms + 400 };
    ms += /[.?!]$/.test(w) ? 1000 : 400;
    return word;
  });
}
const TALK = "Bueno, eso ya lo vimos. Lo primero que hace todo el mundo es comprarse un micro caro. Y es justo al revés. Lo que más se oye es la habitación. Arregla la habitación y después piensa en el micro. ¿Y tú qué tienes?";
const words = speech(TALK);
const sentences = sentencesOf(words);
const asset: Asset = { id: "a", kind: "video", src: "media/a.mp4", name: "charla.mp4", durationInFrames: 60_000, fps: 25, width: 1920, height: 1080 };
const project = (): Timeline => {
  const t = emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 });
  t.assets = [asset];
  return t;
};
const request = { length: "30-60" as const, language: "Spanish", count: 6 };

describe("sentencesOf", () => {
  it("cuts at full stops and at long silences", () => {
    expect(sentences.map((s) => s.text.slice(0, 12))).toEqual(["Bueno, eso y", "Lo primero q", "Y es justo a", "Lo que más s", "Arregla la h", "¿Y tú qué ti"]);
    expect(sentencesOf([{ text: "uno", startMs: 0, endMs: 300 }, { text: "dos", startMs: 1500, endMs: 1800 }])).toHaveLength(2);
    expect(sentencesOf([])).toEqual([]);
  });

  it("finds where to cut a text without any punctuation", () => {
    const flat = speech(Array.from({ length: 200 }, (_, i) => `w${i}`).join(" "));
    flat.slice(90).forEach((w) => {
      w.startMs += 500;
      w.endMs += 500;
    });
    const cut = sentencesOf(flat);
    expect(cut.every((s) => s.endMs - s.startMs <= 30_000)).toBe(true);
    expect(cut.some((s) => s.words[1] === 89)).toBe(true);
    expect(cut.reduce((n, s) => n + s.words[1] - s.words[0] + 1, 0)).toBe(200);
  });

  it("cuts unpunctuated talk where the service ended its phrases, and leaves written sentences whole", () => {
    const flat = speech(Array.from({ length: 120 }, (_, i) => `w${i}`).join(" ")).map((w, i) => (i % 10 === 9 ? { ...w, ends: true } : w));
    const cut = sentencesOf(flat);
    expect(cut.length).toBeGreaterThan(2);
    expect(cut.every((s) => (s.words[1] + 1) % 10 === 0)).toBe(true);
    const written = speech(`${"dice una cosa, y sigue ".repeat(6)}hasta aquí.`).map((w, i) => (i % 5 === 4 ? { ...w, ends: true } : w));
    expect(sentencesOf(written)).toHaveLength(1);
  });
});

describe("sentences of who thinks aloud", () => {
  const cut = (text: string) => sentencesOf(speech(text).map((w, i, all) => ({ ...w, startMs: i * 400, endMs: i * 400 + (i === all.length - 1 ? 400 : 390) }))).map((s) => s.text);

  it("go on after three dots, unless another sentence starts", () => {
    expect(cut("Y fue a través de él que... pues aprendí eso. Me sentí... Sentí bien apoyado.")).toEqual(["Y fue a través de él que... pues aprendí eso.", "Me sentí...", "Sentí bien apoyado."]);
    expect(cut("No lo sé… ¿Y tú?")).toEqual(["No lo sé…", "¿Y tú?"]);
  });

  it("are never left in tiny pieces when nothing is written", () => {
    const flat = speech(Array.from({ length: 90 }, (_, i) => `w${i}`).join(" ")).map((w, i) => (i % 4 === 3 ? { ...w, ends: true } : w));
    for (const s of sentencesOf(flat)) expect(s.endMs - s.startMs).toBeGreaterThan(5000);
  });
});

describe("a moment's ends", () => {
  it("fall in the silences around its sentences", () => {
    const { startMs, endMs } = momentTimes(sentences, 1, 4);
    expect(startMs).toBe(sentences[1].startMs - 150);
    expect(endMs).toBe(sentences[4].endMs + 300);
    expect(momentSentences(sentences, { startMs, endMs })).toEqual([1, 4]);
  });

  it("never take a word of the next sentence, or go past the video", () => {
    const tight = [{ words: [0, 0], startMs: 100, endMs: 900, text: "a." }, { words: [1, 1], startMs: 950, endMs: 2000, text: "b." }, { words: [2, 2], startMs: 2050, endMs: 3000, text: "c." }] as never;
    expect(momentTimes(tight, 1, 1)).toEqual({ startMs: 900, endMs: 2050 });
    expect(momentTimes(tight, 0, 2, 3100)).toEqual({ startMs: 0, endMs: 3100 });
  });
});

describe("asking for moments", () => {
  it("sends a long talk in parts that overlap", () => {
    const long = Array.from({ length: 3000 }, (_, i) => ({ words: [i, i] as [number, number], startMs: i * 2000, endMs: i * 2000 + 1800, text: "x".repeat(60) }));
    const blocks = momentBlocks(long);
    expect(blocks.length).toBeGreaterThan(2);
    blocks.forEach(([a], i) => i && expect(a).toBe(blocks[i - 1][1] - 12));
    expect(blocks.at(-1)![1]).toBe(3000);
    expect(momentBlocks(sentences)).toEqual([[0, 6]]);
  });

  it("tells the model the length, what the user is after and what there is already", () => {
    const prompt = momentPrompt(sentences, [0, 6], { ...request, about: "consejos", known: [{ title: "El micro", startMs: 0, endMs: 9000 }] });
    expect(prompt).toContain("30 to 60 seconds");
    expect(prompt).toContain("looking for: consejos");
    expect(prompt).toContain("- 0-9 s: El micro");
    // Told the reasons' language only, a model wrote the titles in it too.
    expect(momentPrompt(sentences, [0, 6], { ...request, language: "German" })).toMatch(/in Spanish, the language of the video[\s\S]*sentence in German/);
    // A name of its own for each sentence: with a bare number, a model answered with their seconds.
    expect(prompt).toMatch(/\nS1 \[1-\d+ s\] Bueno, eso ya lo vimos\.\nS2 \[\d+-\d+ s\] Lo primero/);
  });

  it("reads the answer however it's dressed, and leaves out what can't be", () => {
    const got = readMoments(`Here are the best:
S2-S5 | 9 | "El error de comprar el micro." | Empieza con una equivocación común.
- [4] – [5] | 7/10 | La habitación | Un consejo | con raya.
1-1 | 8 | Corto | Dura dos segundos.
3-5 | 4 | Flojo | Ni él lo ve.
2-99 | 9 | Inventado | No existe.
nada`, sentences, [0, 6]);
    expect(got.map((m) => [m.title, m.score])).toEqual([["El error de comprar el micro", 9], ["La habitación", 7]]);
    expect(got[0].startMs).toBe(momentTimes(sentences, 1, 4).startMs);
  });

  it("keeps the best, without two that tell the same or one already there", () => {
    const m = (title: string, score: number, startMs: number, endMs: number) => ({ id: title, title, why: "", score, startMs, endMs });
    const found = [m("a", 6, 0, 30_000), m("b", 9, 10_000, 40_000), m("c", 7, 60_000, 90_000), m("d", 8, 200_000, 230_000)];
    expect(bestMoments(found, [{ startMs: 205_000, endMs: 240_000 }], 6).map((x) => x.title)).toEqual(["b", "c"]);
    expect(bestMoments(found, [], 1).map((x) => x.title)).toEqual(["b"]);
  });
});

describe("shortComposition", () => {
  const moment = { title: "El error de comprar el micro", ...momentTimes(sentences, 1, 4) };
  const faces: ReframeAnalysis = { width: 1920, height: 1080, sampleFps: 4, fromMs: 0, toMs: 60_000, frames: Array.from({ length: 120 }, (_, i) => ({ ms: i * 250, faces: [{ x: 1300, y: 200, w: 300, h: 300, score: 0.95 }] })) };

  it("is a vertical video of its own with that part, its captions and the face in the middle", () => {
    const tl = project();
    const comp = shortComposition(tl, { asset, words }, moment, { analysis: faces });
    expect(comp).toMatchObject({ name: moment.title, width: 1080, height: 1920, fps: 25 });
    expect(isShort(comp)).toBe(true);
    const [video, captions] = comp.tracks.map((t) => t.clips[0]) as [VideoClip, CaptionsClip];
    expect(video.trimStart).toBe(Math.round((moment.startMs * 25) / 1000));
    expect(video.durationInFrames).toBe(comp.durationInFrames);
    expect(comp.durationInFrames).toBe(Math.round(((moment.endMs - moment.startMs) * 25) / 1000));
    const x = (video.focus!.x as { keyframes: { value: number }[] }).keyframes[0].value;
    expect(x).toBeGreaterThan(0.5);
    expect(video.transform).toBeUndefined();
    expect(captions.captions[0]).toMatchObject({ text: "Lo", startMs: 150 });
    expect(captions.captions.at(-1)!.text.trim()).toBe("micro.");
    expect(captions).toMatchObject({ language: "es", mode: "word-highlight" });
    const out = validateTimeline({ ...tl, compositions: [...tl.compositions, comp] });
    expect(out.ok ? [] : out.errors).toEqual([]);
  });

  it("shows the middle without faces, and can go without captions", () => {
    const comp = shortComposition(project(), { asset, words }, moment, { style: null });
    expect(comp.tracks).toHaveLength(1);
    expect(comp.tracks[0].clips[0].transform).toMatchObject({ x: 540, y: 960, scale: 1 });
  });

  it("doesn't take a name that is in use, nor read past the file", () => {
    const tl = project();
    const one = shortComposition(tl, { asset, words }, moment);
    const two = shortComposition({ ...tl, compositions: [...tl.compositions, one] }, { asset, words }, moment);
    expect(two.name).toBe(`${moment.title} 2`);
    const end = shortComposition(tl, { asset: { ...asset, durationInFrames: 200 }, words }, moment);
    expect((end.tracks[0].clips[0] as VideoClip).trimStart + end.durationInFrames).toBeLessThanOrEqual(200);
  });

  it("gives its new name to what had the old one, and not to what the user called otherwise", () => {
    const tl = project();
    const comp = shortComposition(tl, { asset, words }, moment);
    const style = { fontFamily: "Inter", fontSize: 60, fontWeight: 800, color: "#fff", align: "center" as const };
    comp.tracks[1].clips[0].name = "Míos";
    comp.tracks.push({ id: "t", name: "T", kind: "text", clips: [{ id: "x", type: "text", from: 0, durationInFrames: 30, text: moment.title, style }, { id: "y", type: "text", from: 40, durationInFrames: 30, text: "Sígueme", style }] });
    const renamed = renameComposition({ ...tl, compositions: [...tl.compositions, comp] }, comp.id, "  Micro caro ").compositions[1];
    expect(renamed.name).toBe("Micro caro");
    expect(renamed.tracks.flatMap((t) => t.clips.map((c) => [c.name, "text" in c ? c.text : ""]))).toEqual([["Micro caro", ""], ["Míos", ""], [undefined, "Micro caro"], [undefined, "Sígueme"]]);
  });
});

describe("taking a composition out", () => {
  it("can't leave the project without any, or another without what it plays", () => {
    const tl = project();
    expect(removalProblem(tl, "Main")).toBe("only");
    const comp = shortComposition(tl, { asset, words }, { title: "A", startMs: 0, endMs: 9000 });
    const both = { ...tl, compositions: [...tl.compositions, comp] };
    expect(removalProblem(both, comp.id)).toBeNull();
    expect(removeComposition(both, comp.id).compositions.map((c) => c.id)).toEqual(["Main"]);
    const main = { ...tl.compositions[0], tracks: [{ id: "s", name: "S", kind: "overlay" as const, clips: [{ id: "n", type: "scene" as const, file: "Inside.tsx", exportName: "Inside", from: 0, durationInFrames: 30, props: { play: { id: comp.id } } }] }] };
    const used = { ...tl, compositions: [main, comp] };
    expect(compositionUser(used, comp.id)?.id).toBe("Main");
    expect(removeComposition(used, comp.id)).toBe(used);
  });
});
