import { useSyncExternalStore } from "react";
import { MOST_MARKS, type MarkBox, type VideoMark } from "./marks";
import type { UnderClip } from "./marksUnder";

// What the user has drawn over the video and hasn't sent yet. It belongs to the message being written: it is
// never in the project, nor in its history. Apart from what looks under a mark and takes the picture
// (marksSend.ts), so the chat can ask without bringing the editor's engine along.

export interface HeldMark extends VideoMark {
  /** From the top one down; null until the player says, or when it can't. */
  clips: UnderClip[] | null;
}

/** A small picture of a frame that was drawn on, for the thumbnail in the message box. */
export interface Backdrop {
  src: string;
  width: number;
  height: number;
  /** The part of the composition it shows. */
  view: MarkBox;
}

interface State {
  /** The project and composition they were drawn on: on another one they mean nothing. */
  place: string | null;
  marks: readonly HeldMark[];
  /** By frame. */
  backdrops: ReadonlyMap<number, Backdrop>;
  /** The player's picture is being taken: whatever is over it stays out of sight meanwhile. */
  hidden: boolean;
  /** How many reasons there are for the drawing bar to step aside: a stroke, or its small picture. */
  aside: number;
}

const NONE: readonly HeldMark[] = [];
const NO_BACKDROPS: ReadonlyMap<number, Backdrop> = new Map();
const EMPTY: State = { place: null, marks: NONE, backdrops: NO_BACKDROPS, hidden: false, aside: 0 };
let state: State = EMPTY;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function set(patch: Partial<State>): void {
  state = { ...state, ...patch };
  for (const l of [...listeners]) l();
}

export const markPlace = (workspace: string, slug: string, compositionId: string): string => `${workspace}\n${slug}\n${compositionId}`;

export const getMarks = (): readonly HeldMark[] => state.marks;
export const marksPlace = (): string | null => state.place;

/** Adds one, or replaces the one with its id. Those of another place go. False when there are too many. */
export function putMark(place: string, mark: HeldMark): boolean {
  const same = state.place === place;
  const here = same ? state.marks : NONE;
  const at = here.findIndex((m) => m.id === mark.id);
  if (at < 0 && here.length >= MOST_MARKS) return false;
  set({ place, marks: at < 0 ? [...here, mark] : here.map((m, i) => (i === at ? mark : m)), ...(same ? {} : { backdrops: NO_BACKDROPS }) });
  return true;
}

/** The clips under a mark, once known; nothing when it has gone meanwhile. */
export function setMarkClips(id: string, clips: UnderClip[] | null): void {
  if (state.marks.some((m) => m.id === id)) set({ marks: state.marks.map((m) => (m.id === id ? { ...m, clips } : m)) });
}

export function removeMarks(ids: readonly string[]): void {
  const left = state.marks.filter((m) => !ids.includes(m.id));
  if (left.length !== state.marks.length) set(left.length ? { marks: left } : { marks: NONE, backdrops: NO_BACKDROPS });
}

/** Marks that went with a message nobody took: they are drawn again, before the ones made meanwhile. */
export function giveBackMarks(place: string, marks: readonly HeldMark[], backdrops: ReadonlyMap<number, Backdrop>): void {
  if (!marks.length || (state.marks.length && state.place !== place)) return;
  set({ place, marks: [...marks, ...state.marks].slice(0, MOST_MARKS), backdrops: new Map([...backdrops, ...state.backdrops]) });
}

export const removeLastMark = (): void => removeMarks(state.marks.slice(-1).map((m) => m.id));
export const clearMarks = (): void => removeMarks(state.marks.map((m) => m.id));

/** Those drawn on this composition. */
export const useMarks = (place: string): readonly HeldMark[] => useSyncExternalStore(subscribe, () => (state.place === place ? state.marks : NONE), () => NONE);

export const getBackdrops = (): ReadonlyMap<number, Backdrop> => state.backdrops;
export const useBackdrops = (): ReadonlyMap<number, Backdrop> => useSyncExternalStore(subscribe, getBackdrops, () => NO_BACKDROPS);

/** Kept only while there is a mark on that frame. */
export function setBackdrop(frame: number, backdrop: Backdrop): void {
  if (state.marks.some((m) => m.frame === frame)) set({ backdrops: new Map(state.backdrops).set(frame, backdrop) });
}

export const useMarksHidden = (): boolean => useSyncExternalStore(subscribe, () => state.hidden, () => false);
export const setMarksHidden = (hidden: boolean): void => {
  if (hidden !== state.hidden) set({ hidden });
};

/** The bar is over the video: it steps aside until what this returns is called, so it isn't in the way of a
 *  stroke nor in the picture of its frame. */
export function barAside(): () => void {
  set({ aside: state.aside + 1 });
  let back = false;
  return () => {
    if (back) return;
    back = true;
    set({ aside: Math.max(0, state.aside - 1) });
  };
}
export const useBarAside = (): boolean => useSyncExternalStore(subscribe, () => state.aside > 0 || state.hidden, () => false);

/** Test hook. */
export function resetMarksForTests(): void {
  state = EMPTY;
}
