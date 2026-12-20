import { Suspense, useLayoutEffect, type CSSProperties } from "react";
import { paintModTheme } from "@/lib/mods/paint";
import { useCustomTheme } from "@/themes";

/**
 * The theme chosen in Settings › Appearance, as Nyxs' window draws it: its colors and frosted
 * glass (`paintModTheme`, as `useMods` does), its picture behind the page (`ModBackdrop`), and
 * the veil that calms the picture behind the page's column (`ChatPane`), with the particles in it.
 * The window has no session, so no mod's own look can take its place.
 */
export function ThemeBackdrop({ column }: { column: string }) {
  const custom = useCustomTheme();
  // Before paint, so the page never shows in the plain palette first.
  useLayoutEffect(() => {
    paintModTheme(custom?.theme ?? null);
  }, [custom]);
  if (!custom) return null;
  const { Backdrop, Particles } = custom;
  return (
    <>
      <Suspense fallback={null}>
        <Backdrop />
      </Suspense>
      {/* Fixed under the title bar, so the veil stays put while the page scrolls over it. */}
      <div aria-hidden className="pointer-events-none fixed inset-x-0 bottom-0 top-9 -z-[2]">
        <div className="mod-chat-veil" style={{ "--chat-column": column } as CSSProperties}>
          {Particles && <Particles />}
        </div>
      </div>
    </>
  );
}
