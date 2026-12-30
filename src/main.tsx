import "./lib/zodSetup";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter/index.css";
import "./index.css";
import App from "./App";
import { AppsGate } from "./components/AppsGate";
import { AuthGate } from "./components/AuthGate";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { MotionFeatures } from "./components/MotionFeatures";
import { OtherAppOffer } from "./components/OtherAppOffer";
import { SessionNotice } from "./components/SessionNotice";
import { endFailedHeadless } from "./headlessFailure";
import { WorkGuard } from "./components/WorkGuard";
import { MissedRoutines } from "./components/scheduled/MissedRoutines";
import { OnboardingGate } from "./components/onboarding/OnboardingGate";
import { needsOnboarding, setOnboardingCheck } from "./lib/onboarding";
import { invoke } from "@/lib/ipc";
import { installAppBasics, loadNotificationPrefs, startAccount } from "./lib/appStart";
import { splashGone } from "./lib/splash";
import { logStartupSteps, startupStep } from "./lib/startupSteps";
import { getCurrentUserId } from "./lib/auth";
import type { HeadlessArgs } from "./headless";
import { preloadAgent } from "./lib/agentLoader";
import { preloadSettings } from "./lib/settingsLoader";
import { installWhatsAppAutoStart } from "./lib/whatsapp";
import { installDesktopIntegration } from "./lib/desktopIntegration";
import { getLanguage, loadLanguage } from "./lib/i18n";

installAppBasics();

function mount(): void {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary>
        <MotionFeatures>
          <AppsGate>
            <AuthGate>
              <OnboardingGate>
                <App />
                <SessionNotice />
                <WorkGuard />
                <OtherAppOffer />
                <MissedRoutines />
              </OnboardingGate>
            </AuthGate>
          </AppsGate>
        </MotionFeatures>
      </ErrorBoundary>
    </StrictMode>,
  );
}

(async () => {
  // Only the language shown is loaded; everything drawn reads it synchronously.
  const language = startupStep("language", loadLanguage(getLanguage()));
  // Asked now, answered by the time the rest is ready.
  const headlessArgs = invoke<HeadlessArgs | null>("nyxs_headless_args").catch(() => null);
  const { account, keys } = startAccount();
  // The welcome pages' question reads the account's config and chats, so it starts once the
  // account is set, while the keys load; the gate takes its answer without asking again. Only
  // in the window and with an account, where the gate asked it before.
  setOnboardingCheck(
    Promise.all([account, headlessArgs]).then(([, headless]) =>
      !headless && getCurrentUserId() ? needsOnboarding().catch(() => false) : null,
    ),
  );
  const [headless] = await Promise.all([headlessArgs, account, keys, language]);
  const notificationPrefs = loadNotificationPrefs();
  if (headless) {
    playSplash();
    await notificationPrefs;
    // A run without the window: the agent is all it does, so it loads it at once.
    const { runHeadless } = await import("./headless");
    await runHeadless(headless);
    return;
  }
  mount();
  playSplash();
  logStartupSteps();
  preloadAgent();
  preloadSettings();
  installWhatsAppAutoStart();
  installDesktopIntegration();
  // The quick-prompt window (its own entry, quick.html) may be built once this one is drawn and
  // idle, where its shortcut is used (quick_window.rs); otherwise the shortcut builds it.
  const prewarmQuick = () => void invoke("quick_prewarm").catch(() => undefined);
  // A typeof check: with `in`, TypeScript narrows `window` to never in the else branch.
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(prewarmQuick, { timeout: 5000 });
  else window.setTimeout(prewarmQuick, 2000);
})().catch(async (e: unknown) => {
  if (!(await endFailedHeadless(e))) throw e;
});

/** A beat once the animation has ended, before the fade. */
const SPLASH_HOLD_MS = 100;
/** Never wait longer than this once the animation has started, even if it never reports its end. */
const SPLASH_MAX_MS = 5000;
/** If start-up never gets to play the splash (an error before mount), it still goes away. */
const SPLASH_FALLBACK_MS = 10000;
let splashStarted = false;

/** The app is there: fades the start-up splash (#nyxs-splash in index.html) out once its animation
 *  has played whole. The ink's started on its own when the window opened, on its own thread
 *  (lib/inkSplash/page.ts). The logo's, which plays where the ink can't be drawn, is held still
 *  until `.nyxs-go`, once the app has mounted and the page is idle: during start-up the main thread
 *  is too busy to draw it, and an animation started earlier was seen half done and cut off. */
function playSplash(): void {
  const splash = document.getElementById("nyxs-splash");
  if (!splash || splashStarted) return;
  splashStarted = true;
  const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms));
  const hide = () => {
    splash.classList.add("nyxs-hide");
    // The browser's websites, drawn over everything, show once it has faded out (splash.ts).
    let gone = false;
    const remove = () => {
      if (gone) return;
      gone = true;
      splash.remove();
      splashGone();
    };
    splash.addEventListener("transitionend", remove, { once: true });
    window.setTimeout(remove, 700);
  };
  const go = () => {
    splash.classList.add("nyxs-go");
    const played = Promise.all(splash.getAnimations({ subtree: true }).map((a) => a.finished))
      .then(() => wait(SPLASH_HOLD_MS))
      .catch(() => undefined);
    void Promise.race([played, wait(SPLASH_MAX_MS)]).then(hide);
  };
  // Two frames after the page goes idle, so the app's first render is out of the way.
  const afterIdle = (run: () => void) => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 1500 });
    else window.setTimeout(run, 300);
  };
  afterIdle(() => requestAnimationFrame(() => requestAnimationFrame(go)));
}
window.setTimeout(playSplash, SPLASH_FALLBACK_MS);
