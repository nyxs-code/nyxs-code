import { useEffect } from "react";
import { AppsGate } from "@/components/AppsGate";
import { AuthGate } from "@/components/AuthGate";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { MotionFeatures } from "@/components/MotionFeatures";
import { OtherAppOffer } from "@/components/OtherAppOffer";
import { SessionNotice } from "@/components/SessionNotice";
import { WorkGuard } from "@/components/WorkGuard";
import { onBeforeClose } from "@/lib/beforeClose";
import { useProviderModels } from "@/lib/useProviderModels";
import { flushSave } from "@/lib/video/timelineStore";
import { useWindowSettings } from "@/lib/windowSettings";
import { useVideoJobs } from "./useVideoJobs";
import { VideoApp } from "./VideoApp";

/** What Nyxs Video needs around its window, as Nyxs Code has it in main.tsx: its own sign-in, the
 *  screen for an error nothing caught, and asking before closing on something unfinished. */
export function VideoRoot() {
  return (
    <ErrorBoundary>
      <MotionFeatures>
        <AppsGate>
          <AuthGate>
            <SignedIn />
          </AuthGate>
        </AppsGate>
      </MotionFeatures>
    </ErrorBoundary>
  );
}

function SignedIn() {
  const [settings, setSettings] = useWindowSettings();
  // The connected providers' model lists, and the CLIs' updates: nobody else reads them for this app.
  useProviderModels(settings, setSettings);
  useVideoJobs();
  // The last edits wait a moment before they're written: closing doesn't lose them.
  useEffect(() => onBeforeClose(flushSave), []);
  return (
    <>
      <VideoApp />
      <SessionNotice />
      <WorkGuard />
      <OtherAppOffer />
    </>
  );
}
