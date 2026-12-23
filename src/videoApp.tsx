import "./lib/zodSetup";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter/index.css";
import "./index.css";
import { VideoRoot } from "./components/videoApp/VideoRoot";
import { installAppBasics, loadNotificationPrefs, startAccount } from "./lib/appStart";
import { installDesktopIntegration } from "./lib/desktopIntegration";
import { getLanguage, loadLanguage } from "./lib/i18n";
import { dropNyxsCodeState } from "./lib/video/firstRun";

// Nyxs Video's own entry (video.html). It is an app apart from Nyxs Code, in a process of its own
// with its own account and data, and works without the other ever being opened.
dropNyxsCodeState();
installAppBasics();

void (async () => {
  const { account, keys } = startAccount();
  // What is kept per account (the folder, the model picked, the settings) is read as it's drawn.
  await Promise.all([loadLanguage(getLanguage()), account, keys]);
  void loadNotificationPrefs();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <VideoRoot />
    </StrictMode>,
  );
  installDesktopIntegration();
})();
