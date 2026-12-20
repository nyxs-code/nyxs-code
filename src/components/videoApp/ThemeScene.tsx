import { Suspense, useLayoutEffect } from "react";
import { paintModTheme } from "@/lib/mods/paint";
import { useCustomTheme } from "@/themes";

/**
 * The theme chosen in Settings › Appearance, as Nyxs' window draws it: its colors and frosted glass
 * (`paintModTheme`, as `useMods` does) and its picture behind the whole window (`ModBackdrop`). The
 * window has no session, so no mod's own look can take its place. The start adds the veil behind
 * its column, and an open project's chat column its own ground (videoApp.css).
 */
export function ThemeScene() {
  const custom = useCustomTheme();
  // Before paint, so the window never shows in the plain palette first.
  useLayoutEffect(() => {
    paintModTheme(custom?.theme ?? null);
  }, [custom]);
  if (!custom) return null;
  const { Backdrop } = custom;
  return (
    <Suspense fallback={null}>
      <Backdrop />
    </Suspense>
  );
}
