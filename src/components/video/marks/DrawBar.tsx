import { AnnotationBar } from "@/components/views/AnnotationBar";
import { ANNOT_COLORS, type AnnotShape, type AnnotTool } from "@/lib/annotations";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { MarkTool } from "@/lib/video/marks";
import { clearMarks, removeLastMark, useBarAside, useMarks } from "@/lib/video/marksStore";
import type { Composition } from "@/lib/video/timelineSchema";
import type { PlayerZoom } from "../usePlayer";
import type { Drawing } from "./useDrawing";

/** The bar's tools by their name here; the rest of the bar's aren't for a video. */
const TOOLS: Partial<Record<AnnotTool, MarkTool>> = { arrow: "arrow", ellipse: "circle", rect: "rect", pen: "pen" };
const SHOWN: Record<MarkTool, AnnotShape | "pen"> = { arrow: "arrow", circle: "ellipse", rect: "rect", pen: "pen", number: "step" };
// Black isn't one: on most footage it reads as part of the picture.
const IN_SIGHT = { shapes: ["arrow", "ellipse", "rect"] as const, colors: ANNOT_COLORS.filter((c) => c !== "#1a1a1a") };

/** The tools to draw with, at the bottom of the picture. It hangs from the stage and not from the picture, which
 *  a vertical video makes narrower than the bar. */
export function DrawBar({ drawing, comp, zoom }: { drawing: Drawing; comp: Composition; zoom: PlayerZoom }) {
  const t = useTranslations().videoPanel;
  const aside = useBarAside();
  const drawn = useMarks(drawing.place).length > 0;
  const { tool, setTool, color, setColor } = drawing;
  // The room there is under a picture that is centered in the stage (a size container).
  const under = zoom === "fit" ? `calc((100cqh - min(100cqh, 100cqw * ${comp.height / comp.width})) / 2 + 10px)` : "10px";
  const pick = (next: AnnotTool) => {
    const own = TOOLS[next];
    if (own) setTool(own);
  };
  const shown = SHOWN[tool];
  return (
    <div
      className={cn("pointer-events-none absolute inset-x-2 z-20 flex justify-center", aside && "invisible")}
      style={{ bottom: under }}
    >
      <div className={cn("max-w-full", !aside && "pointer-events-auto")}>
        <AnnotationBar
          pageTools={false}
          inSight={IN_SIGHT}
          addLabel={t.adjustDone}
          tool={shown}
          shape={shown === "pen" ? "arrow" : shown}
          color={color}
          canUndo={drawn}
          canClear={drawn}
          onTool={pick}
          onShape={pick}
          onColor={setColor}
          onUndo={removeLastMark}
          onClear={clearMarks}
          onAddToChat={drawing.stop}
        />
      </div>
    </div>
  );
}
