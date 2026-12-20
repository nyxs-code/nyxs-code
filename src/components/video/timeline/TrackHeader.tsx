import { memo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { EyeOff, Film, Layers, Lock, Mic, Music, Type, Volume2, VolumeX } from "lucide-react";
import type { Track } from "@/lib/video/timelineSchema";
import type { Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DRAG_THRESHOLD_PX, isMusic } from "./geometry";

const KIND_ICON = { video: Film, audio: Mic, text: Type, overlay: Layers } as const;

/** Tall enough for the mute button under the icon. */
const ROOM_FOR_MUTE = 44;

export interface TrackHeaderProps {
  track: Track;
  height: number;
  selected: boolean;
  editing: boolean;
  t: Translations["videoTimeline"];
  onSelect(trackId: string): void;
  onEdit(trackId: string | null): void;
  onRename(trackId: string, name: string): void;
  onToggle(trackId: string, flag: "hidden" | "muted" | "locked"): void;
  onReorderStart(e: ReactPointerEvent, trackId: string): void;
  onResizeStart(e: ReactPointerEvent, trackId: string): void;
  onResetHeight(trackId: string): void;
  /** Its options, from a right click or from its icon. */
  onMenu(trackId: string, x: number, y: number): void;
}

/** A track's icon: click for its options, drag to move it over another track. What is switched
 *  off (hidden, muted, locked) shows under it. */
export const TrackHeader = memo(function TrackHeader(p: TrackHeaderProps) {
  const { track, t } = p;
  const Icon = track.kind === "audio" && track.clips.length > 0 && track.clips.every(isMusic) ? Music : KIND_ICON[track.kind];
  const hasAudio = track.kind === "audio" || track.kind === "video";
  const states = [
    track.hidden && { flag: "hidden" as const, icon: EyeOff, label: t.showTrack },
    track.muted && { flag: "muted" as const, icon: VolumeX, label: t.unmuteTrack },
    track.locked && { flag: "locked" as const, icon: Lock, label: t.unlockTrack },
  ].filter((s) => !!s);
  // A drag ends over the same icon, as the row moved with it: that release isn't a click.
  const pressedAt = useRef({ x: 0, y: 0 });
  return (
    <div
      className={cn("group/header relative flex select-none items-center justify-center bg-bg-100", p.editing && "z-30")}
      style={{ height: p.height }}
      onPointerDown={() => p.onSelect(track.id)}
      onContextMenu={(e: ReactMouseEvent) => {
        e.preventDefault();
        p.onMenu(track.id, e.clientX, e.clientY);
      }}
    >
      <div className={cn("flex h-[calc(100%-8px)] w-9 flex-col items-center justify-center gap-0.5 rounded-[6px]", p.selected ? "bg-bg-200 text-text-100" : "text-text-300")}>
        <button
          type="button"
          aria-label={t.trackOptions.replace("{name}", track.name)}
          aria-haspopup="menu"
          data-tooltip={track.name}
          onPointerDown={(e) => {
            pressedAt.current = { x: e.clientX, y: e.clientY };
            p.onReorderStart(e, track.id);
          }}
          onClick={(e) => {
            if (e.detail > 0 && Math.hypot(e.clientX - pressedAt.current.x, e.clientY - pressedAt.current.y) >= DRAG_THRESHOLD_PX) return;
            const r = e.currentTarget.getBoundingClientRect();
            p.onMenu(track.id, r.right + 6, r.top);
          }}
          className="flex h-6 w-7 shrink-0 cursor-grab items-center justify-center rounded-[5px] hover:bg-bg-300 hover:text-text-100"
        >
          <Icon className="h-[15px] w-[15px]" aria-hidden />
        </button>
        {states.length > 0 ? (
          <span className="flex">
            {states.map(({ flag, icon, label }) => (
              <StateButton key={flag} label={label} icon={icon} on onClick={() => p.onToggle(track.id, flag)} />
            ))}
          </span>
        ) : (
          hasAudio &&
          p.height >= ROOM_FOR_MUTE && (
            <span className="hidden group-hover/header:flex">
              <StateButton label={t.muteTrack} icon={Volume2} onClick={() => p.onToggle(track.id, "muted")} />
            </span>
          )
        )}
      </div>
      {p.editing && (
        <div className="absolute left-1.5 top-1/2 w-[180px] -translate-y-1/2">
          <NameInput name={track.name} onDone={(name) => (name === null ? p.onEdit(null) : p.onRename(track.id, name))} />
        </div>
      )}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={t.resizeTrack}
        className="absolute inset-x-0 bottom-0 h-[5px] cursor-row-resize hover:bg-accent/40"
        onPointerDown={(e) => {
          e.stopPropagation();
          p.onResizeStart(e, track.id);
        }}
        onDoubleClick={() => p.onResetHeight(track.id)}
      />
    </div>
  );
});

function StateButton({ on, label, onClick, icon: Icon }: { on?: boolean; label: string; onClick(): void; icon: typeof EyeOff }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={!!on}
      data-tooltip={label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
      className={cn("flex h-4 w-4 items-center justify-center rounded-[4px] hover:bg-bg-300", on ? "text-accent" : "text-text-400 hover:text-text-100")}
    >
      <Icon className="h-3 w-3" />
    </button>
  );
}

function NameInput({ name, onDone }: { name: string; onDone(name: string | null): void }) {
  const [value, setValue] = useState(name);
  return (
    <input
      autoFocus
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") onDone(value);
        if (e.key === "Escape") onDone(null);
      }}
      onBlur={() => onDone(value)}
      className="h-7 w-full rounded-[6px] border border-accent bg-bg-100 px-2 text-[12px] text-text-100 shadow-lg outline-none"
    />
  );
}
