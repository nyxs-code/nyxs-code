import { useEffect, useState } from "react";
import { invoke } from "@/lib/ipc";
import { CLOUD_HOST, connectMachine, isCloudPath, machineStatus, useMachineStatus, type RemoteStatus } from "@/lib/remote";
import { useCloudList } from "./cloudAccount";
import type { CloudMachine } from "./cloudSessionsApi";
import { machineView } from "./machine";

// Why a panel of a folder in the cloud (its files, terminal, changes, pages) has nothing new to show:
// the computer sleeps, is on its way or can't be reached. Looking never wakes it: only the button
// and what the user does in it (`noteUserAction`) do.

/** `offline`: it's awake, or nobody knows, and this PC can't reach it. */
export type CloudPanelView = "asleep" | "waking" | "restoring" | "waiting" | "failed" | "diskMissing" | "diskFull" | "boxDisk" | "offline";

export interface CloudPanelState {
  view: CloudPanelView;
  /** 0 to 100 while `restoring`. */
  progress: number;
  /** The two that know don't agree: one hasn't heard yet that it slept, or that it woke. */
  unsure?: boolean;
}

/** What to say from the two that know: this PC's connection to the computer (`status`), and the
 *  account's sessions, which hear of it from the server (`machine`). Null: there's nothing to say. */
export function cloudPanelState(status: RemoteStatus, machine: CloudMachine | null): CloudPanelState | null {
  const at = (view: CloudPanelView, progress: number | null | undefined = 0) => ({ view, progress: progress ?? 0 });
  switch (status.state) {
    case "connected":
      return null;
    // Asked from here, so it's the latest news.
    case "connecting":
    case "waking":
      return at(status.detail === "box_full" ? "waiting" : "waking");
    case "restoring":
      return at("restoring", status.progress);
  }
  const known = machine && machineView(machine);
  if (machine && known && known !== "awake") return at(known === "new" ? "asleep" : known, machine.progress);
  if (known === "awake") return status.state === "asleep" ? { ...at("asleep"), unsure: true } : at("offline");
  switch (status.state) {
    case "asleep":
      return at("asleep");
    case "disconnected":
      return at("offline");
    case "error":
      if (status.kind === "diskMissing") return at("diskMissing");
      return at(status.kind === "wakeFailed" || status.kind === "timeout" ? "failed" : "offline");
    default:
      return null;
  }
}

/** Wakes it, because the user asked. What becomes of it arrives with its status. */
export const wakeCloudComputer = (): Promise<void> => connectMachine(CLOUD_HOST).then(() => undefined, () => undefined);

/** A cut this short isn't said: it usually comes back at once. */
const GRACE_MS = 4_000;
const LOOK_EVERY_MS = 15_000;

/** The state to show in a panel of `path`; null when it isn't in the cloud or the computer is there. */
export function useCloudPanel(path: string | null | undefined): CloudPanelState | null {
  const cloud = isCloudPath(path);
  const status = useMachineStatus(cloud ? CLOUD_HOST : null);
  const { machine } = useCloudList();
  const now = cloud ? cloudPanelState(status, machine) : null;
  // What it said before they disagreed goes on: "waking" until this PC reaches one woken from
  // another, instead of "asleep" for a moment.
  const [before, setBefore] = useState(now);
  if (!now?.unsure && (before?.view !== now?.view || before?.progress !== now?.progress)) setBefore(now);
  const state = now?.unsure ? (before ?? now) : now;
  const offline = state?.view === "offline";
  const look = offline || !!now?.unsure;
  const [said, setSaid] = useState(false);
  useEffect(() => {
    if (!offline) return;
    const say = setTimeout(() => setSaid(true), GRACE_MS);
    return () => {
      clearTimeout(say);
      setSaid(false);
    };
  }, [offline]);
  useEffect(() => {
    if (!look) return;
    // It is up as far as anyone knows: connected to again, without waking it if it isn't.
    const ask = () => void invoke("remote_cloud_look").catch(() => {});
    ask();
    // Not with the window out of sight: it's asked as soon as it's back.
    const shown = () => {
      if (!document.hidden) ask();
    };
    const again = setInterval(shown, LOOK_EVERY_MS);
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearInterval(again);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [look]);
  return offline && !said ? null : state;
}

/** Whether what just failed in `path` failed because the computer isn't there: the panel says that
 *  once, and keeps what it had. The news can come a moment after the failure. */
export async function cloudIsAway(path: string | null | undefined): Promise<boolean> {
  if (!isCloudPath(path)) return false;
  for (let i = 0; i < 5; i++) {
    const { state } = machineStatus(CLOUD_HOST);
    if (state !== "connected" && state !== "idle") return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
