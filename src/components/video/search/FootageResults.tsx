import { memo, useEffect, useMemo, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { Loader2, Plus } from "lucide-react";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { placeOf, searchNames, searchSaid, stretchOf, type Place, type SaidHit, type Stretch, type TextPart } from "@/lib/video/footageSearch";
import type { Asset, Composition } from "@/lib/video/timelineSchema";
import { getPlayhead, setPlayhead, timelineActions } from "@/lib/video/timelineStore";
import type { PictureMoment } from "@/lib/video/videoApi";
import { ClipIcon } from "../ClipIcon";
import { formatDuration } from "../timecode";
import { setAssetDragData } from "../timeline/dnd";
import { Card, HearingCard, LookingCard, PictureCard, UnheardCard } from "./SearchCards";
import { findAlike, noteWords, refreshLooked, useSearchJobs } from "./searchJobs";
import { placeStretch } from "./stretch";
import { useFootageIndex } from "./useFootageIndex";
import { useMomentPicture } from "./useMomentPicture";

type T = ReturnType<typeof useTranslations>["videoPanel"];

/** The first results shown; "more" shows three times as many. */
const FIRST = 12;
/** The search by picture waits longer than the words': it starts a process. */
const PICTURE_PAUSE_MS = 900;

interface Props {
  workspace: string;
  slug: string;
  assets: readonly Asset[];
  comp: Composition | null;
  /** What was typed, once the typing stopped. */
  words: string;
}

/** What the Media tab shows while something is searched: where it's said, what looks like it and the files
 *  with that name. Nothing is transcribed or looked at until the user says so. */
export function FootageResults({ workspace, slug, assets, comp, words }: Props) {
  const t = useTranslations().videoPanel;
  const jobs = useSearchJobs(workspace, slug);
  const { lines, unheard } = useFootageIndex(workspace, slug, assets, comp, jobs.heard);
  const [most, setMost] = useState({ words, n: FIRST });
  const shown = most.words === words ? most.n : FIRST;
  const said = useMemo(() => (lines ? searchSaid(lines, words, comp, shown) : null), [lines, words, comp, shown]);
  const names = useMemo(() => searchNames(assets, words), [assets, words]);
  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  const pictures = useMemo(() => assets.filter((a) => (a.kind === "video" || a.kind === "image") && !/\.svg$/i.test(a.src)), [assets]);
  const pictureKey = pictures.map((a) => `${a.id}${a.src}`).join("|");
  useEffect(() => void refreshLooked(workspace, slug), [workspace, slug, pictureKey]);
  const toLook = jobs.looked ? pictures.filter((a) => !jobs.looked!.ready.includes(a.id) && !jobs.unreadable.includes(a.id)) : null;
  // Once the user searched by picture and everything was looked at, it costs a second: no button needed.
  const ready = jobs.byPicture && !jobs.looking && jobs.looked?.downloadMb === 0 && toLook?.length === 0;
  useEffect(() => {
    noteWords(workspace, slug, words);
    if (!ready) return;
    const timer = setTimeout(() => void findAlike(workspace, slug, words, assets), PICTURE_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [workspace, slug, words, ready, assets]);
  const alike = jobs.alike?.words === words ? jobs.alike : null;
  // A file deleted or replaced since has nothing to show.
  const moments = alike?.moments.filter((m) => byId.has(m.id) && byId.get(m.id)!.src === alike.sources[m.id]);

  const nothing = said !== null && !said.hits.length && !names.length && !moments?.length;
  return (
    <div className="@container flex min-h-full flex-col pb-3">
      <HearingCard t={t} workspace={workspace} slug={slug} jobs={jobs} byId={byId} />
      <LookingCard t={t} workspace={workspace} slug={slug} jobs={jobs} />
      {!!moments?.length && (
        <Group title={t.searchAlike}>
          <div className="@container px-3">
            <div className="grid grid-cols-2 gap-x-2 gap-y-2.5 @[400px]:grid-cols-3">
              {moments.map((m) => (
                <AlikeTile key={`${m.id}-${m.secs}`} t={t} workspace={workspace} slug={slug} asset={byId.get(m.id)!} moment={m} comp={comp} />
              ))}
            </div>
          </div>
        </Group>
      )}
      {!!said?.hits.length && (
        <Group title={t.searchSaid} count={said.total}>
          {said.hits.map((h) => (
            <SaidRow key={h.key} t={t} workspace={workspace} slug={slug} hit={h} asset={h.assetId ? byId.get(h.assetId) : undefined} fps={comp?.fps ?? 30} />
          ))}
          {said.total > said.hits.length && (
            <button type="button" onClick={() => setMost({ words, n: shown * 3 })} className="mx-3.5 mt-1 rounded-[5px] text-[12px] text-accent hover:underline">
              {t.searchMore.replace("{n}", (said.total - said.hits.length).toLocaleString(getLanguage()))}
            </button>
          )}
        </Group>
      )}
      {names.length > 0 && (
        <Group title={t.searchFiles} count={names.length}>
          {names.map(({ asset, parts }) => (
            <NameRow key={asset.id} t={t} workspace={workspace} slug={slug} asset={asset} parts={parts} />
          ))}
        </Group>
      )}
      {nothing && <p role="status" className="px-3.5 pb-1 pt-2 text-[12px] leading-snug text-text-300">{lines?.length ? t.searchNothing : t.searchNotInNames}</p>}
      {said === null && (
        <p className="px-3.5 py-2">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-text-400" />
        </p>
      )}
      {alike && !moments?.length && <p role="status" className="px-3.5 pt-2 text-[12px] leading-snug text-text-300">{t.searchSeenNothing.replace("{words}", words)}</p>}
      {jobs.finding && (
        <p role="status" className="flex items-center gap-2 px-3.5 pt-2 text-[12px] text-text-300">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-text-400" />
          {t.searchFinding}
        </p>
      )}
      <div className={nothing ? undefined : "mt-auto"}>
        {!jobs.hearing && <UnheardCard t={t} workspace={workspace} slug={slug} jobs={jobs} unheard={unheard} />}
        {!jobs.looking && toLook && pictures.length > 0 && !ready && <PictureCard t={t} workspace={workspace} slug={slug} jobs={jobs} words={words} assets={assets} toLook={toLook} />}
        {jobs.lookError && (
          <Card>
            <p role="alert" className="text-danger">{jobs.lookError}</p>
          </Card>
        )}
      </div>
    </div>
  );
}

function Group({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="pb-1.5">
      <h3 className="px-3.5 pb-1.5 pt-2 text-[12px] font-semibold text-text-100">
        {title}
        {count !== undefined && <span className="ml-1.5 font-normal tabular-nums text-text-400">{count.toLocaleString(getLanguage())}</span>}
      </h3>
      {children}
    </section>
  );
}

function Marked({ parts }: { parts: readonly TextPart[] }) {
  return parts.map((p, i) => (p.hit ? <mark key={i} className="bg-transparent font-semibold text-accent">{p.text}</mark> : <span key={i}>{p.text}</span>));
}

/** Goes to a moment of the composition, with its clip selected. */
function goTo({ clipId, frame }: Place): void {
  timelineActions.select([clipId]);
  setPlayhead(frame);
}

/** What a found moment does: a click goes to it when it's in the composition; either way it can be dragged
 *  there, or added with its button, as that piece of the file alone. */
function useMoment(place: Place | null, assetId: string | undefined, stretch: Stretch | undefined) {
  const add = assetId ? () => (stretch ? placeStretch(assetId, stretch) : void timelineActions.placeAsset(assetId, null, getPlayhead())) : undefined;
  const go = place ? () => goTo(place) : undefined;
  return {
    add,
    cursor: go ? "cursor-pointer" : add ? "cursor-grab active:cursor-grabbing" : "cursor-default",
    props: {
      draggable: !!assetId,
      onDragStart: (e: DragEvent) => {
        if (assetId) setAssetDragData(e.dataTransfer, assetId, stretch);
      },
      onClick: go,
      onDoubleClick: go ? undefined : add,
      tabIndex: go || add ? 0 : undefined,
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key !== "Enter" || e.target !== e.currentTarget) return;
        e.preventDefault();
        e.stopPropagation();
        (go ?? add)?.();
      },
    },
  };
}

function AddButton({ t, onClick, className }: { t: T; onClick: () => void; className: string }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      aria-label={t.addToTimeline}
      data-tooltip={t.addToTimeline}
      className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] opacity-0 focus-visible:opacity-100 group-focus-visible:opacity-100 group-hover:opacity-100", className)}
    >
      <Plus className="h-3.5 w-3.5" />
    </button>
  );
}

const ROW = "group relative mx-1.5 flex gap-2.5 rounded-[6px] px-2 py-1.5 outline-none hover:bg-bg-200/70 focus-visible:bg-bg-200/70";
/** A narrow panel needs its width for the words. */
const SMALL = "h-7 w-11 rounded-[4px] @[230px]:h-10 @[230px]:w-16";

function Picture({ workspace, slug, asset, secs, className }: { workspace: string; slug: string; asset: Asset; secs: number; className: string }) {
  const url = useMomentPicture(workspace, slug, asset, secs);
  return (
    <span className={cn("relative block shrink-0 overflow-hidden bg-[var(--studio-well,var(--bg-200))]", className)}>
      {url ? (
        <img src={url} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center">
          <ClipIcon type={asset.kind === "font" ? "text" : asset.kind} className="h-4 w-4 text-text-400" />
        </span>
      )}
    </span>
  );
}

const SaidRow = memo(function SaidRow({ t, workspace, slug, hit, asset, fps }: { t: T; workspace: string; slug: string; hit: SaidHit; asset: Asset | undefined; fps: number }) {
  const { add, props, cursor } = useMoment(hit.place, asset?.id, stretchOf(hit));
  const secs = asset ? hit.startMs / 1000 : (hit.place?.frame ?? 0) / fps;
  return (
    <div {...props} data-said className={cn(ROW, cursor)}>
      {asset ? (
        <Picture workspace={workspace} slug={slug} asset={asset} secs={secs} className={SMALL} />
      ) : (
        <span className={cn("flex shrink-0 items-center justify-center bg-[var(--studio-well,var(--bg-200))]", SMALL)}>
          <ClipIcon type="captions" className="h-4 w-4 text-text-400" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] leading-[1.35] text-text-200 [overflow-wrap:anywhere]">
          <Marked parts={hit.parts} />
        </span>
        <span className="mt-0.5 flex items-center text-[11px] tabular-nums text-text-400">
          <span className="truncate">{asset?.name ?? t.searchInCaptions}</span>
          <span className="shrink-0 whitespace-pre"> · {formatDuration(Math.floor(secs), 1)}</span>
          {add && <AddButton t={t} onClick={add} className="-my-0.5 ml-auto text-text-100 hover:bg-bg-300" />}
        </span>
      </span>
    </div>
  );
});

/** A moment found by its picture is added with the seconds around it. */
const around = (m: PictureMoment): Stretch => ({ fromMs: Math.max(0, m.secs * 1000 - 1000), toMs: m.secs * 1000 + 4000 });

function AlikeTile({ t, workspace, slug, asset, moment, comp }: { t: T; workspace: string; slug: string; asset: Asset; moment: PictureMoment; comp: Composition | null }) {
  const video = asset.kind === "video";
  const place = useMemo(() => (comp && video ? placeOf(comp, asset.id, moment.secs * 1000) : null), [comp, video, asset.id, moment]);
  const { add, props, cursor } = useMoment(place, asset.id, video ? around(moment) : undefined);
  return (
    <div {...props} data-alike className={cn("group min-w-0 outline-none", cursor)}>
      <div className="relative">
        <Picture workspace={workspace} slug={slug} asset={asset} secs={moment.secs} className="aspect-[16/10] rounded-[6px] group-hover:ring-1 group-hover:ring-text-400 group-focus-visible:ring-1 group-focus-visible:ring-accent" />
        {video && <span className="absolute bottom-[5px] right-[5px] rounded-[4px] bg-black/60 px-[5px] py-px text-[10.5px] font-semibold tabular-nums text-white">{formatDuration(Math.floor(moment.secs), 1)}</span>}
        {add && <AddButton t={t} onClick={add} className="absolute right-[5px] top-[5px] bg-black/60 text-white hover:bg-black/80" />}
      </div>
      <p className="mt-1 truncate text-[11px] text-text-400">{asset.name}</p>
    </div>
  );
}

function NameRow({ t, workspace, slug, asset, parts }: { t: T; workspace: string; slug: string; asset: Asset; parts: TextPart[] }) {
  const { add, props, cursor } = useMoment(null, asset.kind === "font" ? undefined : asset.id, undefined);
  return (
    <div {...props} data-file className={cn(ROW, "items-center", cursor)}>
      <Picture workspace={workspace} slug={slug} asset={asset} secs={0} className={SMALL} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] text-text-200">
          <Marked parts={parts} />
        </span>
        {!!asset.durationInFrames && <span className="mt-0.5 block text-[11px] tabular-nums text-text-400">{formatDuration(asset.durationInFrames, asset.fps ?? 30)}</span>}
      </span>
      {add && <AddButton t={t} onClick={add} className="text-text-100 hover:bg-bg-300" />}
    </div>
  );
}
