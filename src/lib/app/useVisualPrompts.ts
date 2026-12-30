import { useEffect, useRef, useState } from "react";
import type { DiffFocus } from "@/components/DiffPanel";
import { useChatPanelVisual, type PanelVisual } from "@/lib/visualPanel";
import { VISUAL_PROMPT_EVENT } from "@/lib/visualBridge";
import { OPEN_DIFF_EVENT } from "@/lib/diffComments";
import { withView, withoutView } from "@/lib/useChatViews";
import type { SessionRepo } from "@/lib/chatStore";
import { repoKey } from "@/lib/cloud/repoKey";
import { setDiffRepo } from "@/lib/diffRepo";
import { parseRemote } from "@/lib/remote";
import { useStableHandlers } from "@/lib/stableProps";
import type { AppScope } from "./appScope";

const plain = (path: string) => (parseRemote(path)?.path ?? path).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
export const repoOfFile = (file: string, repos: readonly SessionRepo[] | undefined) => repos?.find((r) => plain(file).startsWith(`${plain(r.path)}/`));

/** What reaches the app from a visual or a review card. `repos`: the open session's other ones. */
export function useVisualPrompts({ repos, workDir, openView, effectiveModel, busy, queue, handleSendRef, activeId, patchViews }: Pick<AppScope, "openView" | "effectiveModel" | "busy" | "queue" | "handleSendRef" | "activeId" | "patchViews" | "workDir"> & { repos: readonly SessionRepo[] | undefined }) {
  "use no memo"; // App isn't compiled either: what it memoizes, it memoizes by hand.
  const [diffFocus, setDiffFocus] = useState<DiffFocus | null>(null);
  /** Opens the changes view, at a file when one is given. */
  const openReview = (path?: string) => {
    // A file of another of the session's repositories is in that one's changes.
    const repo = path ? repoOfFile(path, repos) : undefined;
    if (path && workDir) setDiffRepo(workDir, repo ? { dir: repo.path, name: repoKey(repo.url).split("/").at(-1)! } : null);
    if (path) setDiffFocus((prev) => ({ path, nonce: (prev?.nonce ?? 0) + 1 }));
    openView("diff");
  };
  // `sendPrompt(text)` from a visual: sent like a message the user typed.
  const sendVisualPrompt = (text: string) => {
    const payload = { message: text, files: [], pastedContent: [], model: effectiveModel, isThinkingEnabled: false };
    if (busy) queue.enqueue(payload);
    else void handleSendRef.current?.(payload);
  };
  const latestUi = useStableHandlers({ openReview, sendVisualPrompt });
  // A review card's "Show in diff" and "Walk through in diff".
  useEffect(() => {
    const onOpen = (e: Event) => latestUi.openReview((e as CustomEvent<string | undefined>).detail);
    window.addEventListener(OPEN_DIFF_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_DIFF_EVENT, onOpen);
  }, [latestUi]);

  const sendGitCommand = (command: "/create-pr", folder?: string) =>
    void handleSendRef.current?.({ message: folder ? `${command} cd ${folder}` : command, files: [], pastedContent: [], model: effectiveModel, isThinkingEnabled: false });

  // A visual moved to the side panel ("Show in another panel") gets its own view there.
  // Each chat has its own visual: going to another chat leaves both panels as they were.
  const panelVisual = useChatPanelVisual(activeId);
  // `undefined` until the first run: a view kept from the last start has no visual left to show.
  const prevPanelVisual = useRef<{ chat: string | null; visual: PanelVisual | null } | undefined>(undefined);
  useEffect(() => {
    const was = prevPanelVisual.current;
    prevPanelVisual.current = { chat: activeId, visual: panelVisual };
    if (was && was.chat !== activeId) return;
    if (panelVisual) patchViews((cur) => withView(cur, "visual"));
    else if (was && was.visual !== null) patchViews((cur) => (cur.views.includes("visual") ? withoutView(cur, "visual") : {}));
  }, [panelVisual, activeId, patchViews]);

  useEffect(() => {
    const onPrompt = (e: Event) => latestUi.sendVisualPrompt((e as CustomEvent<string>).detail);
    window.addEventListener(VISUAL_PROMPT_EVENT, onPrompt);
    return () => window.removeEventListener(VISUAL_PROMPT_EVENT, onPrompt);
  }, [latestUi]);
  return { diffFocus, openReview, sendGitCommand };
}
