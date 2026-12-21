import type { RefObject } from "react";
import type { VideoHomeHost } from "@/components/video/VideoView";
import { useTranslations } from "@/lib/i18n";
import { lazyDialog } from "@/lib/lazyRetry";
import { HomeComposer, type ComposerHandle } from "./home/HomeComposer";
import { NewsRow } from "./home/NewsRow";
import { ProjectButtons, ProjectGrid } from "./home/ProjectGrid";
import { QuickActions } from "./home/QuickActions";
import type { QuickAction } from "./home/quickTools";
import { SectionHead } from "./home/SectionHead";
import { useLookText, type StartLook } from "./home/startLook";
import type { AskOptions } from "./home/types";
import type { PageHost } from "./pageHost";
import { SeeAll } from "./pages/SeeAll";

const TemplatesPreview = lazyDialog(() => import("./pages/TemplatesPreview").then((m) => ({ default: m.TemplatesPreview })));
const LibraryPreview = lazyDialog(() => import("./pages/LibraryPreview").then((m) => ({ default: m.LibraryPreview })));

export interface VideoHomeProps {
  /** The Video view's side: the folder's projects and what can be done with them. */
  host: VideoHomeHost;
  /** What the previews of other pages get. */
  page: PageHost;
  look: StartLook;
  onLook: (look: StartLook) => void;
  composerRef: RefObject<ComposerHandle | null>;
  /** What was typed in the composer, with its chips' values and attached files. */
  onAsk: (text: string, options: AskOptions) => void;
  onQuickAction: (action: QuickAction) => void;
  onEditExisting: () => void;
  onPickFolder: () => void;
}

/** Two rows and most of a third, with the card that starts an empty one. */
const SHOWN = 14;

/** Nyxs Video's start: what's new, a request to the agent, the tools a press away, the user's
 *  videos, and a look at the templates and the library. */
export function VideoHome({ host, page, look, onLook, composerRef, onAsk, onQuickAction, onEditExisting, onPickFolder }: VideoHomeProps) {
  const t = useTranslations().videoApp;
  const about = useLookText(look);
  return (
    <div className="mx-auto w-full max-w-[968px] px-6 pb-10 pt-6">
      <NewsRow />
      <h1 className="mb-5 mt-[34px] text-center text-[28px] font-medium leading-[35px] tracking-[-0.01em] text-text-100">{t.title}</h1>
      <div className="mx-auto max-w-[760px]">
        <HomeComposer
          format={look.format}
          onFormat={(format) => onLook({ ...look, format })}
          duration={look.duration}
          onDuration={(duration) => onLook({ ...look, duration })}
          onAsk={onAsk}
          handleRef={composerRef}
        />
      </div>
      <QuickActions onAction={onQuickAction} />
      <section aria-labelledby="video-home-videos" className="mt-9">
        <SectionHead
          id="video-home-videos"
          title={t.yourVideos}
          right={
            <>
              {(host.projects?.length ?? 0) > SHOWN && <SeeAll of={t.yourVideos} onClick={() => page.goTo("videos")} />}
              <ProjectButtons host={host} onEditExisting={onEditExisting} />
            </>
          }
        />
        <ProjectGrid host={host} blank={{ about, onClick: () => page.newProject() }} max={SHOWN} onPickFolder={onPickFolder} />
      </section>
      <div className="mt-11">
        <TemplatesPreview host={page} />
      </div>
      <div className="mt-11">
        <LibraryPreview host={page} />
      </div>
    </div>
  );
}
