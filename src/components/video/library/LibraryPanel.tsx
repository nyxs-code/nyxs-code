import type { ReactNode } from "react";
import { Blend, Captions, Folder, Move, Music, Palette, Type, type LucideIcon } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { MediaBin } from "../MediaBin";
import { useRecordPanel } from "../record/recordPanelState";
import { RecordPanel } from "../record/RecordPanel";
import { setLibraryTab, useLibraryTab, type LibraryTab } from "./libraryTab";
import { CaptionsPanel } from "./CaptionsPanel";
import { ColorPanel } from "./ColorPanel";
import { MotionPanel } from "./MotionPanel";
import { SoundsPanel } from "./SoundsPanel";
import { TextsPanel } from "./TextsPanel";
import { TransitionsPanel } from "./TransitionsPanel";

const ICONS: Record<LibraryTab, LucideIcon> = { media: Folder, sounds: Music, text: Type, captions: Captions, transitions: Blend, motion: Move, color: Palette };

/** The order of the tools: what most videos need first. */
const ORDER: LibraryTab[] = ["media", "sounds", "text", "captions", "transitions", "motion", "color"];

/** The editor's tools, with their names under the icons (a `row` of 32 has only the icon, named on
 *  hover). What one has opens in the panel beside it; the tool that is open folds the panel. */
export function LibraryRail({ row, open, onToggle }: { row: 54 | 44 | 32; open: boolean; onToggle: () => void }) {
  const compact = row === 32;
  const tv = useTranslations().videoPanel;
  const tl = useTranslations().videoLibrary;
  const tab = useLibraryTab();
  const labels: Record<LibraryTab, string> = { media: tv.media, sounds: tl.sounds, text: tl.texts, captions: tl.captions, transitions: tl.transitions, motion: tl.motion, color: tl.color };
  return (
    <div role="tablist" aria-orientation="vertical" className={cn("flex h-full min-h-0 flex-col gap-0.5 overflow-y-auto [scrollbar-width:none]", compact ? "p-1.5" : "p-[5px]")}>
      {ORDER.map((id) => {
        const Icon = ICONS[id];
        const on = open && tab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={on}
            aria-label={labels[id]}
            data-tooltip={compact ? labels[id] : undefined}
            onClick={() => {
              if (!open || on) onToggle();
              setLibraryTab(id);
            }}
            style={{ height: row }}
            className={cn(
              "flex w-full shrink-0 flex-col items-center justify-center rounded-[6px] font-medium transition-colors",
              !compact && (row === 54 ? "gap-[5px] text-[10.5px]" : "gap-[3px] text-[10.5px] leading-none"),
              on ? "bg-bg-200 text-text-100" : "text-text-300 hover:text-text-100",
            )}
          >
            <Icon className={cn(compact ? "h-4 w-4" : "h-[18px] w-[18px]", on && "text-accent")} strokeWidth={1.75} />
            {!compact && <span className="max-w-full truncate">{labels[id]}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** What the chosen tool has: the project's media or one of the ready-made libraries. */
export function LibraryPanel({ workspace, slug }: { workspace: string; slug: string }) {
  const tab = useLibraryTab();
  const recording = useRecordPanel().open;
  const panels: Record<LibraryTab, () => ReactNode> = {
    media: () => (recording ? <RecordPanel workspace={workspace} slug={slug} /> : <MediaBin workspace={workspace} slug={slug} />),
    sounds: () => <SoundsPanel />,
    text: () => <TextsPanel />,
    captions: () => <CaptionsPanel workspace={workspace} slug={slug} />,
    transitions: () => <TransitionsPanel />,
    motion: () => <MotionPanel />,
    color: () => <ColorPanel />,
  };
  return <div className="h-full min-h-0">{panels[tab]()}</div>;
}
