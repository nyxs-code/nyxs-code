// Putting clips between others: the ones after make room, the place they left closes, and what goes with
// a clip that moves goes with it. The drag on the timeline and the agent's `move_clips` both come here.

import { isMusic } from "@/components/video/timeline/geometry";
import { getComposition, inSync, splitClipParts, trackAccepts } from "./timelineOps";
import { clipEnd, type Clip, type Composition, type Timeline, type Track } from "./timelineSchema";

export interface Reordered {
  timeline: Timeline;
  /** The clips put in, in order, and where they are now. */
  clipIds: string[];
  trackId: string;
  from: number;
  to: number;
  /** What went along with the clips that moved. */
  followed: string[];
  /** What was over clips that went different ways and can't go with them all, or had no room: it stays. */
  stays: { id: string; name: string }[];
  /** Clips that lost their transition, as nothing comes before them now. */
  lostTransitions: string[];
}

export type ReorderProblem = "no-clips" | "locked" | "wrong-track";

const NEAR = 1;
/** Over this much of the track it belongs to all of it (a watermark, a bed of sound), not to a cut. */
const WHOLE = 0.9;

/** A stretch of a clip and how far it moves. */
interface Stretch {
  from: number;
  to: number;
  by: number;
}

/** A clip, or what is left of it after a cut, and how far it goes. */
interface Piece {
  clip: Clip;
  by: number;
}

const overlaps = (a: Clip, b: Clip) => a.from < clipEnd(b) && clipEnd(a) > b.from;
const speaks = (t: Track, c: Clip) => !t.muted && !t.hidden && (c.type === "video" || (c.type === "audio" && !isMusic(c))) && c.volume !== 0;

/** The clips of a track once `ids` aren't there and the place they left is closed. */
function closed(track: Track, ids: ReadonlySet<string>): { clip: Clip; from: number }[] {
  const gone = track.clips.filter((c) => ids.has(c.id));
  return track.clips
    .filter((c) => !ids.has(c.id))
    .map((clip) => ({ clip, from: clip.from - gone.reduce((sum, g) => (clipEnd(g) <= clip.from ? sum + g.durationInFrames : sum), 0) }));
}

/** The places where clips can go into a track: before each one and after the last. */
function slots(track: Track, ids: ReadonlySet<string>): { before: string | null; frame: number }[] {
  const rest = closed(track, ids);
  const last = rest[rest.length - 1];
  return [...rest.map((r) => ({ before: r.clip.id, frame: r.from })), { before: null, frame: last ? last.from + last.clip.durationInFrames : 0 }];
}

/** The place closest to where the clips are being held; `from` is their first frame. */
export function nearestSlot(track: Track, ids: ReadonlySet<string>, from: number): string | null {
  const far = (s: { frame: number }) => Math.abs(s.frame - from);
  return slots(track, ids).reduce((best, s) => (far(s) < far(best) ? s : best)).before;
}

/**
 * `clipIds` put together, in their order, before another clip of a track (`before`, or null for after its
 * last one). On their own track the gap they leave closes; coming from another one it stays, as when
 * they're moved to a free place. Only the clips between both places move.
 */
export function insertClips(tl: Timeline, compId: string, opts: { clipIds: readonly string[]; trackId: string; before: string | null }): Reordered | ReorderProblem {
  const comp = getComposition(tl, compId);
  const target = comp?.tracks.find((t) => t.id === opts.trackId);
  if (!comp || !target) return "no-clips";
  const wanted = new Set(opts.clipIds);
  const homes = comp.tracks.filter((t) => t.clips.some((c) => wanted.has(c.id)));
  const moving = homes.flatMap((t) => t.clips.filter((c) => wanted.has(c.id))).sort((a, b) => a.from - b.from);
  if (!moving.length || (opts.before !== null && (wanted.has(opts.before) || !target.clips.some((c) => c.id === opts.before)))) return "no-clips";
  if (target.locked || homes.some((t) => t.locked)) return "locked";
  if (!moving.every((c) => trackAccepts(target.kind, c.type))) return "wrong-track";

  const ids = new Set(moving.map((c) => c.id));
  const rest = closed(target, ids);
  const at = slots(target, ids).find((s) => s.before === opts.before)!.frame;
  const length = moving.reduce((sum, c) => sum + c.durationInFrames, 0);
  /** Where every clip that is placed goes: the ones put in, and the ones of the track. */
  const place = new Map<string, number>(rest.map((r) => [r.clip.id, r.from >= at ? r.from + length : r.from]));
  let next = at;
  for (const c of moving) {
    place.set(c.id, next);
    next += c.durationInFrames;
  }

  const away = new Set(moving.filter((c) => !target.clips.includes(c)).map((c) => c.id));
  const carried = carry(tl, comp, place, new Set([target.id, ...homes.map((t) => t.id)]), away);
  const lostTransitions: string[] = [];
  const tracks = comp.tracks.map((t): Track => {
    const clips = (carried.tracks.get(t.id) ?? t.clips).filter((c) => !ids.has(c.id)).map((c) => (place.has(c.id) && place.get(c.id) !== c.from ? { ...c, from: place.get(c.id)! } : c));
    if (t === target) clips.push(...moving.map((c) => (c.from === place.get(c.id) ? c : { ...c, from: place.get(c.id)! })));
    clips.sort((a, b) => a.from - b.from);
    const same = clips.length === t.clips.length && clips.every((c, i) => c === t.clips[i]);
    return same ? t : { ...t, clips: t === target || homes.includes(t) ? joined(t.clips, clips, lostTransitions) : clips };
  });
  const end = Math.max(1, ...tracks.flatMap((t) => t.clips.map(clipEnd)));
  const changed = tracks.some((t, i) => t !== comp.tracks[i]);
  const moved: Composition = { ...comp, tracks, durationInFrames: Math.max(comp.durationInFrames, end) };
  return {
    timeline: changed ? { ...tl, compositions: tl.compositions.map((c) => (c === comp ? moved : c)) } : tl,
    clipIds: moving.map((c) => c.id),
    trackId: target.id,
    from: at,
    to: at + length,
    followed: carried.followed,
    stays: carried.stays,
    lostTransitions,
  };
}

/** A transition comes from the clip before: with another one there it goes on, no longer than it, and where
 *  nothing is there any more it goes. Clips that keep their neighbour aren't touched. */
function joined(was: readonly Clip[], now: Clip[], lost: string[]): Clip[] {
  const before = (list: readonly Clip[], i: number) => (i > 0 && clipEnd(list[i - 1]) === list[i].from ? list[i - 1] : null);
  return now.map((c, i) => {
    if (!c.transitionIn) return c;
    const old = was.findIndex((x) => x.id === c.id);
    const had = old < 0 ? null : before(was, old);
    const has = before(now, i);
    if (has?.id === had?.id) return c;
    if (!has) {
      const { transitionIn: _gone, ...bare } = c;
      lost.push(c.id);
      return bare as Clip;
    }
    const durationInFrames = Math.min(c.transitionIn.durationInFrames, has.durationInFrames, c.durationInFrames);
    return durationInFrames === c.transitionIn.durationInFrames ? c : { ...c, transitionIn: { ...c.transitionIn, durationInFrames } };
  });
}

/**
 * The other tracks after the clips in `place` move. What goes with one:
 * - its own sound, detached: the same file at the same moment, cut where the clips were;
 * - the captions of what is heard in it, cut the same way, or of a voice that goes with it;
 * - the texts and pictures right over it, and the sounds under the track at the bottom.
 * Music stays, and so does a text, a picture or a voice that covers the whole track. The rest that can't
 * follow stays too, and is told.
 * `away`: the clips that go to another track.
 */
function carry(tl: Timeline, comp: Composition, place: ReadonlyMap<string, number>, own: ReadonlySet<string>, away: ReadonlySet<string>): { tracks: Map<string, Clip[]>; followed: string[]; stays: Reordered["stays"] } {
  const index = new Map(comp.tracks.flatMap((t, i) => t.clips.map((c) => [c.id, i] as const)));
  /** How each stretch of a clip moves; those that aren't here stay where they are. */
  const moves = new Map<string, Stretch[]>();
  for (const t of comp.tracks) for (const c of t.clips) if (place.has(c.id)) moves.set(c.id, [{ from: c.from, to: clipEnd(c), by: place.get(c.id)! - c.from }]);
  const stretches = (list: readonly Clip[], x: Clip) =>
    list
      .flatMap((c) => moves.get(c.id) ?? [{ from: c.from, to: clipEnd(c), by: 0 }])
      .filter((s) => s.from < clipEnd(x) && s.to > x.from)
      .sort((a, b) => a.from - b.from);
  const tracks = new Map<string, Clip[]>();
  const followed: string[] = [];
  const stays: Reordered["stays"] = [];
  if (![...moves.values()].flat().some((s) => s.by !== 0)) return { tracks, followed, stays };

  const owners = comp.tracks.filter((t) => own.has(t.id));
  const pictures = owners.filter((t) => t.kind === "video");
  const isVideo = (t: Track) => t.kind === "video" && !t.hidden;

  const name = (x: Clip) => {
    const text = x.type === "text" ? x.text.replace(/\s+/g, " ").slice(0, 40) : undefined;
    const asset = "assetId" in x ? tl.assets.find((a) => a.id === x.assetId)?.name : undefined;
    return x.name ?? text ?? asset ?? comp.tracks[index.get(x.id)!].name;
  };

  /** The clips of the moved tracks something over them belongs to. */
  const under = (x: Clip): Clip[] => {
    const i = index.get(x.id)!;
    const sync = comp.tracks.flatMap((t) => t.clips.filter((c) => c.id !== x.id && c.type === "video" && overlaps(c, x) && inSync(c, x)));
    if (x.type === "audio" && sync.length) return sync.filter((c) => moves.has(c.id));
    const covering = comp.tracks.filter((t, k) => isVideo(t) && (x.type === "audio" || k < i) && t.clips.some((c) => overlaps(c, x)));
    // A sound has no layer: it goes with the picture at the bottom. The rest, with the one right below.
    const base = x.type === "audio" ? covering[0] : covering[covering.length - 1];
    return base && pictures.includes(base) ? base.clips.filter((c) => overlaps(c, x)) : [];
  };

  /** Captions and a clip's own sound are tied to what moves, however long they are: one line of captions for
   *  the whole video is the usual thing. */
  const tied = (x: Clip) => x.type === "captions" || under(x).some((c) => inSync(c, x));

  /** Whether it spans the moved track nearly whole. */
  const covers = (x: Clip) =>
    owners.some((t) => {
      const [first, last] = [t.clips[0], t.clips[t.clips.length - 1]];
      if (!first || t.clips.length < 3) return false;
      const seen = Math.min(clipEnd(x), clipEnd(last)) - Math.max(x.from, first.from);
      return seen >= (clipEnd(last) - first.from) * WHOLE;
    });

  /** `x` cut where the clips it belongs to part ways, each piece with its own. */
  const cut = (x: Clip, list: readonly Stretch[]): Piece[] => {
    const out: Piece[] = [];
    let left = x;
    let mine = list[0].by;
    for (const s of list) {
      if (s.by === mine) continue;
      const parts = splitClipParts(left, s.from, comp.fps);
      if (parts) {
        out.push({ clip: parts[0], by: mine });
        left = parts[1];
      }
      mine = s.by;
    }
    out.push({ clip: left, by: mine });
    // A silence between words isn't a caption.
    return out.filter(({ clip: c }) => c.type !== "captions" || c.captions.length > 0 || !!c.second?.captions.length);
  };

  /** Where something goes: its pieces, itself when it doesn't move, or null when it can't follow. */
  const follow = (x: Clip, with_: readonly Clip[], cuttable: boolean): Piece[] | null => {
    const list = stretches(with_, x);
    if (list.every((s) => s.by === (list[0]?.by ?? 0))) return [{ clip: x, by: list[0]?.by ?? 0 }];
    if (cuttable) return cut(x, list);
    // Nearly inside one of them: what is past it by a frame is the rounding of a cut.
    const inside = list.find((s) => x.from >= s.from - NEAR && clipEnd(x) <= s.to + NEAR);
    return inside ? [{ clip: x, by: inside.by }] : null;
  };

  const settle = (kind: "sound" | "captions" | "picture", goes: (x: Clip) => Piece[] | null) => {
    comp.tracks.forEach((t) => {
      const now = tracks.get(t.id) ?? t.clips;
      const mine = now.filter((x) => !place.has(x.id) && index.has(x.id) && kindOf(x) === kind && !isMusic(x));
      const want = new Map(mine.map((x) => [x.id, goes(x)]));
      const touched = mine.filter((x) => want.get(x.id)?.every((p) => p.by === 0) !== true);
      if (!touched.length) return;
      const tell = (x: Clip) => {
        if (tied(x) || !covers(x)) stays.push({ id: x.id, name: name(x) });
      };
      if (t.locked) return touched.forEach(tell);
      const put = (p: Piece) => (p.by ? { ...p.clip, from: p.clip.from + p.by } : p.clip);
      const next = now.flatMap((x) => want.get(x.id)?.map(put) ?? [x]).sort((a, b) => a.from - b.from);
      // The clips of the moved tracks are placed after this one: they count where they will be.
      const spans = next.filter((x) => !away.has(x.id)).map((x) => [place.get(x.id) ?? x.from, (place.get(x.id) ?? x.from) + x.durationInFrames]).sort((a, b) => a[0] - b[0]);
      const fits = spans.every(([from], i) => from >= 0 && (i === 0 || spans[i - 1][1] <= from));
      for (const x of touched) {
        const pieces = want.get(x.id);
        if (!fits || !pieces) tell(x);
        else {
          followed.push(x.id);
          moves.set(x.id, pieces.map((p) => ({ from: p.clip.from, to: clipEnd(p.clip), by: p.by })));
        }
      }
      if (fits) tracks.set(t.id, next);
    });
  };

  settle("sound", (x) => {
    const with_ = under(x);
    return follow(x, with_, with_.every((c) => inSync(c, x)));
  });
  settle("captions", (x) => {
    // With what is heard while they're read. A voice over the pictures says them, not the clips below.
    const heard = comp.tracks.flatMap((t) => t.clips.filter((c) => overlaps(c, x) && speaks(t, c)));
    const voices = heard.filter((c) => c.type === "audio");
    const said = voices.length ? voices : heard;
    return follow(x, said.length ? said : under(x), true);
  });
  settle("picture", (x) => follow(x, under(x), false));
  return { tracks, followed, stays };
}

const kindOf = (c: Clip): "sound" | "captions" | "picture" => (c.type === "audio" ? "sound" : c.type === "captions" ? "captions" : "picture");
