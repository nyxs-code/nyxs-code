import { describe, expect, it } from "vitest";
import { bestBreak, decodeSubtitle, MAX_SUBTITLE_BYTES, parseSubtitles, SubtitleFileError, wrapCue, writeSubtitles } from "@/lib/video/subtitleFile";

const SRT = `1
00:00:01,000 --> 00:00:03,500
¿Qué tal, señor Núñez?

2
00:00:04,000 --> 00:00:06,000
- Muy bien.
- Me alegro.
`;
const utf8 = (s: string) => new TextEncoder().encode(s);
const utf16 = (s: string, big: boolean, mark: boolean) => {
  const out = new Uint8Array((s.length + (mark ? 1 : 0)) * 2);
  const view = new DataView(out.buffer);
  [...(mark ? "\ufeff" : ""), ...s].forEach((c, i) => view.setUint16(i * 2, c.charCodeAt(0), !big));
  return out;
};
/** Enough of Windows-1252 for the sample: its letters are the same as Latin-1's. */
const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

const reasonOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as SubtitleFileError).reason;
  }
  return null;
};

describe("decodeSubtitle", () => {
  it.each([
    ["UTF-8", utf8(SRT), "utf-8"],
    ["UTF-8 with its mark", utf8(`\ufeff${SRT}`), "utf-8"],
    ["UTF-16 LE", utf16(SRT, false, true), "utf-16le"],
    ["UTF-16 BE", utf16(SRT, true, true), "utf-16be"],
    ["UTF-16 LE without its mark", utf16(SRT, false, false), "utf-16le"],
    ["UTF-16 BE without its mark", utf16(SRT, true, false), "utf-16be"],
  ])("reads %s", (_name, bytes, encoding) => {
    const out = decodeSubtitle(bytes);
    expect(out).toMatchObject({ encoding, sure: true });
    expect(parseSubtitles(out.text).cues[0].text).toBe("¿Qué tal, señor Núñez?");
  });

  it("guesses Windows-1252 and says it isn't sure", () => {
    const out = decodeSubtitle(latin1(SRT));
    expect(out).toMatchObject({ encoding: "windows-1252", sure: false });
    expect(out.text).toContain("señor Núñez");
  });

  it("guesses an old Cyrillic file, and reads it in the encoding it's told", () => {
    // "Привет, как дела" in Windows-1251.
    const bytes = Uint8Array.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x2c, 0x20, 0xea, 0xe0, 0xea, 0x20, 0xe4, 0xe5, 0xeb, 0xe0]);
    expect(decodeSubtitle(bytes)).toMatchObject({ text: "Привет, как дела", sure: false });
    expect(decodeSubtitle(bytes, "windows-1251")).toMatchObject({ text: "Привет, как дела", sure: true });
  });

  it("keeps a UTF-8 file with a broken byte as UTF-8", () => {
    const bytes = utf8(SRT);
    const out = decodeSubtitle(Uint8Array.from([...bytes, 0xc3, 0x28]));
    expect(out).toMatchObject({ encoding: "utf-8", sure: false });
    expect(out.text).toContain("señor Núñez");
  });

  it("refuses what is too big to be subtitles", () => {
    expect(reasonOf(() => decodeSubtitle(new Uint8Array(MAX_SUBTITLE_BYTES + 1)))).toBe("too-big");
  });
});

describe("parseSubtitles", () => {
  it("reads SubRip, whatever its line ends", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
      const out = parseSubtitles(SRT.replace(/\n/g, eol));
      expect(out.format).toBe("srt");
      expect(out.cues).toEqual([
        { startMs: 1000, endMs: 3500, text: "¿Qué tal, señor Núñez?" },
        { startMs: 4000, endMs: 6000, text: "- Muy bien.\n- Me alegro." },
      ]);
    }
  });

  it("reads WebVTT: short times, names, notes, styles and settings", () => {
    const out = parseSubtitles(`WEBVTT - talk

STYLE
::cue { color: red }

NOTE a note --> of mine

intro
00:01.000 --> 00:03.000 align:start position:0%
<v Ana>Hi &amp; <i>welcome</i> &lt;3

01:00:00.500 --> 01:00:02.000
<c.yellow>Bye</c>
`);
    expect(out.format).toBe("vtt");
    expect(out.cues).toEqual([
      { startMs: 1000, endMs: 3000, text: "Hi & welcome <3" },
      { startMs: 3600500, endMs: 3602000, text: "Bye" },
    ]);
  });

  it("takes the words' own times from a VTT that has them", () => {
    const [cue] = parseSubtitles("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nso<00:00:01.400><c> here</c><00:00:02.000><c> we go</c>\n").cues;
    expect(cue.text).toBe("so here we go");
    expect(cue.words).toEqual([
      { text: "so", startMs: 1000, endMs: 1400 },
      { text: "here", startMs: 1400, endMs: 2000 },
      { text: "we", startMs: 2000, endMs: 2500 },
      { text: "go", startMs: 2500, endMs: 3000 },
    ]);
  });

  it("doesn't say twice what scrolling captions repeat", () => {
    const out = parseSubtitles(`WEBVTT

00:00:00.000 --> 00:00:02.000
one two

00:00:02.000 --> 00:00:02.010
one two

00:00:02.010 --> 00:00:04.000
one two
three four

00:00:04.000 --> 00:00:04.010
three four

00:00:04.010 --> 00:00:06.000
three four
five six
`);
    expect(out.cues.map((c) => c.text)).toEqual(["one two", "three four", "five six"]);
  });

  it("survives files written by hand: no numbers, blank lines, dots, missing hours", () => {
    expect(parseSubtitles("0:1.5 --> 0:2.25\nuno\n\n0:3 -> 0:4\ndos\n").cues).toEqual([
      { startMs: 1500, endMs: 2250, text: "uno" },
      { startMs: 3000, endMs: 4000, text: "dos" },
    ]);
    expect(parseSubtitles("1\n00:00:01,000 --> 00:00:02,000\nuno\n\nsigue\n\n2\n00:00:03,000 --> 00:00:04,000\n2012\n\n3\n00:00:05,000 --> 00:00:06,000\nfin").cues.map((c) => c.text)).toEqual(["uno\nsigue", "2012", "fin"]);
    expect(parseSubtitles("00:00:01,000 --> 00:00:02,000\n1984\n\n00:00:03,000 --> 00:00:04,000\nfin").cues.map((c) => c.text)).toEqual(["1984", "fin"]);
  });

  it("takes formatting away but not what only looks like it", () => {
    const text = (s: string) => parseSubtitles(`1\n00:00:01,000 --> 00:00:02,000\n${s}\n`).cues[0].text;
    expect(text("{\\an8}<font color=\"#fff\"><b>Hola</b></font>")).toBe("Hola");
    expect(text("a < b y x > y {sic}")).toBe("a < b y x > y {sic}");
    expect(text("uno\\Ndos")).toBe("uno\ndos");
  });

  it("puts the entries in order, one at a time", () => {
    const at = (a: number, b: number, t: string) => `00:00:0${a},000 --> 00:00:0${b},000\n${t}\n`;
    expect(parseSubtitles([at(5, 6, "c"), at(1, 4, "a"), at(3, 5, "b")].join("\n")).cues).toEqual([
      { startMs: 1000, endMs: 3000, text: "a" },
      { startMs: 3000, endMs: 5000, text: "b" },
      { startMs: 5000, endMs: 6000, text: "c" },
    ]);
    expect(parseSubtitles([at(1, 3, "a"), at(1, 3, "b")].join("\n")).cues).toEqual([{ startMs: 1000, endMs: 3000, text: "a\nb" }]);
    // An end before its start.
    expect(parseSubtitles(at(5, 1, "x")).cues[0]).toMatchObject({ startMs: 5000, endMs: 7000 });
  });

  it("counts what it leaves out", () => {
    const out = parseSubtitles("1\n00:00:01,000 --> 00:00:02,000\n\n2\n00:00:xx,000 --> 00:00:04,000\nroto\n\n3\n00:00:05,000 --> 00:00:06,000\nbien\n");
    expect(out.cues.at(-1)?.text).toBe("bien");
    expect(out.skipped).toBe(2);
  });

  it("says what is wrong with a file that isn't subtitles", () => {
    expect(reasonOf(() => parseSubtitles(" \n"))).toBe("empty");
    expect(reasonOf(() => parseSubtitles("Dear diary,\ntoday…"))).toBe("not-subtitles");
    expect(reasonOf(() => parseSubtitles("1\n00:00:01,000 --> 00:00:02,000\n\n"))).toBe("empty");
  });
});

describe("writeSubtitles", () => {
  const cues = [
    { startMs: 1000, endMs: 3500, text: "Uno & <dos>" },
    { startMs: 3723004.4, endMs: 3724000, text: "a --> b\n\nc" },
    { startMs: 5000, endMs: 5000, text: "nada" },
  ];

  it("writes SubRip", () => {
    expect(writeSubtitles(cues, "srt")).toBe("1\r\n00:00:01,000 --> 00:00:03,500\r\nUno & <dos>\r\n\r\n2\r\n01:02:03,004 --> 01:02:04,000\r\na → b\r\nc\r\n");
  });

  it("writes WebVTT", () => {
    expect(writeSubtitles(cues, "vtt")).toBe("WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nUno &amp; &lt;dos&gt;\n\n01:02:03.004 --> 01:02:04.000\na → b\nc\n");
  });

  it.each(["srt", "vtt"] as const)("reads back what it wrote (%s)", (format) => {
    const { cues: read } = parseSubtitles(SRT);
    expect(parseSubtitles(writeSubtitles(read, format)).cues).toEqual(read);
  });
});

describe("lines", () => {
  it("breaks a long phrase in two lines, after a comma near the middle", () => {
    expect(wrapCue("Una corta")).toBe("Una corta");
    expect(wrapCue("Cuando llegamos a la estación, el tren ya se había ido hacía rato")).toBe("Cuando llegamos a la estación,\nel tren ya se había ido hacía rato");
    expect(wrapCue("- Hola\n- Buenas")).toBe("- Hola\n- Buenas");
  });

  it("breaks between words in a language without spaces, and never inside one word", () => {
    const text = "今天的天气非常好所以我们决定一起去公园散步";
    const lines = wrapCue(text).split("\n");
    expect(lines).toHaveLength(2);
    expect(lines.join("")).toBe(text);
    expect(bestBreak("Donaudampfschifffahrtsgesellschaft")).toBeNull();
  });
});
