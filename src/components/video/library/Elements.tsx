import { Square, Type } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { newId, type Clip, type Composition } from "@/lib/video/timelineSchema";
import { getPlayhead, timelineActions, useTimelineStore } from "@/lib/video/timelineStore";
import { setClipDragData } from "../timeline/dnd";

/** Ready-made clips: a title and a shape, sized for the composition. */
function elementClip(kind: "text" | "shape", comp: Composition, title: string): Clip {
  const base = { id: newId("clip"), from: 0, durationInFrames: Math.round(comp.fps * 3) };
  if (kind === "text") {
    return {
      ...base,
      type: "text",
      name: title,
      text: title,
      style: { fontFamily: "Inter", fontSize: Math.round(comp.height / 12), fontWeight: 700, color: "#ffffff", align: "center" },
      animation: { in: { kind: "slide-up", durationInFrames: Math.round(comp.fps / 2) } },
    };
  }
  const size = Math.round(Math.min(comp.width, comp.height) / 3);
  return { ...base, type: "shape", shape: "rect", fill: "#3b82f6", width: size, height: size, radius: Math.round(size / 12) };
}

/** A plain title and a shape, to add at the playhead or drag to a track. */
export function Elements() {
  const t = useTranslations().videoPanel;
  const comp = useTimelineStore((s) => s.timeline?.compositions.find((c) => c.id === s.compositionId) ?? null);
  if (!comp) return null;
  const items = [
    { kind: "text" as const, label: t.text, icon: <Type className="h-3.5 w-3.5" /> },
    { kind: "shape" as const, label: t.shapeRect, icon: <Square className="h-3.5 w-3.5" /> },
  ];
  return (
    <div className="flex gap-1.5">
      {items.map((it) => (
        <button
          key={it.kind}
          type="button"
          draggable
          onDragStart={(e) => setClipDragData(e.dataTransfer, elementClip(it.kind, comp, t.defaultTitle))}
          onClick={() => timelineActions.placeClip({ ...elementClip(it.kind, comp, t.defaultTitle), from: getPlayhead() }, null)}
          data-tooltip={t.addToTimeline}
          className="flex h-8 min-w-0 flex-1 cursor-grab items-center justify-center gap-1.5 rounded-[6px] bg-bg-200 px-2 text-[12px] font-medium text-text-100 hover:bg-bg-300 active:cursor-grabbing"
        >
          {it.icon}
          <span className="truncate">{it.label}</span>
        </button>
      ))}
    </div>
  );
}
