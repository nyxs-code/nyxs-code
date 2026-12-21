import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AudioWaveform } from "lucide-react";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { beatSteps, clipsToCut, cutToBeats, nearestStep } from "@/lib/video/beatCut";
import { beatsOfClip, isSongClip, songOf, tempoOf } from "@/lib/video/beats";
import { BeatsNeedDownload, cancelSearch, keptSong, searchSong, useSong } from "@/lib/video/beatStore";
import { soundTrouble } from "@/lib/video/soundFormat";
import { clipEnd, type ClipBeats, type Composition, type Timeline } from "@/lib/video/timelineSchema";
import { getComposition, locateClip, updateClip } from "@/lib/video/timelineOps";
import { timelineActions, useTimeline, useTimelineStore } from "@/lib/video/timelineStore";
import { JobCancelled } from "@/lib/video/toolJob";
import { Button } from "@/components/ui/button";
import { useAskedPanel } from "../editorOpening";
import { TOOLBAR_BUTTON, TOOLBAR_NAME } from "./toolbar";

const PANEL_W = 300;
const TEXT = "mt-1 text-[12px] leading-snug text-text-300";
const NOTE = "mt-1 text-[11px] leading-snug text-text-400";
const SMALL = "h-7 px-2.5 text-[12px]";

/** What kept a file's beats from being found: the download to ask for, or an error. */
type Trouble = { assetId: string; mb: number } | { assetId: string; error: string };

/** Names said once, with how many there are of each. */
function named(list: readonly { name: string }[]): string {
  const counts = new Map<string, number>();
  for (const { name } of list) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} (${n})` : name)).join(", ");
}

const clock = (secs: number) => `${Math.floor(Math.round(secs) / 60)}:${String(Math.round(secs) % 60).padStart(2, "0")}`;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many.replace("{n}", String(n)));

function Chips<V extends number>({ label, value, options, onSelect }: { label: string; value: V; options: { value: V; label: string }[]; onSelect: (v: V) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex min-h-[26px] items-center gap-2">
      <span className="min-w-0 flex-1 text-[12px] leading-tight text-text-300">{label}</span>
      <span className="flex shrink-0 gap-0.5">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            onClick={() => onSelect(o.value)}
            className={cn("rounded-[5px] px-1.5 py-0.5 text-[11px] tabular-nums hover:bg-bg-200", o.value === value ? "bg-accent/12 text-accent" : "text-text-300")}
          >
            {o.label}
          </button>
        ))}
      </span>
    </div>
  );
}

/** The timeline's "Cut to the beat": finds a song's beats, shows them over its clip and lays the chosen
 *  clips out on them. The cut is `cutToBeats`, the same one the agent's `beats` makes. */
export function BeatButton({ workspace, slug, comp }: { workspace: string; slug: string; comp: Composition }) {
  const t = useTranslations().videoTimeline;
  const timeline = useTimeline();
  const selectedIds = useTimelineStore((s) => s.selection.clipIds);
  const [open, setOpen] = useState(false);
  const [songId, setSongId] = useState<string | null>(null);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  /** The beats between cuts the user chose; until then, the closest to what the clips last. */
  const [every, setEvery] = useState<number | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const clip = useMemo(() => {
    const found = open && songId ? locateClip(comp, songId)?.clip : undefined;
    return found && isSongClip(found) ? found : null;
  }, [open, comp, songId]);
  const { song, search } = useSong(workspace, slug, clip?.assetId ?? null);
  const how: ClipBeats = clip?.beats ?? {};
  const meter = song?.meter ?? 4;
  const steps = beatSteps(meter);
  const target = useMemo(() => (clip ? clipsToCut(comp, chosen, clip.id) : null), [comp, chosen, clip]);
  const beats = useMemo(() => (clip && song?.clear ? beatsOfClip(clip, song, comp.fps) : null), [clip, song, comp.fps]);
  const step = every !== null && steps.includes(every) ? every : nearestStep(target?.clips ?? [], beats ?? [], meter);
  const cut = useMemo(() => {
    if (!timeline || !beats || !clip || !target) return null;
    return cutToBeats(timeline, comp.id, { clipIds: target.clips.map((c) => c.id), songId: clip.id, beats, every: step });
  }, [timeline, comp, beats, clip, target, step]);

  const showBeats = (id: string, beats: ClipBeats | undefined) => {
    timelineActions.apply((tl, compId) => updateClip(tl, compId, id, { beats }), { coalesce: `beats:${id}` });
  };

  const look = (assetId: string, clipId: string, by: "network" | "ear", download: boolean) => {
    setTrouble(null);
    searchSong(workspace, slug, assetId, { by, download }).then(
      (found) => {
        if (found.clear) showBeats(clipId, {});
      },
      (e: unknown) => {
        if (e instanceof JobCancelled) setOpen(false);
        else setTrouble(e instanceof BeatsNeedDownload ? { assetId, mb: e.mb } : { assetId, error: soundTrouble(e, getTranslations(getLanguage())) });
      },
    );
  };

  const place = useCallback(() => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (r) setPos({ left: Math.max(4, Math.min(r.left, window.innerWidth - PANEL_W - 4)), bottom: window.innerHeight - r.top + 4 });
  }, []);
  const close = useCallback(() => setOpen(false), []);

  const toggle = () => {
    if (open) return close();
    place();
    const found = songOf(comp, selectedIds);
    setSongId(found?.id ?? null);
    setChosen(selectedIds);
    setEvery(null);
    setTrouble(null);
    setOpen(true);
    if (!found) return;
    void keptSong(workspace, slug, found.assetId)
      .catch(() => null)
      .then((kept) => {
        if (!kept) look(found.assetId, found.id, "network", false);
      });
  };

  useAskedPanel("beat", () => {
    if (!open) toggle();
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", place);
    };
  }, [open, close, place]);

  const count = target?.clips.length ?? 0;
  const ready = cut && typeof cut !== "string" ? cut : null;
  const done = ready !== null && JSON.stringify(ready.timeline) === JSON.stringify(timeline);
  /** From the first clip's start to the last one's end, in seconds. */
  const lasts = (tl: Timeline | null) => {
    const clips = getComposition(tl ?? { version: 1, compositions: [], assets: [] }, comp.id)?.tracks.flatMap((tr) => tr.clips).filter((c) => ready?.clipIds.includes(c.id)) ?? [];
    return clips.length ? clock((Math.max(...clips.map(clipEnd)) - Math.min(...clips.map((c) => c.from))) / comp.fps) : "";
  };
  const was = lasts(timeline);
  const willBe = lasts(ready?.timeline ?? null);
  const bad = clip && trouble?.assetId === clip.assetId ? trouble : null;

  const layOut = () => {
    if (!ready || !target || !clip || !beats) return;
    const clipIds = target.clips.map((c) => c.id);
    timelineActions.apply((tl, compId) => {
      const r = cutToBeats(tl, compId, { clipIds, songId: clip.id, beats, every: step });
      if (typeof r === "string") return tl;
      return clip.beats ? r.timeline : updateClip(r.timeline, compId, clip.id, { beats: {} });
    });
    close();
  };

  let body: ReactNode = null;
  let actions: ReactNode = null;
  if (!clip) {
    body = <p className={TEXT}>{t.beatNoSong}</p>;
  } else if (search) {
    const doing = { waiting: t.beatWaiting, download: t.beatDownloading, beats: t.beatSearching }[search.stage];
    body = (
      <div role="status">
        <p className={TEXT}>{search.progress === null ? doing : `${doing} ${Math.round(search.progress * 100)} %`}</p>
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-bg-300">
          <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.round((search.progress ?? 0) * 100)}%` }} />
        </div>
      </div>
    );
    actions = (
      <Button variant="secondary" className={SMALL} onClick={() => cancelSearch(workspace, slug, clip.assetId)}>
        {t.beatCancel}
      </Button>
    );
  } else if (bad) {
    const asks = "mb" in bad;
    body = asks ? <p className={TEXT}>{t.beatAsk.replace("{n}", String(bad.mb))}</p> : <p role="alert" className="mt-1 break-words text-[12px] leading-snug text-danger">{t.beatFailed.replace("{error}", bad.error)}</p>;
    actions = (
      <>
        <Button variant="secondary" className={SMALL} onClick={() => look(clip.assetId, clip.id, "ear", false)}>
          {t.beatWithout}
        </Button>
        <Button variant="primary" className={SMALL} onClick={() => look(clip.assetId, clip.id, "network", true)}>
          {asks ? t.beatDownload : t.beatRetry}
        </Button>
      </>
    );
  } else if (song && !song.clear) {
    body = <p className={TEXT}>{t.beatUnclear}</p>;
  } else if (song) {
    const { tempo, strong } = how;
    body = (
      <>
        <p className={TEXT}>{t.beatBpm.replace("{n}", String(tempoOf(song, how)))}</p>
        <div className="mt-1.5">
          <Chips<0.5 | 1 | 2>
            label={t.beatTempo}
            value={tempo ?? 1}
            options={[{ value: 0.5, label: t.beatHalf }, { value: 1, label: t.beatNormal }, { value: 2, label: t.beatDouble }]}
            onSelect={(v) => showBeats(clip.id, { ...(strong ? { strong } : {}), ...(v === 1 ? {} : { tempo: v }) })}
          />
          <Chips
            label={t.beatStrong}
            value={strong ?? 0}
            options={Array.from({ length: meter }, (_, i) => ({ value: i, label: String(i + 1) }))}
            onSelect={(v) => showBeats(clip.id, { ...(tempo ? { tempo } : {}), ...(v ? { strong: v } : {}) })}
          />
          <Chips label={t.beatEvery} value={step} options={steps.map((v) => ({ value: v, label: v === 1 ? t.beatOne : String(v) }))} onSelect={setEvery} />
        </div>
        <p className={cn(NOTE, "mt-1.5")}>
          {!target || count === 0
            ? t.beatNoClips
            : cut === "locked"
              ? t.beatLocked.replace("{name}", target.track.name)
              : done
                ? t.beatDone
                : `${plural(count, t.beatClipsOne, t.beatClips).replace("{name}", target.track.name)}.${was !== willBe ? ` ${t.beatLength.replace("{to}", willBe).replace("{from}", was)}` : ""}`}
        </p>
        {ready && !done && ready.short.length > 0 && <p className={NOTE}>{plural(ready.short.length, t.beatShortOne, t.beatShort)}</p>}
        {ready && !done && ready.past.length > 0 && <p className={NOTE}>{plural(ready.past.length, t.beatPastOne, t.beatPast)}</p>}
        {ready?.ends && (
          <p className="mt-1 text-[11px] leading-snug text-warning">
            {t.beatEnds.replace("{end}", clock(ready.ends.picture / comp.fps)).replace("{total}", clock(ready.ends.video / comp.fps))}
          </p>
        )}
        {ready && !done && ready.stays.length > 0 && (
          <p className="mt-1 line-clamp-4 break-words text-[11px] leading-snug text-warning">{t.beatStays.replace("{names}", named(ready.stays))}</p>
        )}
      </>
    );
    actions = (
      <>
        <Button variant="ghost" className={cn(SMALL, "mr-auto")} onClick={() => showBeats(clip.id, clip.beats ? undefined : {})}>
          {clip.beats ? t.beatHide : t.beatShow}
        </Button>
        <Button variant="primary" className={SMALL} disabled={!ready || done} onClick={layOut}>
          {plural(Math.max(1, count), t.beatApplyOne, t.beatApply)}
        </Button>
      </>
    );
  }

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label={t.beatCut}
        aria-expanded={open}
        onClick={toggle}
        className={cn(TOOLBAR_BUTTON, open ? "bg-accent/12 text-accent hover:bg-accent/18" : "text-text-200 hover:bg-bg-200 hover:text-text-100")}
      >
        <AudioWaveform className="h-[15px] w-[15px] text-text-300" />
        <span className={TOOLBAR_NAME}>{t.beatCut}</span>
      </button>
      {open && pos && (
        <>
          <div className="fixed inset-0 z-[90]" onPointerDown={close} aria-hidden />
          <div data-mod-menu data-webview-hole className="fixed z-[91] w-[300px] rounded-[8px] border border-bg-300 bg-bg-100 p-2 shadow-lg" style={{ left: pos.left, bottom: pos.bottom }}>
            <div className="flex items-center gap-2">
              <p className="text-[12px] font-medium text-text-200">{t.beatCut}</p>
              <span className="ml-auto max-w-[140px] truncate text-[11px] text-text-400">{clip ? (clip.name ?? timeline?.assets.find((a) => a.id === clip.assetId)?.name) : ""}</span>
            </div>
            {body}
            {actions && <div className="mt-2 flex items-center justify-end gap-1.5 border-t border-bg-300/70 pt-2">{actions}</div>}
          </div>
        </>
      )}
    </div>
  );
}
