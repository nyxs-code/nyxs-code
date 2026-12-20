import { useState } from "react";
import { Film, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FormatId } from "@/components/video/formats";
import { useTranslations } from "@/lib/i18n";
import { loadWorkspace } from "@/lib/workspace";
import { HomeComposer } from "./home/HomeComposer";
import { HomeProjects } from "./home/HomeProjects";
import { IdeaGrid } from "./home/IdeaGrid";
import { ThemeBackdrop } from "./home/ThemeBackdrop";
import type { AskOptions, IdeaId, NewVideoSpec } from "./home/types";

export type { AskOptions, IdeaId, NewVideoSpec } from "./home/types";

export interface VideoHomeProps {
  /** The folder whose videos are listed; left out, the last folder open in Nyxs. */
  workspace?: string | null;
  /** A project of "Your videos", by its folder. */
  onOpenProject: (path: string) => void;
  /** "Start from scratch" (with the composer's format and length) or "Edit a video I already have". */
  onNewVideo: (spec: NewVideoSpec) => void;
  /** What was typed in the composer, with its chips' values and attached files. */
  onAsk: (text: string, options: AskOptions) => void;
  onIdea: (id: IdeaId) => void;
}

/** The page's column: 760px of content, with room at the sides in a narrow window. */
const COLUMN = "max-w-[808px] px-6";

/** Nyxs Video's start: what it shows when it opens. */
export function VideoHome({ workspace, onOpenProject, onNewVideo, onAsk, onIdea }: VideoHomeProps) {
  const t = useTranslations().videoApp;
  const [lastFolder] = useState(loadWorkspace);
  const [format, setFormat] = useState<FormatId>("vertical");
  const [duration, setDuration] = useState(30);
  return (
    // Its own stacking context: the theme's picture (-z-10) sits under the page here, not under
    // the window's background.
    <div data-file-drop-zone className="relative isolate min-h-full">
      <ThemeBackdrop column="840px" />
      <div className={`mx-auto w-full ${COLUMN} pt-[92px]`}>
        <h1 className="mb-6 text-center text-[28px] font-medium leading-[1.25] tracking-[-0.01em] text-text-100">{t.title}</h1>
        <HomeComposer format={format} onFormat={setFormat} duration={duration} onDuration={setDuration} onAsk={onAsk} />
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
        <IdeaGrid onIdea={onIdea} />
        <HomeProjects workspace={workspace === undefined ? lastFolder : workspace} onOpen={onOpenProject} />
      </div>
    </div>
  );
}
