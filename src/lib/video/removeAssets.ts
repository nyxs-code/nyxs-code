import type { Asset, Clip, Timeline } from "./timelineSchema";

/** What taking assets out of a project touches, in every composition. */
export interface AssetUses {
  /** Clips that play one of them: they go with it. */
  clipIds: string[];
  /** Texts and captions written in one of the fonts: they stay, drawn in the default font. */
  fontTexts: number;
}

export interface AssetRemoval extends AssetUses {
  timeline: Timeline;
  /** The assets that were there and left. */
  removed: Asset[];
}

/** The first family of a CSS font stack, without quotes. */
const firstFamily = (stack: string) => stack.split(",")[0].trim().replace(/^["']|["']$/g, "").toLowerCase();

function writtenIn(clip: Clip, fonts: Set<string>): boolean {
  if (!fonts.size || !("style" in clip)) return false;
  const family = (clip.style as { fontFamily?: unknown } | undefined)?.fontFamily;
  return typeof family === "string" && fonts.has(firstFamily(family));
}

export function assetUses(tl: Timeline, ids: Iterable<string>): AssetUses {
  const wanted = new Set(ids);
  const fonts = new Set(tl.assets.filter((a) => a.kind === "font" && wanted.has(a.id)).map((a) => a.name.toLowerCase()));
  const clipIds: string[] = [];
  let fontTexts = 0;
  for (const comp of tl.compositions)
    for (const track of comp.tracks)
      for (const clip of track.clips) {
        if ("assetId" in clip && wanted.has(clip.assetId)) clipIds.push(clip.id);
        else if (writtenIn(clip, fonts)) fontTexts++;
      }
  return { clipIds, fontTexts };
}

/**
 * Takes the assets out of the project with every clip that plays them, in all compositions and
 * also on locked tracks: a clip whose asset is gone wouldn't load. Files on disk are untouched,
 * so an undo brings everything back as it was.
 */
export function removeAssets(tl: Timeline, ids: Iterable<string>): AssetRemoval {
  const wanted = new Set(ids);
  const removed = tl.assets.filter((a) => wanted.has(a.id));
  if (!removed.length) return { timeline: tl, removed, clipIds: [], fontTexts: 0 };
  const gone = new Set(removed.map((a) => a.id));
  const uses = assetUses(tl, gone);
  const plays = (c: Clip) => "assetId" in c && gone.has(c.assetId);
  const compositions = uses.clipIds.length
    ? tl.compositions.map((comp) =>
        comp.tracks.some((t) => t.clips.some(plays))
          ? { ...comp, tracks: comp.tracks.map((t) => (t.clips.some(plays) ? { ...t, clips: t.clips.filter((c) => !plays(c)) } : t)) }
          : comp,
      )
    : tl.compositions;
  return { timeline: { ...tl, assets: tl.assets.filter((a) => !gone.has(a.id)), compositions }, removed, ...uses };
}
