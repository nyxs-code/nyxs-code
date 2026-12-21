import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Check, Loader2, Plus, RectangleVertical, Trash2, Upload } from "lucide-react";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import type { Asset } from "@/lib/video/timelineSchema";
import { useLightCopy } from "@/lib/video/lightCopies";
import { getPlayhead, getTimelineState, timelineActions, useComposition, useTimelineStore } from "@/lib/video/timelineStore";
import { importMedia } from "@/lib/video/videoApi";
import { assetUses, removeAssets } from "@/lib/video/removeAssets";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { droppedSubtitles, importSubtitles } from "./library/captionLanguageActions";
import { FilterChip, PanelHeader, PanelSearch } from "./library/PanelChrome";
import { setAssetDragData } from "./timeline/dnd";
import { ContextMenu, type MenuItem } from "./timeline/TimelineMenus";
import { openRecordPanel } from "./record/recordPanelState";
import { useAskedPanel } from "./editorOpening";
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
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useAskedPanel("search", () => searchRef.current?.focus());
  const [selected, setSelected] = useState<ReadonlySet<string>>(NONE);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  const [asking, setAsking] = useState<string[] | null>(null);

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
  const order = [...pictures, ...others].map((a) => a.id);
  // What was removed, by an undo elsewhere or the agent, is no longer selected.
  const picked = order.filter((id) => selected.has(id));

  /** A click picks one, Ctrl adds or takes one out, Shift picks the run from the last click. */
  const select = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && anchor && order.includes(anchor)) {
      const [a, b] = [order.indexOf(anchor), order.indexOf(id)].sort((x, y) => x - y);
      setSelected(new Set(order.slice(a, b + 1)));
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (!next.delete(id)) next.add(id);
      setSelected(next);
    } else setSelected(new Set([id]));
    setAnchor(id);
  };

  const openMenu = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    // On a picked card it acts on all the picked ones; on another, on that one alone.
    const ids = selected.has(id) ? picked : [id];
    if (!selected.has(id)) {
      setSelected(new Set([id]));
      setAnchor(id);
    }
    setMenu({ x: e.clientX, y: e.clientY, ids });
  };

  /** Removes at once what no clip plays; otherwise the dialog says what goes with it first. */
  const askRemove = (ids: string[]) => {
    const tl = getTimelineState().timeline;
    if (!tl || !ids.length) return;
    const uses = assetUses(tl, ids);
    if (uses.clipIds.length || uses.fontTexts) setAsking(ids);
    else remove(ids);
  };

  const remove = (ids: string[]) => {
    // One step of undo: Ctrl+Z brings the media back with its clips where they were.
    timelineActions.apply((tl) => removeAssets(tl, ids).timeline);
    setSelected(NONE);
    setAnchor(null);
    // The card under the focus is gone: without this Ctrl+Z would find no one to take it.
    listRef.current?.focus({ preventScroll: true });
  };

  const menuItems = (ids: string[]): (MenuItem | null)[] => {
    const one = ids.length === 1 ? assets.find((a) => a.id === ids[0]) : undefined;
    return [
      ...(one && one.kind !== "font" ? [{ label: t.addToTimeline, icon: Plus, onSelect: () => addAtPlayhead(one) }, null] : []),
      { label: t.removeMedia, icon: Trash2, kbd: "Del", danger: true, onSelect: () => askRemove(ids) },
    ];
  };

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
          <PanelSearch inputRef={searchRef} value={query} onChange={setQuery} placeholder={t.filterPlaceholder} clearLabel={t.searchClear} />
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
      {error && <p role="alert" className="mx-3 mb-2 rounded-[6px] bg-red-500/10 px-2 py-1.5 text-[11.5px] leading-snug text-red-600 dark:text-red-400">{error}</p>}
      {importing > 0 && <p className="mx-3 mb-2 text-[11.5px] text-text-400">{t.importing.replace("{n}", String(importing))}</p>}
      {searching && (
        <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
          <FootageResults workspace={workspace} slug={slug} assets={assets} comp={comp} words={words} />
        </div>
      )}
      <div
        ref={listRef}
        tabIndex={-1}
        className={cn("min-h-0 flex-1 overflow-y-auto px-3 pb-3 outline-none custom-scrollbar", searching && "hidden")}
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelected(NONE);
        }}
        onKeyDown={(e) => {
          if ((e.key === "Delete" || e.key === "Backspace") && picked.length && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            askRemove(picked);
          } else if (e.key === "Escape" && picked.length) {
            e.preventDefault();
            e.stopPropagation();
            setSelected(NONE);
          }
        }}
      >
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
                    <AssetTile key={a.id} asset={a} used={used.has(a.id)} picked={selected.has(a.id)} workspace={workspace} slug={slug} onPick={(e) => select(e, a.id)} onMenu={(e) => openMenu(e, a.id)} />
                  ))}
                </div>
              </div>
            )}
            {others.length > 0 && (
              <div className={cn("-mx-1.5", pictures.length > 0 && "mt-3")}>
                {others.map((a) => (
                  <AssetRow key={a.id} asset={a} used={used.has(a.id)} picked={selected.has(a.id)} onPick={(e) => select(e, a.id)} onMenu={(e) => openMenu(e, a.id)} />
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
      {/* On the body: the cards sit in containers, which would hold a fixed menu inside them. */}
      {menu && createPortal(<ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.ids)} onClose={() => setMenu(null)} />, document.body)}
      {asking && <RemoveDialog ids={asking} onCancel={() => setAsking(null)} onConfirm={() => {
        setAsking(null);
        remove(asking);
      }} />}
    </div>
  );
}

const EMPTY: Asset[] = [];
const NONE: ReadonlySet<string> = new Set();

/** Says what goes with the media before it's removed: its clips, and the texts left without their font. */
function RemoveDialog({ ids, onConfirm, onCancel }: { ids: string[]; onConfirm(): void; onCancel(): void }) {
  const t = useTranslations().videoPanel;
  const tl = getTimelineState().timeline;
  const uses = tl ? assetUses(tl, ids) : { clipIds: [], fontTexts: 0 };
  const name = ids.length === 1 ? tl?.assets.find((a) => a.id === ids[0])?.name : undefined;
  const n = uses.clipIds.length;
  const clips = !n ? "" : name !== undefined ? (n === 1 ? t.removeMediaUsedOne : t.removeMediaUsed) : n === 1 ? t.removeMediaManyUsedOne : t.removeMediaManyUsed;
  const fonts = uses.fontTexts ? t.removeMediaFont.replace("{n}", String(uses.fontTexts)) : "";
  return (
    <ConfirmDialog
      title={name !== undefined ? t.removeMediaTitle.replace("{name}", name) : t.removeMediaTitleMany.replace("{n}", String(ids.length))}
      message={[clips.replace("{n}", String(n)), fonts].filter(Boolean).join(" ")}
      confirmLabel={t.removeConfirm}
      cancelLabel={t.cancel}
      danger
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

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
function AssetRow({ asset, used, picked, onPick, onMenu }: { asset: Asset; used: boolean } & Pickable) {
  const t = useTranslations().videoPanel;
  const placeable = asset.kind !== "font";
  return (
    <div
      draggable={placeable}
      onDragStart={(e) => setAssetDragData(e.dataTransfer, asset.id)}
      onDoubleClick={placeable ? () => addAtPlayhead(asset) : undefined}
      onClick={onPick}
      onContextMenu={onMenu}
      data-picked={picked || undefined}
      className={cn(
        "group flex h-8 items-center gap-2 rounded-[6px] px-1.5 text-[12px] text-text-200",
        picked ? "bg-accent/12" : "hover:bg-bg-200/70",
        placeable && "cursor-grab active:cursor-grabbing",
      )}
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

interface Pickable {
  picked: boolean;
  onPick(e: React.MouseEvent): void;
  onMenu(e: React.MouseEvent): void;
}

function AssetTile({ asset, used, picked, onPick, onMenu, workspace, slug }: { asset: Asset; used: boolean; workspace: string; slug: string } & Pickable) {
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
      onClick={onPick}
      onContextMenu={onMenu}
      data-picked={picked || undefined}
      className="group min-w-0 cursor-grab active:cursor-grabbing"
    >
      <div
        className={cn(
          "relative aspect-[16/10] overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-200))]",
          picked ? "ring-2 ring-accent" : "group-hover:ring-1 group-hover:ring-text-400",
        )}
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
