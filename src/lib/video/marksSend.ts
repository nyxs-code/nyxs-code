/**
 * The marks drawn over the video, from the stroke to the message: what is under each one is asked as soon as
 * it's drawn (the user is looking at that frame), and the pictures are taken when the message is sent.
 */
import { invoke } from "@/lib/ipc";
import { sentShape, type DrawnPicture, type SentMark, type VideoDrawing } from "./drawing";
import { selectionOf, type VideoSelection } from "./editorSelection";
import { boxOf, markSamples, markShape, tidyMark, type VideoMark } from "./marks";
import { barAside, getBackdrops, getMarks, markPlace, marksPlace, putMark, setBackdrop, setMarkClips, setMarksHidden, type HeldMark } from "./marksStore";
import { clipsUnder } from "./marksUnder";
import { getStage, toVideo } from "./stage";
import { getComposition } from "./timelineOps";
import type { Composition, Timeline } from "./timelineSchema";
import { getPlayhead, getTimelineState } from "./timelineStore";
import { boundsOf, currentLiveTarget, playerOf, type LivePlayer, type VideoTarget } from "./videoControl";

/** The longer side of a picture for the model, as the editor's other captures. */
const PICTURE_MAX = 1280;
/** And of the one in the message box, 32 px wide there. */
const BACKDROP_MAX = 192;
/** Marks on more moments than this go without their picture: each one takes the player there and back. */
const MOST_PICTURES = 3;

interface Open {
  place: string;
  timeline: Timeline;
  comp: Composition;
}

/** What is open and can be drawn on: never an old version being looked at, whose clips aren't the project's. */
function openNow(): Open | null {
  const { project, timeline, compositionId, viewing } = getTimelineState();
  const comp = timeline && compositionId ? getComposition(timeline, compositionId) : undefined;
  if (!project || !timeline || !comp || viewing) return null;
  return { place: markPlace(project.workspace, project.slug, comp.id), timeline, comp };
}

/** Marks whose clips are still being asked for. */
const asking = new Map<string, Promise<void>>();

/** A finished stroke: it's kept for the next message. False when it can't be (no video, or too many). */
export function drawMark(mark: VideoMark): boolean {
  const open = openNow();
  if (!open || !mark.points.length) return false;
  const tidy = tidyMark(mark, open.comp);
  if (!putMark(open.place, { ...tidy, clips: null })) return false;
  const asked: Promise<void> = lookAt(tidy, open).finally(() => {
    if (asking.get(mark.id) === asked) asking.delete(mark.id);
  });
  asking.set(mark.id, asked);
  void keepBackdrop(tidy.frame, open);
  return true;
}

/** A small picture of a frame when its first mark is on it. The bar steps aside for it, or it would be in it. */
async function keepBackdrop(frame: number, { place, comp }: Open): Promise<void> {
  if (getBackdrops().has(frame)) return;
  const back = barAside();
  try {
    const player = playerOf(currentLiveTarget());
    // Two frames of the screen: one draws it without the bar, the next has it on screen.
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const shot = await shoot(player, comp, [], BACKDROP_MAX);
    if (shot && marksPlace() === place && getPlayhead() === frame) setBackdrop(frame, { src: shot.dataUrl, width: shot.width, height: shot.height, view: shot.view });
  } catch {
    // Without a player there is no picture: the thumbnail has the marks alone.
  } finally {
    back();
  }
}

async function lookAt(mark: VideoMark, { timeline, comp }: Open): Promise<void> {
  const began = performance.now();
  const shape = markShape(mark, comp);
  const samples = markSamples(shape, comp);
  let player: LivePlayer;
  try {
    player = playerOf(currentLiveTarget());
  } catch {
    return;
  }
  const answer = await player.lookUnder([...samples.on, ...samples.near]);
  setMarkClips(mark.id, answer && clipsUnder(timeline, comp, answer, shape, samples));
  performance.measure("nyxs:marks-under", { start: began, detail: { answered: !!answer, clips: answer?.clips.length ?? 0 } });
}

/** The marks as a message has them. */
export function sentMarks(marks: readonly HeldMark[], comp: Composition): SentMark[] {
  return marks.map((m, i) => ({ n: i + 1, tool: m.tool, color: m.color, frame: m.frame, shape: sentShape(markShape(m, comp), boxOf), clips: m.clips }));
}

/** A message's selection with what is drawn on the open video; as it is when there is nothing drawn. */
export async function withDrawing(selection: VideoSelection | undefined): Promise<VideoSelection | undefined> {
  const open = openNow();
  const held = getMarks();
  if (!open || !held.length || marksPlace() !== open.place) return selection;
  await Promise.all(asking.values());
  const { project, selection: selected, inPoint, outPoint } = getTimelineState();
  const base = selection ?? selectionOf(open.timeline, open.comp, { slug: project?.slug ?? "", clipIds: selected.clipIds, playhead: getPlayhead(), inPoint, outPoint });
  // As they are now: their clips came in while this waited.
  const ids = new Set(held.map((m) => m.id));
  const marks = getMarks().filter((m) => ids.has(m.id));
  return marks.length ? { ...base, drawing: await drawingOf(marks, open.comp) } : base;
}

async function drawingOf(marks: readonly HeldMark[], comp: Composition): Promise<VideoDrawing> {
  return { width: comp.width, height: comp.height, marks: sentMarks(marks, comp), pictures: await picturesOf(marks, comp) };
}

/** A picture of each frame drawn on. What can't be taken is left out, never a reason not to send the message. */
async function picturesOf(marks: readonly HeldMark[], comp: Composition): Promise<DrawnPicture[]> {
  const began = performance.now();
  let target: VideoTarget;
  let player: LivePlayer;
  try {
    target = currentLiveTarget();
    player = playerOf(target);
  } catch {
    return [];
  }
  if (!player.state().ready) return [];
  if (player.state().playing) player.actions().pause();
  const back = target.playhead();
  const frames = [...new Set(marks.map((m) => m.frame))].sort((a, b) => Number(b === back) - Number(a === back) || a - b).slice(0, MOST_PICTURES);
  const out: DrawnPicture[] = [];
  setMarksHidden(true);
  try {
    await player.cleanOverlay(async () => {
      for (const frame of frames) {
        if (frame !== target.playhead()) await (await import("./tools/capture")).showFrame(target, player, comp, frame);
        const picture = await pictureOf(marks, frame, player, comp);
        if (picture) out.push(picture);
      }
    });
  } catch {
    // The player went away meanwhile: what there is goes.
  } finally {
    setMarksHidden(false);
    if (target.playhead() !== back) target.setPlayhead(back);
  }
  performance.measure("nyxs:marks-pictures", { start: began, detail: { pictures: out.length, marks: marks.length } });
  return out.sort((a, b) => a.frame - b.frame);
}

async function pictureOf(marks: readonly HeldMark[], frame: number, player: LivePlayer, comp: Composition): Promise<DrawnPicture | null> {
  const numbered = marks.map((m, i) => ({ m, n: i + 1 })).filter(({ m }) => m.frame === frame);
  const shot = await shoot(
    player,
    comp,
    numbered.map(({ m, n }) => ({ tool: m.tool, points: m.points.map((p) => [p.x, p.y]), color: m.color, ...(marks.length > 1 || m.tool === "number" ? { label: n } : {}) })),
    PICTURE_MAX,
  );
  return shot && { frame, ...shot, marks: numbered.map(({ n }) => n) };
}

/** The video as the player has it on screen, with these marks drawn on it. */
async function shoot(player: LivePlayer, comp: Composition, marks: object[], max: number): Promise<Pick<DrawnPicture, "width" | "height" | "dataUrl" | "view"> | null> {
  const page = boundsOf(player.iframe());
  const stage = getStage();
  if (!page || !stage) return null;
  // Of the video, what the panel shows: zoomed in, only a part of it.
  const left = Math.max(0, stage.left);
  const top = Math.max(0, stage.top);
  const right = Math.min(page.width, stage.left + stage.width);
  const bottom = Math.min(page.height, stage.top + stage.height);
  if (right - left < 2 || bottom - top < 2) return null;
  const from = toVideo({ x: left, y: top }, stage, comp);
  const to = toVideo({ x: right, y: bottom }, stage, comp);
  const view = { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y };
  const began = performance.now();
  const shot = await invoke<{ data: string; width: number; height: number; captureMs: number; drawMs: number }>("video_marks_picture", {
    area: { x: page.x + left, y: page.y + top, width: right - left, height: bottom - top },
    view,
    marks,
    max,
  }).catch(() => null);
  if (!shot) return null;
  performance.measure("nyxs:marks-picture", { start: began, detail: { max, captureMs: shot.captureMs, drawMs: shot.drawMs, bytes: shot.data.length } });
  return { width: shot.width, height: shot.height, dataUrl: `data:image/jpeg;base64,${shot.data}`, view };
}
