import { useCallback, useSyncExternalStore } from "react";
import type { CloudLink } from "@/lib/chatStore";
import type { Crossing, Crossings } from "./crossings";

// Which sessions of this PC can't go on in it: the ones that went on in the cloud, and the ones on
// their way there. Every local turn asks here, so it stays small: the passages are in crossings.ts.

type Engine = Pick<Crossings, "of" | "subscribe">;

let engine: Engine | null = null;
/** Until what was left halfway last time is read, nobody knows which ones are on their way. */
let reading: Promise<unknown> | null = null;
let offEngine = () => {};
/** The ones about to leave: their turn is being stopped and their conversation read. */
const leaving = new Set<string>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const fn of [...listeners]) fn();
};

/** `ready`: settles once the engine knows what was under way. */
export function followCrossings(next: Engine | null, ready: Promise<unknown> | null): void {
  offEngine();
  engine = next;
  offEngine = next?.subscribe(tell) ?? (() => {});
  reading = ready;
  const read = () => {
    if (reading === ready) reading = null;
  };
  void ready?.then(read, read);
  tell();
}

/** Holds a session that is about to leave, until the returned function is called. */
export function holdSession(id: string): () => void {
  leaving.add(id);
  tell();
  return () => {
    leaving.delete(id);
    tell();
  };
}

export const isHeld = (id: string): boolean => leaving.has(id);

const onItsWay = (id: string) => leaving.has(id) || engine?.of(id)?.passage.kind === "out";

/** Whether the local session `id` can't have turns here. An answer at once but for the instant
 *  after Nyxs opens, so that a local turn never waits. */
export function isAway(id: string, link: CloudLink | undefined): boolean | Promise<boolean> {
  if (link?.to || onItsWay(id)) return true;
  return reading ? reading.then(() => onItsWay(id), () => false) : false;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The passage of a session, of this PC or the cloud, under way. */
export const useCrossing = (id: string): Crossing | undefined => useSyncExternalStore(subscribe, useCallback(() => engine?.of(id), [id]));
/** It is about to change sides: what comes first is being done. */
export const useHeld = (id: string): boolean => useSyncExternalStore(subscribe, useCallback(() => leaving.has(id), [id]));

/** Whether a local session can only be read: it goes on in the cloud, or is on its way. */
export function useLocalAway(id: string, link: CloudLink | undefined): boolean {
  const crossing = useCrossing(id);
  const held = useHeld(id);
  return !!link?.to || held || crossing?.passage.kind === "out";
}
