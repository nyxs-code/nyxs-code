// Settings loads apart from the app, like the agent (agentLoader.ts), in the background: fetched only
// on the click that opened it, the first time had nothing on screen while it came.
import { loadAgent } from "./agentLoader";
import { lazyDialog } from "./lazyRetry";
import { whenSplashGone } from "./splash";

export const SettingsPanel = lazyDialog(() => import("@/components/SettingsPanel").then((m) => ({ default: m.SettingsPanel })));

/** Loads Settings once the app is on screen and idle, after the agent: the first message matters
 *  more. One that fails is loaded again when Settings opens. */
export function preloadSettings(): void {
  whenSplashGone(() => {
    const load = () => void SettingsPanel.preload().catch(() => undefined);
    const whenIdle = () => {
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(load, { timeout: 5000 });
      else window.setTimeout(load, 1000);
    };
    void loadAgent().then(whenIdle, whenIdle);
  });
}
