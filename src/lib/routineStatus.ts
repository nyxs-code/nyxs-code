import { useSyncExternalStore } from "react";
import { accountKey } from "@/lib/accountScope";
import { getLanguage, getTranslations } from "@/lib/i18n";
import type { ReplyStop } from "@/lib/replyStop";

// How each scheduled task's last run went, for its row in the Scheduled page: a run that failed, or
// that never started, only showed in its session or in a notice that passed. Kept in this app's
// storage, not in routines.json, which the agents write and the backend stamps.

/** Why a run that was due didn't start. */
export type NotRunReason = "folder" | "paused" | "skipped";

export interface RoutineRun {
  at: number;
  /** `running` until its turn ends; a turn cut without an end (the app closed) stays there. */
  outcome: "running" | "done" | "needsYou" | "failed" | "stopped" | "notRun";
  /** The session it ran in, and its folder. */
  chatId?: string;
  workspace?: string | null;
  notRun?: NotRunReason;
  /** What it failed with, in the user's language. */
  error?: string;
}

/** What a row says of the last run. */
export type RoutineState = RoutineRun["outcome"];

const KEY = "nyxs.routineRuns.v1";
const MAX_KEPT = 200;
const ERROR_CHARS = 200;
/** How long a run just started may take to show as working. */
const START_MS = 15_000;

let runs: Record<string, RoutineRun> | null = null;
let runsKey = "";
const listeners = new Set<() => void>();

function load(): Record<string, RoutineRun> {
  if (runs && runsKey === accountKey(KEY)) return runs;
  runsKey = accountKey(KEY);
  try {
    const raw = JSON.parse(localStorage.getItem(runsKey) || "{}") as Record<string, RoutineRun>;
    runs = raw && typeof raw === "object" ? raw : {};
  } catch {
    runs = {};
  }
  return runs;
}

function note(taskId: string, run: RoutineRun): void {
  const next = { ...load(), [taskId]: run };
  runs = Object.fromEntries(Object.entries(next).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_KEPT));
  try {
    localStorage.setItem(accountKey(KEY), JSON.stringify(runs));
  } catch {
    /* storage full: it still shows until the app closes */
  }
  for (const l of listeners) l();
}

export function noteRoutineStarted(taskId: string, chatId: string, workspace: string | null): void {
  note(taskId, { at: Date.now(), outcome: "running", chatId, workspace });
}

export function noteRoutineNotRun(taskId: string, reason: NotRunReason): void {
  note(taskId, { at: Date.now(), outcome: "notRun", notRun: reason });
}

/** A turn of any chat ended. In a task's last run it says how the run went; a later turn there (the
 *  user asked it to try again) says it anew. */
export function noteRoutineTurnEnded(
  chatId: string,
  outcome: "done" | "stopped" | "error",
  { error, replyStop, needsYou }: { error?: string; replyStop?: ReplyStop; needsYou?: boolean } = {},
): void {
  const entry = Object.entries(load()).find(([, r]) => r.chatId === chatId);
  if (!entry) return;
  const [taskId, run] = entry;
  const t = getTranslations(getLanguage()).chatUi;
  const refused = outcome === "done" && replyStop ? (replyStop.reason === "safety" ? t.replyStoppedSafety : t.replyStoppedSchema) : undefined;
  const why = refused ?? (outcome === "error" ? error?.replace(/^⚠️\s*(Error:\s*)?/, "").split("\n")[0].trim() : undefined);
  note(taskId, {
    at: run.at,
    chatId,
    workspace: run.workspace,
    outcome: outcome === "error" || refused ? "failed" : outcome === "stopped" ? "stopped" : needsYou ? "needsYou" : "done",
    ...(why ? { error: why.slice(0, ERROR_CHARS) } : {}),
  });
}

/** What to say of a run now, with what its session is doing. */
export function routineState(run: RoutineRun, session: { working: boolean; blocked: boolean }, now: number): RoutineState {
  if (run.outcome === "notRun") return "notRun";
  if (session.blocked) return "needsYou";
  if (session.working) return "running";
  // It never told its end: Nyxs closed, or its message couldn't be sent.
  if (run.outcome === "running" && now - run.at > START_MS) return "stopped";
  return run.outcome;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window ran one.
  const other = (e: StorageEvent) => {
    if (e.key !== accountKey(KEY)) return;
    runs = null;
    listener();
  };
  window.addEventListener("storage", other);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", other);
  };
}

/** The last run of each task, by its id. */
export const useRoutineRunLog = (): Record<string, RoutineRun> => useSyncExternalStore(subscribe, load, load);

/** Test hook: reads the storage again, as a restart does. */
export function __forgetRoutineRuns(): void {
  runs = null;
}
