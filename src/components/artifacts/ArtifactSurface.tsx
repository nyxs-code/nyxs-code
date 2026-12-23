import type { CSSProperties, ReactNode } from "react";
import { useUserTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/**
 * Where an artifact shows (its new chat, the side panel): in the user's own colors and on a solid
 * ground, never in a plugin's. The palette is set again here, over the one a plugin puts on the
 * app, and the ground covers the panel's frosted glass; the rest of the window keeps the theme. Its
 * mode, light or dark, is the window's (userTheme).
 */
export function ArtifactSurface({ className, children }: { className?: string; children: ReactNode }) {
  const { mode, vars } = useUserTheme();
  return (
    <div data-artifact-surface className={cn("bg-bg-0 text-text-100", mode === "dark" && "dark", className)} style={{ ...vars, colorScheme: mode } as CSSProperties}>
      {children}
    </div>
  );
}
