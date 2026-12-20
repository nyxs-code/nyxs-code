/**
 * Video templates: what of a video changes each time it's made again, the document a template keeps,
 * and the one a new video starts with once its places are filled. Pure: the files are
 * src-tauri/src/video/templates.rs, and `templateCreate.ts` puts both together.
 */
import { fitOf, replaceClips, slowToFill, type ReplaceNote } from "./replaceClip";
import { addAssetOnce, addClip, assetFramesInComp, clipEnd, getComposition, locateClip, shiftClipKeyframes } from "./timelineOps";
import { isKeyframed, newId, sceneModuleName, type Asset, type CaptionsClip, type Clip, type Composition, type ImageClip, type Timeline } from "./timelineSchema";

/** A place to fill in each video: one file, wherever the video plays it. */
export interface TemplateSlot {
  /** The asset's id in the template's document. */
  id: string;
  kind: "video" | "image" | "audio";
  /** What it was called in the video the template was made from. */
  name: string;
  /** The longest time one of its clips is on screen. */
  seconds: number;
  /** In how many clips it is. */
  clips: number;
}

/** A text to write in each video. */
export interface TemplateText {
  /** The clip's id, and for a scene's prop, `.` and its name. */
  key: string;
  text: string;
  /** Seconds it's on screen. */
  from: number;
  to: number;
}

export interface TemplateDraft {
  files: (TemplateSlot & { changes: boolean })[];
  texts: (TemplateText & { changes: boolean })[];
}

const round = (n: number) => Math.round(n * 10) / 10;
const clipsOf = (tl: Timeline) => tl.compositions.flatMap((comp) => comp.tracks.flatMap((track) => track.clips.map((clip) => ({ comp, track, clip }))));
const assetOf = (clip: Clip) => ("assetId" in clip ? clip.assetId : null);

/** A prop that holds words for the screen. A scene's other strings (colours, names of easings) aren't
 *  the user's to write, and nothing but their name tells them apart. */
const WORDS = /(text|title|subtitle|name|label|caption|heading|headline|role|quote|author|cta|message|word|line)s?$/i;

/** A picture over the video and small is a logo or a sticker: it goes in every video. */
function isLogo(clips: ReturnType<typeof clipsOf>): boolean {
  return clips.every(({ clip, track }) => {
    const scale = clip.transform?.scale;
    return track.kind === "overlay" || (scale !== undefined && !isKeyframed(scale) && scale <= 0.5);
  });
}

/** What could change in each video, with what usually does already marked: the footage and the
 *  texts. The music, the voice and the logo usually stay. */
export function templateDraft(tl: Timeline): TemplateDraft {
  const all = clipsOf(tl);
  const files: TemplateDraft["files"] = [];
  for (const asset of tl.assets) {
    if (asset.kind === "font") continue;
    const used = all.filter(({ clip }) => assetOf(clip) === asset.id);
    if (used.length === 0) continue;
    const seconds = round(Math.max(...used.map(({ clip, comp }) => clip.durationInFrames / comp.fps)));
    const changes = asset.kind === "video" || (asset.kind === "image" && !isLogo(used));
    files.push({ id: asset.id, kind: asset.kind, name: asset.name, seconds, clips: used.length, changes });
  }
  // In the order they come on screen, which is how the user will think of them.
  const first = (id: string) => Math.min(...all.filter(({ clip }) => assetOf(clip) === id).map(({ clip }) => clip.from));
  files.sort((a, b) => first(a.id) - first(b.id));
  const texts: TemplateDraft["texts"] = [];
  for (const { clip, comp } of all) {
    const at = { from: round(clip.from / comp.fps), to: round(clipEnd(clip) / comp.fps), changes: true };
    if (clip.type === "text" && clip.text.trim()) texts.push({ key: clip.id, text: clip.text, ...at });
    if (clip.type !== "scene") continue;
    for (const [prop, value] of Object.entries(clip.props ?? {})) {
      if (typeof value === "string" && value.trim() && WORDS.test(prop)) texts.push({ key: `${clip.id}.${prop}`, text: value, ...at });
    }
  }
  texts.sort((a, b) => a.from - b.from);
  return { files, texts };
}

/** Everything the backend needs to keep a template. */
export interface TemplateContent {
  timeline: Timeline;
  slots: TemplateSlot[];
  texts: TemplateText[];
  fixed: { src: string; name: string }[];
  /** Files of `scenes/` its clips play. */
  scenes: string[];
  /** A moment of each slot's file that the video shows, for its picture. */
  examples: { slot: string; assetId: string; secs: number }[];
}

/** Whether these words were said by a file that changes: they won't be the next video's. */
function saidBySlots(comp: Composition, captions: CaptionsClip, slots: ReadonlySet<string>): boolean {
  const heard = comp.tracks
    .filter((t) => !t.muted)
    .flatMap((t) => t.clips)
    .filter((c) => (c.type === "audio" || (c.type === "video" && c.volume !== 0)) && !c.id.startsWith("music-"))
    .filter((c) => c.from < clipEnd(captions) && clipEnd(c) > captions.from);
  return heard.some((c) => slots.has(assetOf(c)!)) && !heard.some((c) => c.type === "audio" && !slots.has(assetOf(c)!));
}

export function templateContent(tl: Timeline, slotIds: Iterable<string>, textKeys: Iterable<string>): TemplateContent {
  const marked = new Set(slotIds);
  const keys = new Set(textKeys);
  const draft = templateDraft(tl);
  const slots = draft.files.filter((f) => marked.has(f.id)).map(({ changes: _, ...slot }) => slot);
  const ids = new Set(slots.map((s) => s.id));
  const all = clipsOf(tl);
  const used = new Set(all.map(({ clip }) => assetOf(clip)));
  const assets = tl.assets.filter((a) => a.kind === "font" || used.has(a.id));
  const compositions = tl.compositions.map((comp) => ({
    ...comp,
    // Notes about the other video.
    comments: [],
    tracks: comp.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((clip) => {
        if (clip.type !== "captions" || !saidBySlots(comp, clip, ids)) return clip;
        const { second: _, language: __, ...look } = clip;
        return { ...look, captions: [] };
      }),
    })),
  }));
  return {
    timeline: { ...tl, assets, compositions },
    slots,
    texts: draft.texts.filter((t) => keys.has(t.key)).map(({ changes: _, ...text }) => text),
    fixed: assets.filter((a) => !ids.has(a.id) && !/^https?:/i.test(a.src)).map((a) => ({ src: a.src, name: a.name })),
    scenes: [...new Set(all.flatMap(({ clip }) => (clip.type === "scene" ? [`${sceneModuleName(clip.file)}.tsx`] : [])))].sort(),
    examples: slots
      .filter((s) => s.kind !== "audio")
      .map((s) => {
        const { clip, comp } = all.find((x) => assetOf(x.clip) === s.id)!;
        const start = clip.type === "video" ? clip.trimStart : 0;
        return { slot: s.id, assetId: s.id, secs: round((start + clip.durationInFrames / 3) / comp.fps) };
      }),
  };
}

/** How a file sits in its place. `slow`: it's shorter and plays slower; `hold`: even so it ends
 *  before, and its last picture stays (a sound just ends). */
export type FillState = "ok" | "slow" | "hold";

/** A clip whose file ends before its place does. */
export interface Held {
  compositionId: string;
  clipId: string;
  assetId: string;
  /** Second of the file whose picture stays. */
  secs: number;
  /** The length the clip's place has. */
  frames: number;
}

export interface FilledTemplate {
  timeline: Timeline;
  /** By slot id. */
  states: Record<string, FillState>;
  holds: Held[];
  /** Areas covered (a face, a number plate) on footage that is another now. */
  covers: number;
  /** Clips whose volume has to be measured on their new file, by composition. */
  leveled: { compositionId: string; clipId: string }[];
}

/**
 * The template's document with its places filled. A slot with no file loses its clips. `lost`: fixed
 * files the template no longer has, whose clips go too, so the video plays and exports without them.
 */
export function fillTemplate(doc: Timeline, fills: Readonly<Record<string, Asset | null>>, texts: Readonly<Record<string, string>> = {}, lost: readonly string[] = []): FilledTemplate {
  const states: Record<string, FillState> = {};
  const holds: Held[] = [];
  const leveled: FilledTemplate["leveled"] = [];
  let covers = 0;
  let tl: Timeline = { ...doc, assets: [...doc.assets, ...Object.values(fills).filter((a): a is Asset => !!a)] };
  for (const [slot, asset] of Object.entries(fills)) {
    if (!asset) continue;
    states[slot] = "ok";
    for (const { id: compId } of doc.compositions) {
      const comp = getComposition(tl, compId)!;
      const ids = comp.tracks.flatMap((t) => t.clips.filter((c) => assetOf(c) === slot).map((c) => c.id));
      // A locked track is how the other video was being edited, not something about this one.
      const r = replaceClips(unlocked(tl, compId), compId, ids, asset.id);
      tl = relocked(r.timeline, tl, compId);
      for (const note of r.notes) {
        covers += note.covers;
        if (note.leveled) leveled.push({ compositionId: compId, clipId: note.clipId });
        const left = settle(tl, compId, note);
        tl = left.timeline;
        if (left.state === "slow" && states[slot] === "ok") states[slot] = "slow";
        if (left.held) states[slot] = "hold";
        if (left.held && asset.kind === "video") holds.push({ compositionId: compId, clipId: note.clipId, assetId: asset.id, ...left.held });
      }
    }
  }
  const gone = new Set([...Object.keys(fills), ...doc.assets.filter((a) => lost.includes(a.src)).map((a) => a.id)]);
  return { timeline: write({ ...tl, assets: tl.assets.filter((a) => !gone.has(a.id)) }, gone, texts), states, holds, covers, leveled };
}

const mapTracks = (tl: Timeline, compId: string, fn: (t: Composition["tracks"][number], i: number) => Composition["tracks"][number]): Timeline => ({
  ...tl,
  compositions: tl.compositions.map((c) => (c.id === compId ? { ...c, tracks: c.tracks.map(fn) } : c)),
});
const unlocked = (tl: Timeline, compId: string) => mapTracks(tl, compId, (t) => (t.locked ? { ...t, locked: false } : t));
const relocked = (tl: Timeline, before: Timeline, compId: string) => {
  const was = getComposition(before, compId)!.tracks;
  return mapTracks(tl, compId, (t, i) => (was[i].locked ? { ...t, locked: true } : t));
};

/** Makes a clip fill the time it had: slower if that's enough, and else as slow as looks well with
 *  its last picture after it. */
function settle(tl: Timeline, compId: string, note: ReplaceNote): { timeline: Timeline; state: FillState; held?: { secs: number; frames: number } } {
  if (note.missingFrames <= 0) return { timeline: tl, state: "ok" };
  const open = unlocked(tl, compId);
  const filled = slowToFill(open, compId, note.clipId, note.wantedFrames);
  if (filled !== open) return { timeline: relocked(filled, tl, compId), state: "slow" };
  const comp = getComposition(open, compId)!;
  const clip = locateClip(comp, note.clipId)!.clip;
  if (clip.type !== "video") return { timeline: tl, state: "ok", held: { secs: 0, frames: note.wantedFrames } };
  const asset = tl.assets.find((a) => a.id === clip.assetId);
  const length = assetFramesInComp(asset, comp.fps);
  const most = clip.speedCurve ? clip.durationInFrames : Math.min(note.wantedFrames - 1, Math.floor((length - clip.trimStart) / 0.5));
  const slowed = most > clip.durationInFrames ? slowToFill(open, compId, note.clipId, most) : open;
  // A picture back from the end: the very last frame of some files can't be read.
  return { timeline: relocked(slowed, tl, compId), state: "ok", held: { secs: Math.max(0, (length - 2) / comp.fps), frames: note.wantedFrames } };
}

function write(tl: Timeline, gone: ReadonlySet<string>, texts: Readonly<Record<string, string>>): Timeline {
  return {
    ...tl,
    compositions: tl.compositions.map((comp) => ({
      ...comp,
      tracks: comp.tracks.map((track) => ({
        ...track,
        clips: track.clips
          .filter((c) => !gone.has(assetOf(c) ?? ""))
          .map((c) => {
            if (c.type === "text") return texts[c.id] === undefined ? c : { ...c, text: texts[c.id] };
            if (c.type !== "scene" || !c.props) return c;
            const written = Object.entries(c.props).filter(([prop]) => texts[`${c.id}.${prop}`] !== undefined);
            return written.length ? { ...c, props: { ...c.props, ...Object.fromEntries(written.map(([prop]) => [prop, texts[`${c.id}.${prop}`]])) } } : c;
          }),
      })),
    })),
  };
}

/** Keeps `still`, the last picture of the clip's file, on screen until the clip's place ends, with the
 *  look and the movement the clip goes on having. */
export function holdEnd(tl: Timeline, held: Held, still: Asset): Timeline {
  const comp = getComposition(tl, held.compositionId);
  const loc = comp && locateClip(comp, held.clipId);
  if (!comp || !loc || loc.clip.type !== "video") return tl;
  const { clip, track } = loc;
  const missing = held.frames - clip.durationInFrames;
  const next = track.clips[loc.clipIndex + 1];
  if (missing <= 0 || (next && next.from < clip.from + held.frames)) return tl;
  const { trimStart: _t, playbackRate: _r, speedCurve: _c, volume: _v, pan: _p, sound: _s, transitionIn: _i, ...look } = shiftClipKeyframes(clip, -clip.durationInFrames) as typeof clip;
  const image = { ...look, fit: fitOf(clip), id: newId("clip"), type: "image", assetId: still.id, from: clipEnd(clip), durationInFrames: missing } as ImageClip;
  // `addClip` folds the movement that was over into where it ended.
  const added = addClip(unlocked(addAssetOnce(tl, still), held.compositionId), held.compositionId, track.id, image);
  return relocked(added.timeline, tl, held.compositionId);
}
