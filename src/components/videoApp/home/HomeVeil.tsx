import type { CSSProperties } from "react";
import { useCustomTheme } from "@/themes";

/** The veil that calms the theme's picture behind the page's column, with the theme's particles
 *  in it, as `ChatPane` lays it behind a conversation. The picture itself is the window's
 *  (`ThemeScene`). */
export function HomeVeil({ column }: { column: string }) {
  const Particles = useCustomTheme()?.Particles;
  return (
    // Fixed under the title bar and beside the sidebar, so the veil stays put while the page scrolls over it.
    <div aria-hidden className="pointer-events-none fixed bottom-0 left-[var(--sidebar-width,0px)] right-0 top-9 -z-[2]">
      <div className="mod-chat-veil" style={{ "--chat-column": column } as CSSProperties}>
        {Particles && <Particles />}
      </div>
    </div>
  );
}
