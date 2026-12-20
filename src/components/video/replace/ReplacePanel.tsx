import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Upload, X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { canReplace, clipsWithSameFile, isMediaClip, type MediaClip } from "@/lib/video/replaceClip";
import { assetFramesInComp, locateClip } from "@/lib/video/timelineOps";
import type { Asset } from "@/lib/video/timelineSchema";
import { useComposition, useTimeline } from "@/lib/video/timelineStore";
import { Button } from "@/components/ui/button";
import { ClipIcon } from "../ClipIcon";
import { Toggle } from "../inspector/fields";
import { hasOsFiles, pathsOfDroppedFiles } from "../media";
import { formatDuration } from "../timecode";
import { useAssetThumbnail } from "../useAssetThumbnail";
import { closeReplace, replaceWith, replaceWithFile } from "./replaceActions";
import { focusTimeline } from "./clipElement";
import { secondsText } from "./seconds";

const PICTURES = ["mp4", "mov", "webm", "mkv", "avi", "m4v", "png", "jpg", "jpeg", "gif", "webp", "svg"];
const SOUNDS = ["mp3", "wav", "m4a", "aac", "ogg", "flac", "mp4", "mov", "webm", "mkv", "m4v"];

/** Chooses the file a clip will play instead of its own: one of the project's, or one from disk. */
export function ReplacePanel({ clipId, x, y, workspace, slug }: { clipId: string; x: number; y: number; workspace: string; slug: string }) {
  const comp = useComposition();
  const loc = comp ? locateClip(comp, clipId) : null;
  // Deleted, or its track locked, while the panel was open (the agent works on the same video).
  const gone = !loc || loc.track.locked || !isMediaClip(loc.clip);
  useEffect(() => {
    if (gone) closeReplace();
  }, [gone]);
  if (!comp || gone) return null;
  return <Panel key={clipId} clip={loc.clip as MediaClip} x={x} y={y} workspace={workspace} slug={slug} />;
}

function Panel({ clip, x, y, workspace, slug }: { clip: MediaClip; x: number; y: number; workspace: string; slug: string }) {
  const t = useTranslations().videoPanel;
  const timeline = useTimeline();
  const comp = useComposition()!;
  const ref = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  const [dropping, setDropping] = useState(false);
  const track = locateClip(comp, clip.id)!.track;
  const own = timeline?.assets.find((a) => a.id === clip.assetId);
  const choices = (timeline?.assets ?? []).filter((a) => a.id !== clip.assetId && canReplace(track, clip, a.kind));
  const others = clipsWithSameFile(comp, clip.id);
  const ids = all ? [clip.id, ...others] : [clip.id];

  // Kept inside the window once its size is known, as the context menu is.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
  }, [x, y]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Before the timeline, which would take it to clear the selection.
      e.stopPropagation();
      closeReplace();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      // Back to the button that opened it; from the clip's menu, to the timeline.
      if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
      else focusTimeline(clip.id);
    };
  }, [clip.id]);

  const choose = (asset: Asset) => {
    closeReplace();
    replaceWith(ids, asset.id);
  };
  const pick = async () => {
    const picked = await openDialog({ multiple: false, filters: [{ name: t.media, extensions: clip.type === "audio" ? SOUNDS : PICTURES }] }).catch(() => null);
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    closeReplace();
    void replaceWithFile(ids, async () => [path]);
  };
  const name = clip.name || own?.name || t.clipTypes[clip.type];
  const row = clip.type === "audio";

  return (
    <>
      <div className="fixed inset-0 z-[90]" onPointerDown={closeReplace} aria-hidden />
      <div
        ref={ref}
        role="dialog"
        aria-label={t.replaceTitle.replace("{name}", name)}
        tabIndex={-1}
        data-webview-hole
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          if (!hasOsFiles(e)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          if (!dropping) setDropping(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
        }}
        onDrop={(e) => {
          if (!hasOsFiles(e)) return;
          e.preventDefault();
          // The chat composer listens for drops on the window; this one is for the video.
          e.stopPropagation();
          const files = Array.from(e.dataTransfer.files).slice(0, 1);
          closeReplace();
          void replaceWithFile(ids, () => pathsOfDroppedFiles(workspace, files));
        }}
        className="fixed z-[91] flex max-h-[min(480px,calc(100vh-8px))] w-[min(336px,calc(100vw-8px))] flex-col rounded-[8px] border border-bg-300 bg-bg-100 shadow-lg outline-none"
        style={{ left: x, top: y }}
      >
        <div className="flex h-11 shrink-0 items-center gap-1 pl-3.5 pr-2">
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-text-100">{t.replaceTitle.replace("{name}", name)}</span>
          <button type="button" onClick={closeReplace} aria-label={t.close} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-200 hover:text-text-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <p className="-mt-1 shrink-0 px-3.5 pb-2.5 text-[11.5px] leading-snug text-text-400">{t.replaceKeeps.replace("{secs}", secondsText(clip.durationInFrames / comp.fps))}</p>
        <div className="min-h-0 overflow-y-auto px-3.5 pb-3 custom-scrollbar">
          {choices.length === 0 ? (
            <p className="rounded-[6px] bg-bg-200/60 px-3 py-4 text-center text-[12px] leading-snug text-text-300">{t.replaceNoOther}</p>
          ) : (
            <div className={row ? "space-y-0.5" : "grid grid-cols-3 gap-x-2 gap-y-2.5 p-[2px]"}>
              {choices.map((a) => (
                <Choice key={a.id} asset={a} row={row} short={assetFramesInComp(a, comp.fps) < clip.durationInFrames} workspace={workspace} slug={slug} onChoose={() => choose(a)} />
              ))}
            </div>
          )}
        </div>
        {others.length > 0 && (
          <div className="flex shrink-0 items-center gap-2 border-t border-bg-300/50 px-3.5 py-2">
            <span className="min-w-0 flex-1 text-[12px] leading-snug text-text-200">{(others.length === 1 ? t.replaceAllOne : t.replaceAll).replace("{n}", String(others.length))}</span>
            <Toggle on={all} onChange={setAll} label={(others.length === 1 ? t.replaceAllOne : t.replaceAll).replace("{n}", String(others.length))} />
          </div>
        )}
        <div className="flex shrink-0 items-center gap-2 border-t border-bg-300/50 px-3.5 py-2.5">
          <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={() => void pick()}>
            <Upload className="h-3.5 w-3.5 text-text-300" />
            {t.replacePick}
          </Button>
          <span className="ml-auto min-w-0 truncate text-[11.5px] text-text-400">{t.replaceDropHere}</span>
        </div>
        {dropping && <div className="pointer-events-none absolute inset-1 rounded-[6px] border-2 border-dashed border-accent/60 bg-accent/5" />}
      </div>
    </>
  );
}

/** One file of the project: a picture, or a line for a sound. A length in amber is shorter than the clip. */
function Choice({ asset, row, short, workspace, slug, onChoose }: { asset: Asset; row: boolean; short: boolean; workspace: string; slug: string; onChoose: () => void }) {
  const t = useTranslations().videoPanel;
  const thumb = useAssetThumbnail(workspace, slug, row ? undefined : asset);
  const length = asset.durationInFrames && asset.kind !== "image" ? formatDuration(asset.durationInFrames, asset.fps ?? 30) : null;
  const label = [asset.name, length, short ? t.replaceShorterThan : null].filter(Boolean).join(", ");
  if (row) {
    return (
      <button type="button" aria-label={label} onClick={onChoose} className="flex h-8 w-full items-center gap-2 rounded-[6px] px-1.5 text-left text-[12px] text-text-200 outline-none hover:bg-bg-200 focus-visible:bg-bg-200">
        <ClipIcon type={asset.kind === "audio" ? "audio" : "video"} className="h-3.5 w-3.5 shrink-0 text-text-400" />
        <span className="min-w-0 flex-1 truncate">{asset.name}</span>
        {length && <span className={cn("shrink-0 text-[11px] tabular-nums", short ? "text-warning" : "text-text-400")}>{length}</span>}
      </button>
    );
  }
  return (
    <button type="button" aria-label={label} onClick={onChoose} className="group min-w-0 text-left outline-none">
      <span className="relative block aspect-[16/10] overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-200))] group-hover:ring-2 group-hover:ring-accent group-focus-visible:ring-2 group-focus-visible:ring-accent">
        {thumb ? (
          <img src={thumb} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <span className="absolute inset-0 flex items-center justify-center">
            <ClipIcon type={asset.kind === "image" ? "image" : "video"} className="h-5 w-5 text-text-400" />
          </span>
        )}
        {length && (
          <span className={cn("absolute bottom-[5px] right-[5px] rounded-[4px] px-[5px] py-px text-[10.5px] font-semibold tabular-nums", short ? "bg-[#e5b25d] text-[#2a1c02]" : "bg-black/60 text-white")}>{length}</span>
        )}
      </span>
      <span className="mt-[5px] block truncate text-[11.5px] text-text-200 group-hover:text-text-100">{asset.name}</span>
    </button>
  );
}

