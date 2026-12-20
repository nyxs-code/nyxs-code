import { staticFile } from "remotion";
import { soundKey, soundSpan, type Asset, type AudioClip, type VideoClip } from "./schema";

/** URL for an asset: http(s) URLs pass through, anything else is a file in public/. */
export function assetUrl(asset: Pick<Asset, "src">): string {
  return /^https?:\/\//i.test(asset.src) ? asset.src : staticFile(asset.src);
}

/** The small versions of heavy footage the player has, by asset id. Never set when rendering. */
let lightCopies: Record<string, string> = {};

export function setLightCopies(map: Record<string, string> | undefined | null) {
  lightCopies = map ?? {};
}

/** What the player plays for an asset: its light copy when there is one. */
export function playerUrl(asset: Pick<Asset, "id" | "src">): string {
  return lightCopies[asset.id] ?? assetUrl(asset);
}

/** The sounds the app made for the clips, by asset id and `soundKey`, with the seconds of the file each
 *  one has. Their times are the file's own. A `url` without a protocol is a file in public/. */
export type SoundSources = Record<string, Record<string, { url: string; spans: [number, number][] }>>;

let soundSources: SoundSources = {};
/** A clip played as it came, to compare. */
let originalClip: string | null = null;

export function setSoundSources(map: SoundSources | undefined | null, original?: string | null) {
  soundSources = map ?? {};
  originalClip = original ?? null;
}

/** The asset's sound is in a format that can't be read: it goes out without any. Asked for it, a render
 *  would fail whole. */
export const isSilent = (asset: Pick<Asset, "id">): boolean => soundSources[asset.id]?.silent !== undefined;

/** The sound a clip plays instead of its file's; undefined while the app hasn't made it. */
export function soundUrl(clip: VideoClip | AudioClip, fps: number): string | undefined {
  const key = soundKey(clip);
  const source = key && clip.id !== originalClip ? soundSources[clip.assetId]?.[key] : undefined;
  if (!source) return undefined;
  const [from, to] = soundSpan(clip, fps);
  if (!source.spans.some(([a, b]) => a <= from && b >= to - 1e-6)) return undefined;
  return /^[a-z][a-z\d+.-]*:/i.test(source.url) ? source.url : staticFile(source.url);
}

export function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
