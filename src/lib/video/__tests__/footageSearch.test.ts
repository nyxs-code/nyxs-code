import { describe, expect, it } from "vitest";
import type { WordTiming } from "@/lib/video/captions";
import { captionLines, clipOfStretch, fold, placeOf, searchNames, searchSaid, stretchOf, transcriptLines } from "@/lib/video/footageSearch";
import type { Asset, Clip, Composition } from "@/lib/video/timelineSchema";

/** Half a second a word, from `at`. */
const say = (text: string, at = 0): WordTiming[] => text.split(" ").map((w, i) => ({ text: w, startMs: at + i * 500, endMs: at + i * 500 + 400 }));
const comp = (...clips: object[]): Composition => ({ id: "Main", name: "Main", width: 1920, height: 1080, fps: 30, durationInFrames: 3000, background: "#000", markers: [], tracks: [{ id: "t", name: "t", kind: "video", clips: clips as Clip[] }] }) as unknown as Composition;
const texts = (r: ReturnType<typeof searchSaid>) => r.hits.map((h) => h.parts.map((p) => (p.hit ? `[${p.text}]` : p.text)).join(""));
const asset = (over: Partial<Asset> = {}): Asset => ({ id: "a", kind: "video", src: "media/a.mp4", name: "Paseo en barca.mp4", fps: 25, durationInFrames: 2500, ...over });

describe("searchSaid", () => {
  const lines = transcriptLines("a", { words: say("Cruzamos el cañón en una Barca de madera. Después embarcamos otra vez. La barca era de mi abuelo, de madera vieja.") });

  it("ignores accents and capitals, finds words by their start and marks them", () => {
    expect(texts(searchSaid(lines, "canon", null, 9))).toEqual(["Cruzamos el [cañón] en una Barca de madera."]);
    expect(texts(searchSaid(lines, "BARCA", null, 9))).toEqual(["Cruzamos el cañón en una [Barca] de madera.", "La [barca] era de mi abuelo, de madera vieja."]);
    expect(searchSaid(lines, "barcam", null, 9).total).toBe(0);
    expect(searchSaid(lines, "  ", null, 9)).toEqual({ hits: [], total: 0 });
  });

  it("puts the words together first, and then all of them in a sentence", () => {
    const found = texts(searchSaid(lines, "de  madera", null, 9));
    expect(found).toHaveLength(2);
    expect(texts(searchSaid(lines, "barca madera", null, 9))[0]).toBe("Cruzamos el cañón en una [Barca] de [madera].");
    const order = transcriptLines("a", { words: say("La vieja barca. Una barca vieja.") });
    expect(texts(searchSaid(order, "barca vieja", null, 9))[0]).toBe("Una [barca vieja].");
  });

  it("shows the part of a long sentence where it is, with its own times", () => {
    const long = `${"palabra ".repeat(25)}barca ${"despues ".repeat(25)}fin.`;
    const { hits } = searchSaid(transcriptLines("a", { words: say(long) }), "barca", null, 9);
    const [text] = texts({ hits, total: 1 });
    expect(text.startsWith("…palabra")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
    expect(text.length).toBeLessThan(130);
    // "barca" is said at 12.5 s.
    expect(hits[0].startMs).toBeGreaterThan(8000);
    expect(hits[0].startMs).toBeLessThan(12_500);
    expect(hits[0].endMs).toBeGreaterThan(12_900);
    // Going there, and the piece of it, are for the word and not for where the text shown starts.
    expect(hits[0].atMs).toBe(12_500);
    expect(stretchOf(hits[0]).fromMs).toBeGreaterThanOrEqual(11_500);
    expect(stretchOf(hits[0]).fromMs).toBeLessThan(12_500);
  });

  it("finds words in languages without spaces between them", () => {
    const words = ["湖", "を", "船", "で", "渡", "った。"].map((text, i) => ({ text, startMs: i * 300, endMs: i * 300 + 250 }));
    expect(texts(searchSaid(transcriptLines("a", { words }), "船で", null, 9))).toEqual(["湖を[船で]渡った。"]);
  });

  it("says how many there are beyond the ones it brings", () => {
    const many = transcriptLines("a", { words: say("La barca. ".repeat(30).trim()) });
    const r = searchSaid(many, "barca", null, 5);
    expect(r.hits).toHaveLength(5);
    expect(r.total).toBe(30);
  });

  it("tells once what the captions and the transcript both say, and where it is", () => {
    const c = comp(
      { id: "v", type: "video", assetId: "a", from: 300, durationInFrames: 150, trimStart: 0 },
      { id: "subs", type: "captions", from: 300, durationInFrames: 150, captions: say("Cruzamos el cañón en una Barca de madera."), mode: "line" },
      { id: "subs2", type: "captions", from: 900, durationInFrames: 30, captions: say("Una barca nueva. Esta barca no se ve."), mode: "line" },
    );
    const r = searchSaid([...lines, ...captionLines(c)], "barca", c, 9);
    expect(r.hits.map((h) => [h.assetId ?? h.captionsId, h.place])).toEqual([
      // "Barca" is said two and a half seconds into the clip.
      ["a", { clipId: "v", frame: 375 }],
      ["a", null],
      ["subs2", { clipId: "subs2", frame: 915 }],
    ]);
    expect(r.total).toBe(3);
  });

  it("answers at once over three hours of talk", () => {
    const hour = transcriptLines("a", { words: say("Esto es lo que se dice durante un rato largo en la charla. ".repeat(2500).trim()) });
    const at = performance.now();
    searchSaid(hour, "charla", null, 12);
    expect(performance.now() - at).toBeLessThan(200);
  });
});

describe("placeOf", () => {
  it("knows the cut and the speed of the clip, and prefers the picture to its sound", () => {
    const c = comp(
      { id: "s", type: "audio", assetId: "a", from: 0, durationInFrames: 3000, trimStart: 0 },
      { id: "v", type: "video", assetId: "a", from: 60, durationInFrames: 90, trimStart: 300, playbackRate: 2 },
    );
    // 10 s to 16 s of the file, at twice the speed.
    expect(placeOf(c, "a", 12_000)).toEqual({ clipId: "v", frame: 90 });
    expect(placeOf(c, "a", 16_500)).toEqual({ clipId: "s", frame: 495 });
    expect(placeOf(c, "b", 1000)).toBeNull();
  });
});

describe("a piece of a file", () => {
  it("takes the sentence with a little air, inside the file", () => {
    const c = comp();
    expect(clipOfStretch(asset(), c, stretchOf({ atMs: 2500, startMs: 2000, endMs: 4000 }), 45)).toMatchObject({ type: "video", from: 45, trimStart: 55, durationInFrames: 74 });
    // What is shown starts too long before the word.
    expect(clipOfStretch(asset(), c, stretchOf({ atMs: 7000, startMs: 2000, endMs: 8000 }), 45)).toMatchObject({ trimStart: 205, durationInFrames: 44 });
    // The file lasts 100 s.
    expect(clipOfStretch(asset(), c, { fromMs: 99_000, toMs: 104_000 }, 0)).toMatchObject({ trimStart: 2970, durationInFrames: 30 });
    expect(clipOfStretch(asset({ kind: "image" }), c, { fromMs: 0, toMs: 5000 }, 0)).toMatchObject({ type: "image", durationInFrames: 90 * 100 / 3 });
  });
});

it("finds files by any part of their name", () => {
  const list = [asset(), asset({ id: "b", name: "Playa.mov" })];
  expect(searchNames(list, "EN BAR").map((n) => [n.asset.id, n.parts.map((p) => p.text)])).toEqual([["a", ["Paseo ", "en bar", "ca.mp4"]]]);
});

it("knows where each folded letter was", () => {
  const { text, from } = fold("Ñu ÉL");
  expect(text).toBe("nu el");
  expect(from).toEqual([0, 1, 2, 3, 4]);
});
