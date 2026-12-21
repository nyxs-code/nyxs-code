import { invoke } from "@/lib/ipc";
import { getCurrentUserId } from "@/lib/auth";
import * as edits from "./agentEdits";
import { VideoToolError, type EditResult } from "./agentEdits";
import { addAssetOnce, assetFramesInComp } from "./timelineOps";
import { newId, type Asset, type Clip, type Composition, type Timeline } from "./timelineSchema";

// Sound effects for the agent's `sfx` tool: what it asked for, as the fewest files to make
// (nyxs/sfx.mjs, from recordings of the user's sound library when it has them, see
// src-tauri/src/video/sfx_library.rs), and then each one placed so its hit lands on its frame, on as
// many SFX tracks as the overlaps need.

/** The effects nyxs/lib/sfxSynth.mjs makes (a test keeps the two lists equal). */
export const SFX_KINDS = [
  "hit", "thud", "punch", "boom", "cannon", "crash", "glass", "crack", "creak", "hammer", "chain", "whoosh", "whip", "riser", "pop", "boing",
  "slide_up", "slide_down", "splash", "plop", "bubbles", "water", "rain", "wind", "fire", "thunder", "footsteps", "running", "march", "gallop",
  "bell", "ding", "chime", "coin", "tick", "spark", "electric", "drum_roll", "fail", "laugh", "gasp", "cheer", "boo", "applause", "crowd",
  "steps_grass", "steps_gravel", "steps_wood", "steps_snow", "steps_water", "door_open", "door_close", "knock", "paper", "typewriter", "camera", "car", "horn", "train",
  "cloth", "breath", "surprise", "suspense", "birds", "crickets", "sea", "leaves", "bark", "meow", "purr", "quack", "cluck", "crow", "peep", "honk", "hoot", "squawk", "tweet",
] as const;
export type SfxKind = (typeof SFX_KINDS)[number];

/** Effects only made by code (src-tauri/src/video/foley.rs): no recording, key or credits. */
export const GENERATED_KINDS = ["click", "step"] as const;
/** What foley.rs can make; `thud`, `whoosh` and `chime` are made by code when a cue asks `generated`. */
export const FOLEY_KINDS = ["click", "step", "thud", "whoosh", "chime"] as const;
export type FoleyKind = (typeof FOLEY_KINDS)[number];
export type CueKind = SfxKind | (typeof GENERATED_KINDS)[number];
/** The grounds a generated step can land on. */
export const SURFACES = ["grass", "gravel", "wood", "snow", "water", "tile"] as const;
export type Surface = (typeof SURFACES)[number];

const MAX_CUES = 80;
const MAX_DESCRIBE = 200;
/** Takes of the same effect before it repeats: two equal hits in a row sound like a machine. */
const TAKES = 3;
const TRACK_NAME = "SFX";

export interface SfxCue {
  kind: CueKind;
  frame: number;
  volume: number;
  /** The sound it plays: cues with the same key share a file. */
  key: string;
}

export interface SfxSound {
  key: string;
  kind: CueKind;
  secs?: number;
  pitch: number;
  seed: number;
  /** The agent's own words for the sound, recorded once for them (the kind still sets its level). */
  describe?: string;
  /** Made by code (foley.rs) rather than played from a recording. */
  generated?: boolean;
  /** A generated step's ground. */
  surface?: Surface;
}

export interface SfxResult {
  sounds: (SfxSound & { hitSecs: number; durationSecs: number; lufs: number; asset: Asset; source?: "recording" | "synthesized" | "generated" })[];
  elapsedMs: number;
  /** Recordings that couldn't be made: those sounds were synthesized. */
  warnings?: string[];
}

export interface LibraryTake {
  id: string;
  kind: SfxKind;
  describe?: string;
  prompt: string;
  file: string;
  secs: number;
  made: number;
}

export type SoundLibraryRequest = { action: "list" } | { action: "make"; kinds?: string[]; more?: boolean } | { action: "remove"; ids: string[] };

export interface LoudnessResult {
  path: string;
  before: { lufs: number; peakDb: number };
  after?: { lufs: number; peakDb: number };
  targetLufs?: number;
  durationSecs: number;
}

export const sfx = (workspace: string, slug: string, sounds: SfxSound[], jobId?: string) =>
  invoke<SfxResult>("video_sfx", { workspace, slug, request: { sounds }, userId: getCurrentUserId(), jobId: jobId ?? null });

/** A walk made by foley.rs: one file whose steps land on their frames once it starts on `startFrame`. */
export interface MadeWalk {
  name: string;
  startFrame: number;
  steps: number;
  surfaces: Surface[];
  durationSecs: number;
  lufs: number;
  asset: Asset;
  /** Made by code, cut out of the user's recordings, or both (a ground without a take). */
  source?: "generated" | "recording" | "mixed";
}

export interface FootstepsResult {
  walks: MadeWalk[];
  scenes: number;
  /** What couldn't be as asked: a ground with no recorded take, made by code instead. */
  warnings?: string[];
  synthMs?: number;
  elapsedMs: number;
}

/** Where a ground is, for automatic steps: a stretch of frames, an area of the world (x and z of two
 *  corners) or one cast member. The last that fits a step wins. */
export interface StepZone {
  surface: Surface;
  frames?: [number, number];
  area?: [[number, number], [number, number]];
  who?: string;
}

export interface FootstepsRequest {
  compositionId?: string;
  surface?: Surface;
  zones?: StepZone[];
  /** Only these cast members. */
  who?: string[];
  /** The same room for every step; by default indoors (wood, tile) and not in the open. */
  room?: boolean;
  /** false: each step is cut out of the user's recorded take of its ground (sound library), at the same frames. */
  generated?: boolean;
}

/** Generated one-shots (and walks given step by step), made in Rust with nothing recorded. */
export const foley = (workspace: string, slug: string, request: { fps: number; sounds?: { key: string; kind: FoleyKind; seed: number; pitch: number; secs?: number; surface?: Surface }[]; surface?: Surface; room?: boolean; walks?: { name?: string; steps: { frame: number; surface?: Surface; weight?: number; pan?: number; gain?: number }[] }[] }) =>
  invoke<{ sounds: SfxResult["sounds"]; walks: MadeWalk[]; elapsedMs: number }>("video_foley", { workspace, slug, request });

/** A step for every landing of the cast of the composition's directed scenes, read from the scenes. */
export const footsteps = (workspace: string, slug: string, request: FootstepsRequest, jobId?: string) =>
  invoke<FootstepsResult>("video_footsteps", { workspace, slug, request, jobId: jobId ?? null });

/** The sounds of a call, each made its way: recordings (or their synthesis) by `video_sfx`, generated
 *  ones by `video_foley`. One result, in the shape `placeCues` takes. */
export async function makeSounds(workspace: string, slug: string, sounds: SfxSound[], fps: number, jobId?: string): Promise<SfxResult> {
  const made = sounds.filter((s) => s.generated);
  const recorded = sounds.filter((s) => !s.generated);
  const [a, b] = await Promise.all([
    recorded.length ? sfx(workspace, slug, recorded, jobId) : Promise.resolve<SfxResult>({ sounds: [], elapsedMs: 0 }),
    made.length
      ? foley(workspace, slug, { fps, sounds: made.map((s) => ({ key: s.key, kind: s.kind as FoleyKind, seed: s.seed, pitch: s.pitch, ...(s.secs === undefined ? {} : { secs: s.secs }), ...(s.surface ? { surface: s.surface } : {}) })) })
      : Promise.resolve({ sounds: [], walks: [], elapsedMs: 0 }),
  ]);
  const generated = new Map(made.map((s) => [s.key, s]));
  return {
    sounds: [...a.sounds, ...b.sounds.map((r) => ({ ...generated.get(r.key)!, ...r, kind: generated.get(r.key)!.kind }))],
    elapsedMs: Math.max(a.elapsedMs, b.elapsedMs),
    ...(a.warnings?.length ? { warnings: a.warnings } : {}),
  };
}

/** The user's sound library, shared by every project. */
export const soundLibrary = (request: SoundLibraryRequest) =>
  invoke<{ dir: string; takes?: LibraryTake[]; missing?: SfxKind[]; made?: string[]; failed?: string[]; removed?: string[] }>("video_sound_library", { request, userId: getCurrentUserId() });

export const loudness = (workspace: string, slug: string, request: { file: string; targetLufs?: number; measureOnly?: boolean }, jobId?: string) =>
  invoke<LoudnessResult>("video_loudness", { workspace, slug, request, jobId: jobId ?? null });

function numberIn(value: unknown, name: string, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new VideoToolError(`${name} must be between ${min} and ${max}, got ${JSON.stringify(value)}.`);
  return n;
}

/** The cues of a call and the different sounds they need. */
export function readCues(raw: unknown, comp: Composition): { cues: SfxCue[]; sounds: SfxSound[] } {
  if (!Array.isArray(raw) || raw.length === 0) throw new VideoToolError("Pass sounds: [{kind, frame}].");
  if (raw.length > MAX_CUES) throw new VideoToolError(`At most ${MAX_CUES} sounds per call, got ${raw.length}.`);
  const sounds = new Map<string, SfxSound>();
  const used = new Map<string, number>();
  const cues = raw.map((item, i): SfxCue => {
    const at = `sounds[${i}]`;
    const c = (item ?? {}) as Record<string, unknown>;
    const kind = String(c.kind ?? "") as CueKind;
    const onlyMade = (GENERATED_KINDS as readonly string[]).includes(kind);
    if (!SFX_KINDS.includes(kind as SfxKind) && !onlyMade) throw new VideoToolError(`${at}.kind must be one of ${[...SFX_KINDS, ...GENERATED_KINDS].join(", ")}, got ${JSON.stringify(c.kind)}.`);
    const generated = onlyMade || c.generated === true;
    if (generated && !(FOLEY_KINDS as readonly string[]).includes(kind)) throw new VideoToolError(`${at}: only ${FOLEY_KINDS.join(", ")} can be generated, got ${JSON.stringify(kind)}.`);
    const surface = c.surface === undefined ? undefined : (String(c.surface) as Surface);
    if (surface !== undefined && !SURFACES.includes(surface)) throw new VideoToolError(`${at}.surface must be one of ${SURFACES.join(", ")}, got ${JSON.stringify(c.surface)}.`);
    if (generated && c.describe !== undefined) throw new VideoToolError(`${at}: describe is for recordings; a generated sound has no words.`);
    const frame = c.frame !== undefined ? Math.round(Number(c.frame)) : c.at_seconds !== undefined ? Math.round(Number(c.at_seconds) * comp.fps) : NaN;
    if (!Number.isFinite(frame) || frame < 0 || frame >= comp.durationInFrames) {
      throw new VideoToolError(`${at} needs frame (or at_seconds) inside the composition, 0 to ${comp.durationInFrames - 1}, got ${JSON.stringify(c.frame ?? c.at_seconds)}.`);
    }
    const secs = c.seconds === undefined ? undefined : numberIn(c.seconds, `${at}.seconds`, 0.1, 60);
    const pitch = c.pitch === undefined ? 1 : numberIn(c.pitch, `${at}.pitch`, 0.25, 4);
    const volume = c.volume === undefined ? 1 : numberIn(c.volume, `${at}.volume`, 0, 2);
    const describe = c.describe === undefined ? "" : String(c.describe).trim().replace(/\s+/g, " ");
    if (describe.length > MAX_DESCRIBE) throw new VideoToolError(`${at}.describe must be at most ${MAX_DESCRIBE} characters.`);
    const family = `${kind}|${secs ?? ""}|${pitch}|${describe}${generated ? `|gen|${surface ?? ""}` : ""}`;
    const nth = used.get(family) ?? 0;
    used.set(family, nth + 1);
    const seed = c.seed === undefined ? (nth % TAKES) + 1 : Math.round(numberIn(c.seed, `${at}.seed`, 0, 1e9));
    const key = `${family}|${seed}`;
    if (!sounds.has(key)) sounds.set(key, { key, kind, pitch, seed, ...(secs === undefined ? {} : { secs }), ...(describe ? { describe } : {}), ...(generated ? { generated: true } : {}), ...(surface ? { surface } : {}) });
    return { kind, frame, volume, key };
  });
  return { cues, sounds: [...sounds.values()] };
}

type Span = { from: number; end: number };
const overlaps = (a: Span, b: Span) => a.from < b.end && b.from < a.end;
const isSfxTrack = (name: string) => name === TRACK_NAME || name.startsWith(`${TRACK_NAME} `);

/** Adds the cues to the timeline. With `replace`, the effects this tool placed before go first. */
export function placeCues(tl: Timeline, compId: string, cues: SfxCue[], result: SfxResult, replace: boolean, playhead: number): EditResult {
  let doc: Timeline = tl;
  for (const s of result.sounds) doc = addAssetOnce(doc, s.asset);
  const before = edits.requireComp(doc, compId);
  const old = replace ? before.tracks.filter((t) => isSfxTrack(t.name) && !t.locked).flatMap((t) => t.clips.filter((c) => c.id.startsWith("sfx-")).map((c) => c.id)) : [];
  if (old.length) doc = edits.deleteClips(doc, compId, { clip_ids: old }).timeline;
  const comp = edits.requireComp(doc, compId);
  const byKey = new Map(result.sounds.map((s) => [s.key, s]));
  const lanes = comp.tracks
    .filter((t) => t.kind === "audio" && isSfxTrack(t.name) && !t.locked)
    .map((t) => ({ id: t.id, name: t.name, isNew: false, busy: t.clips.map((c): Span => ({ from: c.from, end: c.from + c.durationInFrames })), clips: [] as Record<string, unknown>[] }));
  const placed: string[] = [];
  for (const cue of [...cues].sort((a, b) => a.frame - b.frame)) {
    const sound = byKey.get(cue.key);
    if (!sound) throw new VideoToolError(`The sound "${cue.kind}" wasn't made.`);
    const start = cue.frame - Math.round(sound.hitSecs * comp.fps);
    const trimStart = Math.max(0, -start);
    const from = Math.max(0, start);
    const whole = Math.min(assetFramesInComp(sound.asset, comp.fps), Math.ceil(sound.durationSecs * comp.fps));
    const durationInFrames = Math.max(1, Math.min(whole - trimStart, comp.durationInFrames - from));
    const span = { from, end: from + durationInFrames };
    let lane = lanes.find((l) => !l.busy.some((b) => overlaps(b, span)));
    if (!lane) {
      const n = lanes.length + 1;
      lane = { id: newId("track"), name: n === 1 ? TRACK_NAME : `${TRACK_NAME} ${n}`, isNew: true, busy: [], clips: [] };
      lanes.push(lane);
    }
    lane.busy.push(span);
    const id = newId("sfx");
    const clip: Partial<Clip> & Record<string, unknown> = { id, type: "audio", name: cue.kind, assetId: sound.asset.id, from, durationInFrames, trimStart, volume: cue.volume };
    lane.clips.push(clip);
    placed.push(`${cue.kind} @${cue.frame} (${id})`);
  }
  const r = edits.applyEdits(
    doc,
    compId,
    { tracks: lanes.filter((l) => l.clips.length).map((l) => ({ id: l.id, ...(l.isNew ? { name: l.name, kind: "audio" } : {}), clips: l.clips })) },
    playhead,
  );
  const tracks = lanes.filter((l) => l.clips.length).map((l) => `${l.name} (${l.id})`);
  return {
    ...r,
    message: `${old.length ? `Replaced ${old.length} effects. ` : ""}Placed ${placed.length} sounds from ${result.sounds.length} files on ${tracks.join(", ")}: ${placed.join(", ")}.${
      result.warnings?.length ? ` Not recorded, synthesized instead: ${result.warnings.join("; ")}.` : ""
    }`,
  };
}

const STEPS_TRACK = "Steps";
const isStepsTrack = (name: string) => name === STEPS_TRACK || name.startsWith(`${STEPS_TRACK} `);
/** The clips automatic steps put: a new run takes the old ones out first. */
const STEP_CLIP = "steps-";

/** Puts each walk on a "Steps" track at its frame, replacing the automatic steps placed before. */
export function placeSteps(tl: Timeline, compId: string, result: FootstepsResult, playhead: number, volume = 1): EditResult {
  let doc: Timeline = tl;
  for (const w of result.walks) doc = addAssetOnce(doc, w.asset);
  const before = edits.requireComp(doc, compId);
  const old = before.tracks.filter((t) => isStepsTrack(t.name) && !t.locked).flatMap((t) => t.clips.filter((c) => c.id.startsWith(STEP_CLIP)).map((c) => c.id));
  if (old.length) doc = edits.deleteClips(doc, compId, { clip_ids: old }).timeline;
  const comp = edits.requireComp(doc, compId);
  const lanes = comp.tracks
    .filter((t) => t.kind === "audio" && isStepsTrack(t.name) && !t.locked)
    .map((t) => ({ id: t.id, name: t.name, isNew: false, busy: t.clips.map((c): Span => ({ from: c.from, end: c.from + c.durationInFrames })), clips: [] as Record<string, unknown>[] }));
  const placed: string[] = [];
  for (const w of [...result.walks].sort((a, b) => a.startFrame - b.startFrame)) {
    const from = Math.max(0, w.startFrame);
    const whole = Math.min(assetFramesInComp(w.asset, comp.fps), Math.ceil(w.durationSecs * comp.fps));
    const durationInFrames = Math.max(1, Math.min(whole, comp.durationInFrames - from));
    if (from >= comp.durationInFrames) continue;
    const span = { from, end: from + durationInFrames };
    let lane = lanes.find((l) => !l.busy.some((b) => overlaps(b, span)));
    if (!lane) {
      const n = lanes.length + 1;
      lane = { id: newId("track"), name: n === 1 ? STEPS_TRACK : `${STEPS_TRACK} ${n}`, isNew: true, busy: [], clips: [] };
      lanes.push(lane);
    }
    lane.busy.push(span);
    const id = newId("steps");
    lane.clips.push({ id, type: "audio", name: w.name ? `Steps ${w.name}` : "Steps", assetId: w.asset.id, from, durationInFrames, trimStart: 0, volume });
    placed.push(`${w.name || "walk"} ${w.steps} ${w.source === "recording" ? "recorded" : w.source === "mixed" ? "recorded and generated" : "generated"} steps on ${w.surfaces.join("/")} @${from} (${id})`);
  }
  const filled = lanes.filter((l) => l.clips.length);
  // With no one walking there is only the old steps to take out.
  const r: EditResult = filled.length
    ? edits.applyEdits(doc, compId, { tracks: filled.map((l) => ({ id: l.id, ...(l.isNew ? { name: l.name, kind: "audio" } : {}), clips: l.clips })) }, playhead)
    : { timeline: doc, message: "" };
  const total = result.walks.reduce((n, w) => n + w.steps, 0);
  return {
    ...r,
    message: placed.length
      ? `${old.length ? `Replaced ${old.length} step clips. ` : ""}Placed ${total} steps of ${placed.length} walks from ${result.scenes} scenes: ${placed.join(", ")}.${result.warnings?.length ? ` ${result.warnings.join(" ")}` : ""}`
      : `${old.length ? `Removed ${old.length} step clips. ` : ""}No one walks in the ${result.scenes} 3D scenes of this composition: nothing to step. Steps put down by hand (plantL/plantR) aren't read; give them with sfx sounds of kind "step".`,
  };
}

function surfaceIn(value: unknown, name: string): Surface {
  const s = String(value) as Surface;
  if (!SURFACES.includes(s)) throw new VideoToolError(`${name} must be one of ${SURFACES.join(", ")}, got ${JSON.stringify(value)}.`);
  return s;
}

const numbers = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(Number(x)));

/** What `auto_steps` asks for, checked (`true` takes every default); null when it wasn't asked. */
export function readAutoSteps(raw: unknown): { request: FootstepsRequest; volume: number } | null {
  if (raw === undefined || raw === null || raw === false) return null;
  if (raw !== true && (typeof raw !== "object" || Array.isArray(raw))) throw new VideoToolError("auto_steps must be an object, like {surface: \"wood\"}.");
  const o = (raw === true ? {} : raw) as Record<string, unknown>;
  const request: FootstepsRequest = {};
  if (o.surface !== undefined) request.surface = surfaceIn(o.surface, "auto_steps.surface");
  if (o.zones !== undefined) {
    if (!Array.isArray(o.zones)) throw new VideoToolError("auto_steps.zones must be a list.");
    request.zones = o.zones.map((item, i): StepZone => {
      const z = (item ?? {}) as Record<string, unknown>;
      const at = `auto_steps.zones[${i}]`;
      const zone: StepZone = { surface: surfaceIn(z.surface, `${at}.surface`) };
      if (z.frames !== undefined) {
        if (!numbers(z.frames, 2)) throw new VideoToolError(`${at}.frames must be [from, to].`);
        zone.frames = (z.frames as unknown[]).map(Number) as [number, number];
      }
      if (z.area !== undefined) {
        if (!Array.isArray(z.area) || z.area.length !== 2 || !z.area.every((p) => numbers(p, 2))) throw new VideoToolError(`${at}.area must be [[x, z], [x, z]], two corners in metres.`);
        zone.area = (z.area as unknown[][]).map((p) => p.map(Number)) as [[number, number], [number, number]];
      }
      if (z.who !== undefined) zone.who = String(z.who);
      if (zone.frames === undefined && zone.area === undefined && zone.who === undefined) throw new VideoToolError(`${at} needs frames, area or who: say where its ground is.`);
      return zone;
    });
  }
  if (o.who !== undefined) {
    if (!Array.isArray(o.who)) throw new VideoToolError("auto_steps.who must be a list of cast names.");
    request.who = o.who.map(String);
  }
  if (o.room !== undefined) request.room = o.room === true;
  if (o.generated !== undefined) request.generated = o.generated !== false;
  const volume = o.volume === undefined ? 1 : numberIn(o.volume, "auto_steps.volume", 0, 2);
  return { request, volume };
}
