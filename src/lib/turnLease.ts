import { invoke } from "@/lib/ipc";

// Which sessions have a turn running in any Nyxs open on this computer (src-tauri/src/turn_lease.rs):
// the installed app and a development one share the sessions, and each only knows its own turns.

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Holds the session for a turn, the running one or one about to start. Null when a turn runs on it
 *  in another Nyxs; otherwise, what lets it go. It never rejects: without an answer the turn goes on. */
export async function holdTurn(workspace: string | null | undefined, sessionId: string): Promise<(() => void) | null> {
  if (!isTauri || !workspace) return () => {};
  const held = await invoke<boolean>("session_turn_hold", { workspace, sessionId }).catch(() => null);
  if (held === false) return null;
  let done = false;
  return () => {
    if (done || held !== true) return;
    done = true;
    void invoke("session_turn_release", { sessionId }).catch(() => undefined);
  };
}

/** Lets go the sessions a page that is gone was holding. Once, when the page loads. */
export function forgetTurnsOfLastPage(): void {
  if (isTauri) void invoke("session_turns_forget").catch(() => undefined);
}
