import "./lib/zodSetup";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter/index.css";
import "./index.css";
import { VideoApp } from "./components/videoApp/VideoApp";
import { initTheme, restorePersistedTheme } from "./lib/theme";
import { installFrontendLogging } from "./lib/logs";
import { initAppearance } from "./lib/appearance";
import { getLanguage, loadLanguage } from "./lib/i18n";
import { installNativeContextMenuGuard } from "./lib/nativeContextMenu";
import { getToken } from "./lib/auth";
import { hydrateProviderKeys } from "./lib/settings";

// Nyxs Video's own entry (video.html): its window loads the video app, not Nyxs.
installFrontendLogging();
initTheme();
initAppearance();
installNativeContextMenuGuard();

/**
 * The account Nyxs' window signed in with, read the way it reads it at start (main.tsx): the
 * session in the keychain, then the provider keys. What is kept per account (the open folder, the
 * model picked, the settings, the theme) is read under it; without it this window read the
 * account-less copies (no folder, a model with no name). Nyxs' window alone migrates and adopts
 * older data and tells Rust the account: this one only reads.
 */
async function readAccount(): Promise<void> {
  try {
    await getToken();
    restorePersistedTheme();
    await hydrateProviderKeys({ tokenRead: true });
  } catch (err) {
    console.error("Couldn't read the account Nyxs is signed in with", err);
  }
}

void Promise.all([loadLanguage(getLanguage()), readAccount()]).then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <VideoApp />
    </StrictMode>,
  );
});
