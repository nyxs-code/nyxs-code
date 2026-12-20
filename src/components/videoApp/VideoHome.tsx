import { useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Film, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FormatId } from "@/components/video/formats";
import type { PendingProject } from "@/components/video/ProjectPicker";
import { useTranslations } from "@/lib/i18n";
import { loadWorkspace } from "@/lib/workspace";
import { HomeComposer } from "./home/HomeComposer";
import { HomeProjects } from "./home/HomeProjects";
import { HomeVeil } from "./home/HomeVeil";
import { IdeaGrid, type Idea } from "./home/IdeaGrid";
import type { AskOptions, HomeLibrary, IdeaId, NewVideoSpec } from "./home/types";

export type { AskOptions, HomeLibrary, IdeaId, NewVideoSpec } from "./home/types";

export interface VideoHomeProps {
  /** The folder whose videos are listed; left out, the last folder open in Nyxs. */
  workspace?: string | null;
  /** The folder's projects when the Video view already lists them; left out, the start lists them. */
  library?: HomeLibrary;
  /** A project being made from here, or the error that stopped it. */
  pending?: PendingProject | null;
  onDismissPending?: () => void;
  /** Why no project can open yet (Node.js missing, the video engine installing). */
  notice?: ReactNode;
  /** A project of "Your videos", by its folder. */
  onOpenProject: (path: string) => void;
  /** "Start from scratch" (with the composer's format and length) or "Edit a video I already have". */
  onNewVideo: (spec: NewVideoSpec) => void;
  /** What was typed in the composer, with its chips' values and attached files. */
  onAsk: (text: string, options: AskOptions) => void;
  /** An idea was picked: its request is already written in the composer, for the user to finish. */
  onIdea?: (id: IdeaId) => void;
  /** Without a folder: picks the one the videos go in. */
  onPickFolder?: () => void;
}

/** The page's column: 760px of content, with room at the sides in a narrow window. */
const COLUMN = "max-w-[808px] px-6";

/** Nyxs Video's start: what it shows when it opens. */
export function VideoHome({ workspace, library, pending, onDismissPending, notice, onOpenProject, onNewVideo, onAsk, onIdea, onPickFolder }: VideoHomeProps) {
  const t = useTranslations().videoApp;
  const tp = useTranslations().videoPanel;
  const [lastFolder] = useState(loadWorkspace);
  const [format, setFormat] = useState<FormatId>("vertical");
  const [duration, setDuration] = useState(30);
  const fillRef = useRef<((text: string) => void) | null>(null);
  const pickIdea = (idea: Idea) => {
    setFormat(idea.format);
    setDuration(idea.duration);
    fillRef.current?.(t[idea.prompt]);
    onIdea?.(idea.id);
  };
  return (
    // Its own stacking context: the veil (-z-[2]) sits over the window's picture and under the page.
    <div data-file-drop-zone className="relative isolate min-h-full">
      <HomeVeil column="840px" />
      <div className={`mx-auto w-full ${COLUMN} pt-[92px]`}>
        <h1 className="mb-6 text-center text-[28px] font-medium leading-[1.25] tracking-[-0.01em] text-text-100">{t.title}</h1>
        <HomeComposer format={format} onFormat={setFormat} duration={duration} onDuration={setDuration} onAsk={onAsk} fillRef={fillRef} />
        <div className="mt-[22px] flex flex-wrap justify-center gap-2">
          <Button onClick={() => onNewVideo({ from: "existing" })}>
            <Film className="h-3.5 w-3.5" />
            {t.editExisting}
          </Button>
          <Button onClick={() => onNewVideo({ from: "blank", format, duration })}>
            <Plus className="h-3.5 w-3.5" />
            {t.startBlank}
          </Button>
        </div>
        {pending && (
          <div role="status" className={`mx-auto mt-3 flex max-w-md items-start gap-2 rounded-[8px] border bg-bg-100 px-3 py-2 ${pending.error ? "border-red-500/40" : "border-bg-300"}`}>
            {pending.error ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" /> : <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-accent" />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] font-medium text-text-100">{pending.error ? pending.name : tp.creating.replace("{name}", pending.name)}</p>
              {pending.error && <p className="mt-0.5 whitespace-pre-wrap break-words text-[11.5px] leading-snug text-red-600 dark:text-red-400">{pending.error}</p>}
            </div>
            {pending.error && onDismissPending && (
              <Button variant="ghost" className="h-6 px-1.5 text-[11.5px]" onClick={onDismissPending}>
                {tp.dismiss}
              </Button>
            )}
          </div>
        )}
        <IdeaGrid onIdea={pickIdea} />
        {notice && <div className="mt-10 h-72 overflow-hidden rounded-[8px] border border-bg-300 bg-bg-100">{notice}</div>}
        <HomeProjects workspace={workspace === undefined ? lastFolder : workspace} library={library} onOpen={onOpenProject} onPickFolder={onPickFolder} />
      </div>
    </div>
  );
}
