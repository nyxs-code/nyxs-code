import { useEffect, useMemo, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Check, Loader2, Plus, RectangleVertical, Upload } from "lucide-react";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import type { Asset } from "@/lib/video/timelineSchema";
import { useLightCopy } from "@/lib/video/lightCopies";
import { getPlayhead, timelineActions, useComposition, useTimelineStore } from "@/lib/video/timelineStore";
import { importMedia } from "@/lib/video/videoApi";
import { Button } from "@/components/ui/button";
import { droppedSubtitles, importSubtitles } from "./library/captionLanguageActions";
import { FilterChip, PanelHeader, PanelSearch } from "./library/PanelChrome";
import { setAssetDragData } from "./timeline/dnd";
import { openRecordPanel } from "./record/recordPanelState";
import { FootageResults } from "./search/FootageResults";
import { longEnough, openShorts } from "./shorts/shortsActions";
import { ClipIcon } from "./ClipIcon";
import { hasOsFiles, pathsOfDroppedFiles, withAssets } from "./media";
import { formatDuration } from "./timecode";
import { useAssetPreview } from "./useAssetPreview";
import { useAssetThumbnail } from "./useAssetThumbnail";

type Filter = "all" | Asset["kind"];

const MEDIA_EXTENSIONS = ["mp4", "mov", "webm", "mkv", "avi", "m4v", "png", "jpg", "jpeg", "gif", "webp", "svg", "mp3", "wav", "m4a", "aac", "ogg", "flac", "ttf", "otf", "woff", "woff2"];

/** The left column: the project's media, to import and drag onto the timeline. */
export function MediaBin({ workspace, slug }: { workspace: string; slug: string }) {
  const { videoPanel: t, videoRecord: tr } = useTranslations();
  const assets = useTimelineStore((s) => s.timeline?.assets ?? EMPTY);
  const comp = useComposition();
  const tracks = comp?.tracks;
  const used = useMemo(() => new Set(tracks?.flatMap((tr) => tr.clips.flatMap((c) => ("assetId" in c ? [c.assetId] : [])))), [tracks]);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [words, setWords] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setWords(query.trim()), query.trim() ? PAUSE_MS : 0);
    return () => clearTimeout(timer);
  }, [query]);
  const searching = assets.length > 0 && !!words && !!query.trim();
  const [importing, setImporting] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);

  const runImport = async (getPaths: () => Promise<string[]>) => {
    setError(null);
    try {
      const paths = await getPaths();
      if (!paths.length) return;
      setImporting(paths.length);
      const added = await importMedia(workspace, slug, paths);
      if (added.length) timelineActions.apply((tl) => withAssets(tl, added));
    } catch (e) {
      setError(t.importFailed.replace("{error}", describeError(e, getTranslations(getLanguage()))));
    } finally {
      setImporting(0);
    }
  };

  const pick = () =>
    runImport(async () => {
      const picked = await openDialog({ multiple: true, filters: [{ name: t.media, extensions: MEDIA_EXTENSIONS }] });
      if (!picked) return [];
      return Array.isArray(picked) ? picked : [picked];
    });

  const counts = { all: assets.length, video: 0, image: 0, audio: 0, font: 0 } as Record<Filter, number>;
  for (const a of assets) counts[a.kind]++;
  const shown = assets.filter((a) => filter === "all" || a.kind === filter);
  // What can be seen as a picture is a tile; a sound or a font says more as a line with its name.
  const pictures = shown.filter((a) => a.kind === "video" || a.kind === "image");
  const others = shown.filter((a) => a.kind === "audio" || a.kind === "font");
  const filters: { id: Filter; label: string }[] = [
    { id: "all", label: t.filterAll },
    { id: "video", label: t.filterVideo },
    { id: "image", label: t.filterImage },
    { id: "audio", label: t.filterAudio },
    { id: "font", label: t.filterFont },
  ];

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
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
        setDropping(false);
        if (!hasOsFiles(e)) return;
        e.preventDefault();
        // The chat composer listens for drops on the window; this one is for the video.
        e.stopPropagation();
        const files = Array.from(e.dataTransfer.files);
        // Subtitles aren't media: they go to their own tab, as when they're dropped on the timeline.
        const subtitles = droppedSubtitles(files);
        if (subtitles) return void importSubtitles(subtitles);
        void runImport(() => pathsOfDroppedFiles(workspace, files));
      }}
    >
      <div className="@container shrink-0">
        <PanelHeader title={t.media}>
          <Button variant="ghost" aria-label={tr.record} className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={() => openRecordPanel()}>
            <span aria-hidden className="h-2 w-2 rounded-full bg-red-600" />
            <span className="hidden @[250px]:inline">{tr.record}</span>
          </Button>
          <Button variant="ghost" className="shrink-0 bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={() => void pick()} disabled={importing > 0}>
            {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5 text-text-300" />}
            {t.import}
          </Button>
        </PanelHeader>
      </div>
      {assets.length > 0 && (
        <div className="shrink-0 space-y-2 px-3 pb-2.5">
          <PanelSearch value={query} onChange={setQuery} placeholder={t.filterPlaceholder} clearLabel={t.searchClear} />
          {!searching && (
            <div className="flex flex-wrap gap-1">
              {filters
                .filter((f) => f.id === "all" || counts[f.id] > 0 || filter === f.id)
                .map((f) => (
                  <FilterChip key={f.id} on={filter === f.id} label={f.label} count={f.id === "all" ? undefined : counts[f.id]} onClick={() => setFilter(f.id)} />
                ))}
            </div>
          )}
        </div>
      )}
      {error && <p className="mx-3 mb-2 rounded-[6px] bg-red-500/10 px-2 py-1.5 text-[11.5px] leading-snug text-red-600 dark:text-red-400">{error}</p>}
      {importing > 0 && <p className="mx-3 mb-2 text-[11.5px] text-text-400">{t.importing.replace("{n}", String(importing))}</p>}
      {searching && (
        <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
          <FootageResults workspace={workspace} slug={slug} assets={assets} comp={comp} words={words} />
        </div>
      )}
      <div className={cn("min-h-0 flex-1 overflow-y-auto px-3 pb-3 custom-scrollbar", searching && "hidden")}>
        {assets.length === 0 ? (
          <button
            type="button"
            onClick={() => void pick()}
            className="flex w-full flex-col items-center gap-1.5 rounded-[8px] border border-dashed border-bg-300 px-3 py-10 text-center hover:border-text-400"
          >
            <Upload className="h-4 w-4 text-text-400" />
            <span className="text-[12.5px] text-text-200">{t.emptyMedia}</span>
            <span className="text-[11.5px] leading-snug text-text-400">{t.emptyMediaHint}</span>
          </button>
        ) : (
          <>
            {pictures.length > 0 && (
              <div className="@container">
                <div className="grid grid-cols-2 gap-x-2 gap-y-2.5 @[400px]:grid-cols-3">
                  {pictures.map((a) => (
                    <AssetTile key={a.id} asset={a} used={used.has(a.id)} workspace={workspace} slug={slug} />
                  ))}
                </div>
              </div>
            )}
            {others.length > 0 && (
              <div className={cn("-mx-1.5", pictures.length > 0 && "mt-3")}>
                {others.map((a) => (
                  <AssetRow key={a.id} asset={a} used={used.has(a.id)} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
      {dropping && (
        <div className="pointer-events-none absolute inset-1 flex items-center justify-center rounded-[8px] border-2 border-dashed border-accent/60 bg-accent/5">
          <span className="text-[12.5px] text-text-200">{t.dropHere}</span>
        </div>
      )}
    </div>
  );
}

const EMPTY: Asset[] = [];

/** A pause this long while typing is the end of a word or of the search: typing never waits for results. */
const PAUSE_MS = 180;

const addAtPlayhead = (asset: Asset) => void timelineActions.placeAsset(asset.id, null, getPlayhead());

function UsedMark() {
  const t = useTranslations().videoPanel;
  return (
    <span role="img" aria-label={t.inUse} className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-accent text-bg-0">
      <Check className="h-3 w-3" strokeWidth={2.5} />
    </span>
  );
}

function AddButton({ asset, className }: { asset: Asset; className?: string }) {
  const t = useTranslations().videoPanel;
  return (
    <button
      type="button"
      onClick={() => addAtPlayhead(asset)}
      aria-label={t.addToTimeline}
      data-tooltip={t.addToTimeline}
      className={cn("items-center justify-center rounded-[4px]", className)}
    >
      <Plus className="h-3.5 w-3.5" />
    </button>
  );
}

/** An effect lasts less than the second a clock counts in. */
const soundLength = (secs: number) =>
  secs < 10 ? `${secs.toLocaleString(getLanguage(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s` : formatDuration(secs, 1);

/** A sound or a font, in a line. */
function AssetRow({ asset, used }: { asset: Asset; used: boolean }) {
  const t = useTranslations().videoPanel;
  const placeable = asset.kind !== "font";
  return (
    <div
      draggable={placeable}
      onDragStart={(e) => setAssetDragData(e.dataTransfer, asset.id)}
      onDoubleClick={placeable ? () => addAtPlayhead(asset) : undefined}
      className={cn("group flex h-8 items-center gap-2 rounded-[6px] px-1.5 text-[12px] text-text-200 hover:bg-bg-200/70", placeable && "cursor-grab active:cursor-grabbing")}
    >
      <span className="flex h-5 w-5 shrink-0 items-center justify-center text-text-400">
        {asset.kind === "font" ? <span className="text-[13px] leading-none" style={{ fontFamily: asset.name }}>Aa</span> : <ClipIcon type={asset.kind} className="h-3.5 w-3.5" />}
      </span>
      <span className="min-w-0 flex-1 truncate">{asset.name}</span>
      {used && <Check role="img" aria-label={t.inUse} className="h-3.5 w-3.5 shrink-0 text-accent" />}
      {asset.durationInFrames ? <span className={cn("shrink-0 text-[11px] tabular-nums text-text-400", placeable && "group-hover:hidden")}>{soundLength(asset.durationInFrames / (asset.fps ?? 30))}</span> : null}
      {placeable && <AddButton asset={asset} className="hidden h-5 w-5 shrink-0 text-text-100 hover:bg-bg-300 group-hover:flex" />}
    </div>
  );
}

function AssetTile({ asset, used, workspace, slug }: { asset: Asset; used: boolean; workspace: string; slug: string }) {
  const thumb = useAssetThumbnail(workspace, slug, asset);
  const preview = useAssetPreview(workspace, slug, asset);
  const t = useTranslations().videoPanel;
  const copy = useLightCopy(workspace, slug, asset.id);
  const making = copy?.state === "making" ? Math.round(copy.progress * 100) : null;
  const fps = asset.fps ?? 30;
  const seconds = asset.kind === "video" && asset.durationInFrames ? asset.durationInFrames / fps : 0;
  // Scrub the card like a filmstrip: the frame under the pointer, without adding the clip.
  const scrub = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!seconds) return;
    const box = e.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    preview.request(Math.min(share * seconds, seconds - 1 / fps));
  };
  return (
    <div
      draggable
      onDragStart={(e) => setAssetDragData(e.dataTransfer, asset.id)}
      onDoubleClick={() => addAtPlayhead(asset)}
      className="group min-w-0 cursor-grab active:cursor-grabbing"
    >
      <div
        className="relative aspect-[16/10] overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-200))] group-hover:ring-1 group-hover:ring-text-400"
        onPointerMove={seconds ? scrub : undefined}
        onPointerLeave={seconds ? preview.reset : undefined}
      >
        {thumb ? (
          <img src={thumb} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <span className="absolute inset-0 flex items-center justify-center">
            <ClipIcon type={asset.kind === "video" ? "video" : "image"} className="h-5 w-5 text-text-400" />
          </span>
        )}
        {preview.url && <img src={preview.url} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />}
        {used && <span className="absolute left-[5px] top-[5px]"><UsedMark /></span>}
        {making !== null && (
          <span role="progressbar" aria-label={t.lightMaking} aria-valuenow={making} data-tooltip={t.lightMaking} className="absolute inset-x-0 bottom-0 h-[3px] bg-black/50">
            <span className="block h-full bg-accent transition-[width]" style={{ width: `${making}%` }} />
          </span>
        )}
        {asset.kind === "video" && asset.durationInFrames ? (
          <span className="absolute bottom-[5px] right-[5px] rounded-[4px] bg-black/60 px-[5px] py-px text-[10.5px] font-semibold tabular-nums text-white">
            {formatDuration(asset.durationInFrames, fps)}
          </span>
        ) : null}
        {longEnough(asset) && (
          <button
            type="button"
            onClick={() => void openShorts(asset.id)}
            aria-label={t.shortsMenu}
            data-tooltip={t.shortsMenu}
            className="absolute bottom-[5px] left-[5px] hidden h-5 w-5 items-center justify-center rounded-[4px] bg-black/60 text-white hover:bg-black/80 focus-visible:flex group-hover:flex"
          >
            <RectangleVertical className="h-3.5 w-3.5" />
          </button>
        )}
        <AddButton asset={asset} className="absolute right-[5px] top-[5px] hidden h-5 w-5 bg-black/60 text-white hover:bg-black/80 group-hover:flex" />
      </div>
      <div className="mt-[5px] truncate text-[11.5px] text-text-200">{asset.name}</div>
    </div>
  );
}
