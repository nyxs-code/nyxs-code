import { useSyncExternalStore } from "react";
import { OTHER_APP_CLOSED, otherAppState, type OtherApp } from "@/lib/otherApp";

/** What would cut the work in progress: closing the app, or the restart of an update. */
export type GuardKind = "quit" | "update";

export interface WorkGuardState {
  /** Sessions with a turn (or a compaction) in progress. */
  busy: number;
  /** Videos being exported or recorded (Nyxs Video). */
  jobs: number;
  /** The other app, as last seen: an update closes it too. Only looked at for one. */
  other: OtherApp;
  /** The question on screen: go ahead now, wait for the work, or don't. */
  asking: GuardKind | null;
  /** Chosen to wait: it goes ahead by itself once nothing is in progress. */
  waiting: GuardKind | null;
}

/** How often the other app is looked at while an update waits for it. */
const LOOK_AGAIN_MS = 3000;

const INITIAL: WorkGuardState = { busy: 0, jobs: 0, other: OTHER_APP_CLOSED, asking: null, waiting: null };
let state: WorkGuardState = INITIAL;
const listeners = new Set<() => void>();
interface Guarded {
  go: () => void;
  cancelled: () => void;
}
const NOTHING: Guarded = { go: () => {}, cancelled: () => {} };
const actions: Record<GuardKind, Guarded> = { quit: NOTHING, update: NOTHING };
let looking: ReturnType<typeof setInterval> | null = null;
/** The user chose to update once everything is free: what starts while it downloads is waited for too,
 *  without asking again. */
let updateWhenFree = false;

/** What an update would cut outside this window: the other app's work, or runs without one. */
const cutsOthers = (other: OtherApp) => other.working || !!other.runs;

function patch(p: Partial<WorkGuardState>) {
  state = { ...state, ...p };
  // Only an update waits for the other app, and only until it stops waiting.
  const look = state.waiting === "update";
  if (look && !looking) looking = setInterval(() => void lookAgain(), LOOK_AGAIN_MS);
  else if (!look && looking) {
    clearInterval(looking);
    looking = null;
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

function run(kind: GuardKind) {
  try {
    actions[kind].go();
  } catch (e) {
    console.warn(`the ${kind} after the work ended failed`, e);
  }
}

/** Nothing in the way any more: what was waiting goes ahead. */
function goIfFree(): void {
  const kind = state.waiting;
  if (!kind || isBusy() || (kind === "update" && cutsOthers(state.other))) return;
  patch({ waiting: null });
  run(kind);
}

async function lookAgain(): Promise<void> {
  const other = await otherAppState();
  if (state.waiting !== "update") return;
  patch({ other });
  goIfFree();
}

/** How many sessions are working now; at none, what was waiting for them goes ahead. */
export function setBusyCount(n: number): void {
  if (n === state.busy) return;
  patch({ busy: n });
  goIfFree();
}

/** How many videos are being exported or recorded now. */
export function setJobCount(n: number): void {
  if (n === state.jobs) return;
  patch({ jobs: n });
  goIfFree();
}

/** This app has work that closing it would cut. */
export function isBusy(): boolean {
  return state.busy > 0 || state.jobs > 0;
}

/** Runs `go` now when no work is in progress; otherwise asks first whether to go ahead, wait
 *  for it to end, or cancel. */
export function guardWork(kind: GuardKind, go: () => void, cancelled: () => void = () => {}): void {
  actions[kind] = { go, cancelled };
  if (!isBusy() && !(kind === "update" && (state.other.running || cutsOthers(state.other)))) {
    run(kind);
    return;
  }
  patch({ asking: kind });
}

/** `guardWork` for an update, which closes the other app too: with it open it always asks, so it
 *  never goes away without a word. `go` is told whether the user agreed to cut work in progress. */
export async function guardUpdate(go: (agreed: boolean) => void): Promise<void> {
  updateWhenFree = false;
  patch({ other: await otherAppState() });
  guardWork("update", () => go(isBusy() || cutsOthers(state.other)));
}

/** Right before installing, when nothing was in progress as the user pressed Update: whether that
 *  still holds, or they agree to cut what started while it downloaded. When they had chosen to update
 *  once free, it waits for that too. */
export async function clearToUpdate(): Promise<boolean> {
  const other = await otherAppState();
  patch({ other });
  if (!isBusy() && !cutsOthers(other)) return true;
  return new Promise((resolve) => {
    const go = () => resolve(true);
    const cancelled = () => resolve(false);
    if (!updateWhenFree) return guardWork("update", go, cancelled);
    actions.update = { go, cancelled };
    patch({ waiting: "update" });
  });
}

/** The answer to the question on screen. */
export function answerGuard(choice: "now" | "wait" | "cancel"): void {
  const kind = state.asking;
  if (!kind) return;
  patch({ asking: null });
  if (choice === "now") run(kind);
  else if (choice === "cancel") actions[kind].cancelled();
  else {
    if (kind === "update") updateWhenFree = true;
    patch({ waiting: kind });
    // The work may have ended with the question on screen.
    goIfFree();
  }
}

/** Stops waiting: "Cancel" on the waiting card, or "now" to go ahead without waiting more. */
export function endWaiting(goNow: boolean): void {
  const kind = state.waiting;
  if (!kind) return;
  patch({ waiting: null });
  if (goNow) run(kind);
  else actions[kind].cancelled();
}

export function useWorkGuard(): WorkGuardState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/** Test hook: a clean slate between cases. */
export const __workGuardForTests = {
  get: () => state,
  reset: () => {
    patch(INITIAL);
    updateWhenFree = false;
    actions.quit = NOTHING;
    actions.update = NOTHING;
  },
};
