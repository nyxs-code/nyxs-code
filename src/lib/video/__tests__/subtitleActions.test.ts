import { describe, expect, it } from "vitest";
import { captionTrack, putSubtitles, removeSecond, subtitleFileName, trackLanguage, trackPhrases, translateTrack } from "@/lib/video/subtitleActions";
import { detectSubtitleLanguage, subtitleLanguageCode, subtitleLanguageName } from "@/lib/video/subtitleLanguages";
import { cutRanges } from "@/lib/video/cutRanges";
import { emptyTimeline, validateTimeline, type Timeline } from "@/lib/video/timelineSchema";

const CUES = [1, 3, 5, 7].map((s, i) => ({ startMs: s * 1000, endMs: s * 1000 + 1500, text: `la frase número ${i + 1} de los que van` }));
const project = (): Timeline => putSubtitles(emptyTimeline({ width: 1920, height: 1080, fps: 30, durationInFrames: 300 }), "Main", CUES, { as: "new" }).timeline;
const comp = (t: Timeline) => t.compositions[0];
const asked = (p: string) => [...p.split("Subtitles:")[1].split("Said just after")[0].matchAll(/^(\d+)\| \(\d+\) (.*)$/gm)].map((m) => [m[1], m[2]]);
const ask = async (p: string) => asked(p).map(([n, text]) => `${n}| EN ${text}`).join("\n");

describe("a track's languages", () => {
  it("are handled in every clip a cut leaves", async () => {
    const cut = cutRanges(project(), "Main", [[75, 85]]).timeline;
    const track = captionTrack(comp(cut))!;
    expect(track.clips).toHaveLength(2);
    expect(trackLanguage(track)).toBe("es");
    const { apply, count } = await translateTrack({ comp: () => comp(cut), trackId: track.trackId, language: "en", ask });
    const done = apply(cut, "Main");
    expect(count).toBe(4);
    expect(validateTimeline(done).ok).toBe(true);
    const after = captionTrack(comp(done))!;
    expect(trackPhrases(after, 30).map((p) => p.second)).toEqual(CUES.map((c) => `EN ${c.text}`));
    expect(after.clips.every((c) => c.language === "es")).toBe(true);
    expect(captionTrack(comp(removeSecond(done, "Main", after.trackId)))!.clips.some((c) => c.second)).toBe(false);
  });

  it("follow what the user changes while the model works", async () => {
    let tl = project();
    const track = captionTrack(comp(tl))!;
    let rounds = 0;
    const { apply } = await translateTrack({
      comp: () => comp(tl),
      trackId: track.trackId,
      language: "en",
      ask: async (p) => {
        // The first phrase is corrected while the first answer is on its way.
        if (rounds++ === 0) tl = { ...tl, compositions: [{ ...comp(tl), tracks: comp(tl).tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (c.type === "captions" ? { ...c, captions: c.captions.map((w, i) => (i === 0 ? { ...w, text: "Aquella" } : w)) } : c)) })) }] };
        return ask(p);
      },
    });
    expect(rounds).toBe(2);
    expect(trackPhrases(captionTrack(comp(apply(tl, "Main")))!, 30)[0].second).toMatch(/^EN Aquella/);
  });

  it("name the file", () => {
    const track = captionTrack(comp(project()))!;
    expect(subtitleFileName("Viaje: día 1/2", track, "first", "srt")).toBe("Viaje día 1 2.es.srt");
    expect(subtitleFileName("...", track, "both", "vtt")).toBe("subtitles.es.vtt");
  });

  it("leave a title of the same track where it is when the captions are replaced", () => {
    const tl = project();
    const track = comp(tl).tracks.find((t) => t.clips.length)!;
    const style = { fontFamily: "Inter", fontSize: 60, fontWeight: 800, color: "#fff", align: "center" as const };
    track.clips = [{ ...track.clips[0], durationInFrames: 200 }, { id: "title", type: "text", from: 220, durationInFrames: 60, text: "Fin", style }];
    const { timeline } = putSubtitles(tl, "Main", CUES, { as: "replace", trackId: track.id });
    const all = comp(timeline).tracks.flatMap((t) => t.clips);
    expect(all.filter((c) => c.type === "captions")).toHaveLength(1);
    expect(all.find((c) => c.id === "title")).toMatchObject({ from: 220 });
    expect(validateTimeline(timeline).ok).toBe(true);
  });
});

describe("languages", () => {
  it("are known by code or name", () => {
    expect(["fr", "French", "PT-br", "portuguese", "zh", "sw"].map(subtitleLanguageCode)).toEqual(["fr", "fr", "pt-BR", "pt-BR", "zh-Hans", "sw"]);
    expect(["", "??", "Klingonese"].map(subtitleLanguageCode)).toEqual([null, null, null]);
    expect(subtitleLanguageName("en", "es-ES")).toBe("Inglés");
  });

  it("are told from the text", () => {
    expect(detectSubtitleLanguage("今日はとても天気がいいですね")).toBe("ja");
    expect(detectSubtitleLanguage("今天天气很好")).toBe("zh-Hans");
    expect(detectSubtitleLanguage("Привет, как у тебя дела")).toBe("ru");
    expect(detectSubtitleLanguage("Привіт, як твої справи, її немає")).toBe("uk");
    expect(detectSubtitleLanguage("we are going to the park and you can come with us")).toBe("en");
    expect(detectSubtitleLanguage("12 34")).toBeUndefined();
  });
});
