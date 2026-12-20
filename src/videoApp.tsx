import "./lib/zodSetup";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter/index.css";
import "./index.css";
import { VideoApp } from "./components/videoApp/VideoApp";
import { initTheme } from "./lib/theme";
import { installFrontendLogging } from "./lib/logs";
import { initAppearance } from "./lib/appearance";
import { getLanguage, loadLanguage } from "./lib/i18n";
import { installNativeContextMenuGuard } from "./lib/nativeContextMenu";

// Nyxs Video's own entry (video.html): its window loads the video app, not Nyxs.
installFrontendLogging();
initTheme();
initAppearance();
installNativeContextMenuGuard();

void loadLanguage(getLanguage()).then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <VideoApp />
    </StrictMode>,
  );
});
