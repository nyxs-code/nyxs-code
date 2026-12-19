import { invoke } from "@/lib/ipc";
import { openExternalUrl } from "@/lib/openExternal";
import { readMachine } from "./machine";
import { notePlaces } from "./places";

// Codex on the user's ChatGPT plan in their cloud computer: a sign-in of its own there, which
// renews itself on that disk (src-tauri/src/agent/codex_cloud.rs). Only that computer knows whether
// it's signed in, and looking never wakes it: what was seen last is remembered.

export type CodexConnect = "connected" | "cancelled" | { failed: unknown };

/** Looks whether it's signed in there, if the computer is awake. */
export async function lookAtCodex(): Promise<void> {
  const machine = await readMachine().catch(() => null);
  if (machine?.state === "new") return notePlaces({ codex: "out" });
  if (machine?.state !== "awake") return;
  const signedIn = await invoke<boolean>("codex_cloud_status").catch(() => null);
  if (signedIn !== null) notePlaces({ codex: signedIn ? "in" : "out" });
}

/** The sign-in this page is in; another one, or calling it off, leaves it behind. */
let current = 0;

/** Signs in there, waking the computer. `onBrowser`: the page is open and waits for the user. */
export async function connectCodexInCloud(onBrowser: () => void): Promise<CodexConnect> {
  const mine = ++current;
  try {
    const start = await invoke<{ signedIn: boolean; url: string | null }>("codex_cloud_login_start");
    if (mine !== current) {
      void invoke("codex_cloud_login_cancel").catch(() => undefined);
      return "cancelled";
    }
    if (!start.signedIn && start.url) {
      openExternalUrl(start.url);
      onBrowser();
      const end = await invoke<{ ok: boolean; cancelled: boolean; detail: string }>("codex_cloud_login_wait");
      if (end.cancelled || mine !== current) return "cancelled";
      if (!end.ok) return { failed: new Error(end.detail) };
    }
    notePlaces({ codex: "in" });
    return "connected";
  } catch (e) {
    return mine === current ? { failed: e } : "cancelled";
  }
}

export function cancelCodexInCloud(): void {
  current++;
  void invoke("codex_cloud_login_cancel").catch(() => undefined);
}

/** Signs it out there; the one on this computer stays. */
export async function disconnectCodexInCloud(): Promise<void> {
  await invoke("codex_cloud_logout");
  notePlaces({ codex: "out" });
}
