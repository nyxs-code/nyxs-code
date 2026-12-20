import { WindowControls } from "@/components/titlebar/WindowControls";
import { cn } from "@/lib/utils";
import { VideoHome } from "./VideoHome";

/** macOS draws its own window buttons over the bar's left end (video_window.rs). */
const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);

const noop = () => {};

/** Nyxs Video's window (video.html): its title bar, as Nyxs' own (36 px, the frame's colour, the
 *  window's buttons at the right), and the app under it. */
export function VideoApp() {
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-bg-0 text-text-100">
      <div
        data-tauri-drag-region
        className={cn("relative z-[60] flex h-9 shrink-0 select-none items-center justify-between bg-bg-frame pl-3", isMac ? "pl-[78px] pr-2" : "pr-0")}
      >
        <div data-tauri-drag-region className="flex min-w-0 items-center gap-2">
          <img src="/nyxs-video.png" alt="" width={16} height={16} draggable={false} className="shrink-0" />
          <span data-tauri-drag-region className="truncate text-[13px] font-medium text-text-100">
            Nyxs Video
          </span>
        </div>
        <WindowControls />
      </div>
      {/* data-side-chat-area: the themes style the composer only inside it (night.css, ink.css). */}
      <main data-side-chat-area className="min-h-0 flex-1 overflow-auto">
        {/* TODO(fase 2): open the editor from each of these. */}
        <VideoHome onOpenProject={noop} onNewVideo={noop} onAsk={noop} onIdea={noop} />
      </main>
    </div>
  );
}
