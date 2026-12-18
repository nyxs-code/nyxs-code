import { useEffect, type RefObject } from "react";
import { invoke } from "@/lib/ipc";
import { isCloudPath, noteUserAction } from "@/lib/remote";

const LOOK_EVERY_MS = 60_000;

/** Using a page of the cloud computer (a click, a key) keeps the computer awake, as using the
 *  rest of the app does; what the page asks for by itself doesn't, since hot reload never stops.
 *  The app can't see what happens inside a page, so the page's bridge notes when it was last
 *  used: a local page says so, and a website is asked now and then. */
export function usePageActivity(workspace: string | null, tabId: string, active: boolean, extUrl: string, iframeRef: RefObject<HTMLIFrameElement | null>) {
  const cloud = isCloudPath(workspace);

  useEffect(() => {
    if (!cloud) return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { source?: string } | null;
      if (d?.source === "nyxs-agent-input" && e.source === iframeRef.current?.contentWindow) noteUserAction(workspace);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [cloud, workspace, iframeRef]);

  useEffect(() => {
    if (!cloud || !active || !extUrl) return;
    const look = () =>
      void invoke<string>("preview_agent_run", { tab: tabId, cmd: "lastInput", args: {}, timeoutMs: 5_000 })
        .then((ago) => {
          if (ago && Number(ago) < LOOK_EVERY_MS) noteUserAction(workspace);
        })
        .catch(() => {});
    const timer = setInterval(look, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [cloud, workspace, tabId, active, extUrl]);
}
