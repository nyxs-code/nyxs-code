import type { MascotMood } from "@/lib/mascotMood";

/**
 * Avellana, the squirrel: 3D clips rendered beforehand into one sheet per mood, so a chat never
 * runs a 3D scene. The model, the poses and the script that renders them are in
 * `prototypes/avellana`; `node build.mjs --viewer && python pack.py` there writes these sheets again.
 */

export const AVELLANA_FPS = 24;
/** One frame, in the sheet's pixels, and how many go in each row. */
export const AVELLANA_CELL = { w: 192, h: 144, columns: 12 } as const;

/** `lead` frames play once, to take out what the mood holds; the rest repeat while it lasts.
 *  `still` is the frame that says the most, for Reduce motion. */
interface Clip { frames: number; lead: number; still: number }
const work = (still: number): Clip => ({ frames: 168, lead: 24, still });
const whole = (frames: number, still: number): Clip => ({ frames, lead: 0, still });

export const AVELLANA_CLIPS: Record<MascotMood, Clip> = {
  wave: whole(72, 30), intro: whole(144, 58), rest: whole(144, 0),
  celebrate: whole(72, 18), shy: whole(72, 32), sad: whole(144, 50), surprised: whole(144, 21),
  think: work(50), search: work(110), code: work(35), review: work(115), browser: work(110), plan: work(82),
  orchestrate: work(46), commit: work(74), compact: work(64), voice: work(38), video: work(35), waiting: work(26),
  sleep: work(58),
};

/** Which frame of the sheet to show `tick` frames after the mood started. */
export function avellanaFrame(mood: MascotMood, tick: number): number {
  const { frames, lead } = AVELLANA_CLIPS[mood];
  return tick < frames ? tick : lead + ((tick - lead) % (frames - lead));
}

const sheets = new Map<MascotMood, Promise<ImageBitmap>>();
/** Decoded sheets kept at hand. Each is several MB in memory, and a turn goes back and forth
 *  between a few moods. */
const KEEP = 3;

/** The mood's sheet, decoded. As a bitmap it is decoded off the page's thread: an `<img>` drawn on
 *  a canvas froze the page ~120 ms with each new mood, in the middle of a reply. */
export function avellanaSheet(mood: MascotMood): Promise<ImageBitmap> {
  let sheet = sheets.get(mood);
  sheets.delete(mood);
  if (!sheet) {
    sheet = fetch(`/mascot/avellana/${mood}.webp`).then(async (r) => {
      if (!r.ok) throw new Error(`mascot sheet ${r.status}`);
      return createImageBitmap(await r.blob());
    });
    // A failed load is tried again the next time the mood comes up.
    sheet.catch(() => sheets.delete(mood));
  }
  sheets.set(mood, sheet);
  for (const old of sheets.keys()) {
    if (sheets.size <= KEEP) break;
    sheets.delete(old);
  }
  return sheet;
}
