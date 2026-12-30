import { isVideoApp } from "@/lib/appKind";
import { invoke } from "@/lib/ipc";

// The other of the two apps (Nyxs Code and Nyxs Video): opening it, and what an update needs to know
// of it. They run apart and share only the installer, which can't replace a program that is open.

/** The other app as Rust sees it (`other_app_state`). */
export interface OtherApp {
  running: boolean;
  /** It has an agent, an export or a recording under way. */
  working: boolean;
  /** Runs without a window (`Nyxs -p`) an update would cut, of either app. */
  runs?: number;
}

/** What one app asks the other to open. */
export interface AppOpenRequest {
  workspace?: string | null;
  file?: string | null;
  slug?: string | null;
}

export const OTHER_APP_CLOSED: OtherApp = { running: false, working: false };

/** Its name, the same in every language. */
export const otherAppName = (): string => (isVideoApp() ? "Nyxs Code" : "Nyxs Video");
/** This one's. */
export const thisAppName = (): string => (isVideoApp() ? "Nyxs Video" : "Nyxs Code");

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Opens the other app, or brings its window to the front. One that wasn't chosen in the installer
 *  is offered first (OtherAppOffer). */
export async function openOtherApp(request?: AppOpenRequest): Promise<void> {
  const added = await invoke<boolean>("other_app_added").catch(() => true);
  if (added === false) return setOffer({ request: request ?? null });
  await openNow(request ?? null);
}

const openNow = (request: AppOpenRequest | null) => invoke<void>("open_other_app", { request });

/** The question on screen: the other app isn't installed, and what it would open. */
let offer: { request: AppOpenRequest | null } | null = null;
const listeners = new Set<() => void>();
function setOffer(next: typeof offer): void {
  offer = next;
  for (const l of listeners) l();
}

export const otherAppOffer = {
  get: () => offer,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** The answer. Added or not, an app the user said yes to opens: only its shortcut can fail. */
  answer: async (add: boolean): Promise<void> => {
    const asked = offer;
    setOffer(null);
    if (!asked || !add) return;
    await invoke("add_other_app").catch((e) => console.warn(`couldn't add ${otherAppName()}`, e));
    await openNow(asked.request);
  },
};

export async function otherAppState(): Promise<OtherApp> {
  if (!isTauri) return OTHER_APP_CLOSED;
  // Rust checks again before the installer runs (`nyxs_prepare_update`), so an answer that doesn't
  // come never ends in cutting the other app off.
  return (await invoke<OtherApp | null>("other_app_state").catch(() => null)) ?? OTHER_APP_CLOSED;
}

/** Asks the other app to save and close, and waits for it. False when it's still open. */
export async function quitOtherApp(): Promise<boolean> {
  return (await invoke<boolean>("other_app_quit")) !== false;
}

/** Says whether this app is working, for the other one's update to ask first. */
export function tellWorking(on: boolean): void {
  if (isTauri) void invoke("app_working_set", { on }).catch(() => undefined);
}

/** The other app is updating and the user already agreed to close this one (`other_app_quit`). */
export const QUIT_FOR_UPDATE_EVENT = "app:quit-for-update";

/** Whether updating the agents' CLIs is not for this app now. Both use the same installed ones: a
 *  turn of the other app may be running the binary an update replaces, and with both open only Nyxs
 *  Code does it, so they never update at once. */
export async function otherAppHoldsClis(): Promise<boolean> {
  const other = await otherAppState();
  return other.working || (isVideoApp() && other.running);
}
