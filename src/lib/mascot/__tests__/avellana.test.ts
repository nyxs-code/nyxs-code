import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { MascotMood } from "@/lib/mascotMood";
import { AVELLANA_CELL, AVELLANA_CLIPS, avellanaFrame } from "@/lib/mascot/avellana";

const DIR = join(process.cwd(), "public", "mascot", "avellana");
const moods = Object.keys(AVELLANA_CLIPS) as MascotMood[];

/** Width and height from a WebP with alpha (its VP8X header). */
function size(file: string): [number, number] {
  const b = readFileSync(file);
  expect(b.toString("latin1", 12, 16)).toBe("VP8X");
  return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
}

describe("Avellana's sheets", () => {
  it("has one for every mood and none left over", () => {
    expect(readdirSync(DIR).sort()).toEqual(moods.map((m) => `${m}.webp`).sort());
  });

  it("each has the frames its clip plays", () => {
    const { w, h, columns } = AVELLANA_CELL;
    for (const mood of moods) {
      const { frames, still } = AVELLANA_CLIPS[mood];
      expect([mood, ...size(join(DIR, `${mood}.webp`))]).toEqual([mood, w * columns, (h * frames) / columns]);
      expect(still).toBeLessThan(frames);
    }
  });

  it("takes out what it holds once and then repeats without it", () => {
    expect(avellanaFrame("code", 0)).toBe(0);
    expect(avellanaFrame("code", 167)).toBe(167);
    expect(avellanaFrame("code", 168)).toBe(24);
    expect(avellanaFrame("code", 168 + 144)).toBe(24);
    expect(avellanaFrame("rest", 144)).toBe(0);
  });
});
