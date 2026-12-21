import { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Image as ImageIcon, Loader2, RotateCcw, ScanFace, Type, UserRound, X } from "lucide-react";
import type { Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { addTextBehind, canGoBehind, cutoutOf, DEFAULT_BEHIND_COLOR, DEFAULT_BLUR, putBehind, setBehindPeople, setCutout, type PersonClip } from "@/lib/video/cutoutEdits";
import { acceptCutoutDownload, closeCutoutTrial, retryCutouts, tryCutout, useCutoutDownloadMb, useCutoutState, useCutoutTrial, type CutoutState } from "@/lib/video/cutoutJobs";
import { peopleUnder, type Asset, type ClipCutout, type Composition, type TextClip, type Timeline } from "@/lib/video/timelineSchema";
import { getPlayhead, getTimelineState, timelineActions } from "@/lib/video/timelineStore";
import { JobCancelled } from "@/lib/video/toolJob";
import { importMedia } from "@/lib/video/videoApi";
import { useAssetThumbnail } from "../useAssetThumbnail";
import { AnimRow } from "./AnimRow";
import { keyLabels } from "./animatable";
import { ColorInput, Row, Section, SectionAction, Toggle } from "./fields";
import { lasting, taking } from "./cutoutTime";
import type { ClipEditor } from "./ClipInspector";

type T = Translations["videoPanel"];

const PICTURES = ["mp4", "mov", "m4v", "webm", "mkv", "png", "jpg", "jpeg", "webp", "gif"];
/** The one thing to do next, as the player's own play button. */
const MAIN = "w-full bg-text-100 font-semibold text-bg-100 hover:bg-text-100 hover:text-bg-100 hover:opacity-85";

interface Props {
  ed: ClipEditor;
  clip: PersonClip;
  asset: Asset | undefined;
  timeline: Timeline;
  workspace: string;
  slug: string;
  group: { open: boolean; onOpenChange: (open: boolean) => void };
  t: T;
}

/** "Take out the background": a trial on the frame on screen, the work in the background, and what goes
 *  behind once it is done. */
export function CutoutSection({ ed, clip, asset, timeline, workspace, slug, group, t }: Props) {
  const { comp } = ed;
  const state = useCutoutState(workspace, slug, timeline, comp, useOnly(clip));
  const { cutout } = clip;
  const restore = () => {
    closeCutoutTrial();
    timelineActions.apply((tl, c) => setCutout(tl, c, clip.id, undefined));
  };
  return (
    <Section title={t.cutout} {...group} actions={group.open && cutout && state?.state === "ready" ? <SectionAction label={t.cutoutRestore} onClick={restore} /> : undefined}>
      {!cutout ? (
        <Trial clip={clip} comp={comp} timeline={timeline} workspace={workspace} slug={slug} t={t} />
      ) : (
        <>
          {state && state.state !== "ready" && <CutoutProgress state={state} onCancel={restore} t={t} />}
          <Behind ed={ed} clip={clip} cutout={cutout} asset={asset} workspace={workspace} slug={slug} t={t} />
        </>
      )}
    </Section>
  );
}

/** The same one-clip list while the clip is the same. */
function useOnly<C>(clip: C): readonly C[] {
  const [only, setOnly] = useState<readonly C[]>([clip]);
  if (only[0] !== clip) setOnly([clip]);
  return only[0] === clip ? only : [clip];
}

function Trial({ clip, comp, timeline, workspace, slug, t }: { clip: PersonClip; comp: Composition; timeline: Timeline; workspace: string; slug: string; t: T }) {
  const mb = useCutoutDownloadMb(workspace, slug);
  const shown = useCutoutTrial();
  const trial = shown?.clipId === clip.id ? shown : null;
  const [busy, setBusy] = useState<{ stop: AbortController; download: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef<AbortController | null>(null);
  // Another clip, or another part of the inspector: nobody waits for it any more.
  useEffect(
    () => () => {
      running.current?.abort();
      closeCutoutTrial();
    },
    [],
  );
  const attempt = async () => {
    const stop = new AbortController();
    running.current = stop;
    setBusy({ stop, download: null });
    setError(null);
    acceptCutoutDownload();
    try {
      await tryCutout(workspace, slug, timeline, comp, clip, getPlayhead(), stop.signal, (p) => setBusy({ stop, download: p }));
    } catch (e) {
      if (!(e instanceof JobCancelled)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (running.current === stop) {
        running.current = null;
        setBusy(null);
      }
    }
  };
  const apply = () => {
    closeCutoutTrial();
    acceptCutoutDownload();
    timelineActions.apply((tl, c) => setCutout(tl, c, clip.id, cutoutOf("none")));
  };
  const good = trial && trial.seen !== "nobody";
  return (
    <>
      <p role={trial ? "status" : undefined} className="text-[12px] leading-snug text-text-300">
        {!trial ? t.cutoutAbout : trial.seen === "nobody" ? t.cutoutNobody : `${trial.seen === "hardly" ? t.cutoutHardly : t.cutoutLooks} ${clip.type === "image" ? "" : taking(trial, t)}`.trim()}
      </p>
      {good && (
        <Button variant="ghost" className={cn("mt-0.5", MAIN)} onClick={apply}>
          <UserRound className="h-3.5 w-3.5" />
          {t.cutoutApply}
        </Button>
      )}
      <Button variant={good ? "secondary" : "ghost"} className={cn("mt-0.5", good ? "w-full" : MAIN)} disabled={!!busy} onClick={() => void attempt()}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanFace className="h-3.5 w-3.5" />}
        <span className="truncate">{busy?.download != null ? t.cutoutDownloading.replace("{percent}", String(Math.round(busy.download * 100))) : trial ? t.cutoutTryAgain : t.cutoutTry}</span>
      </Button>
      {!!mb && !busy && <p className="text-[11.5px] text-text-400">{t.cutoutFirst.replace("{mb}", String(mb))}</p>}
      {error && <p role="alert" className="text-[11.5px] leading-snug text-red-600 dark:text-red-400">{error}</p>}
    </>
  );
}

/** How the work goes. Stopping it leaves the clip as it was, and what was done stays for another time. */
export function CutoutProgress({ state, onCancel, t }: { state: CutoutState; onCancel: () => void; t: T }) {
  if (state.state === "ready") return null;
  if (state.state === "download") {
    return (
      <Button variant="ghost" className={MAIN} onClick={acceptCutoutDownload}>
        {t.cutoutDownload.replace("{mb}", String(state.mb))}
      </Button>
    );
  }
  if (state.state === "failed") {
    return (
      <>
        <p role="alert" className="text-[11.5px] leading-snug text-red-600 dark:text-red-400">{t.cutoutFailed.replace("{error}", state.error)}</p>
        <Button variant="secondary" className="w-full" onClick={retryCutouts}>
          <RotateCcw className="h-3.5 w-3.5" />
          {t.retry}
        </Button>
      </>
    );
  }
  const pct = Math.round((state.progress ?? 0) * 100);
  return (
    <div role="status" className="space-y-1.5 pb-1">
      <div className="flex items-center gap-2 text-[12px] text-text-200">
        <span className="min-w-0 flex-1 truncate">
          {state.downloading ? t.cutoutDownloading.replace("{percent}", String(pct)) : state.progress === null || state.inLine ? t.cutoutQueued : state.waiting ? t.cutoutWaiting : t.cutoutWorking.replace("{percent}", String(pct))}
        </span>
        {state.secsLeft !== null && !state.waiting && !state.inLine && <span className="shrink-0 text-text-400">{t.cutoutLeft.replace("{time}", lasting(state.secsLeft, t))}</span>}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-[var(--studio-well,var(--bg-200))]">
        <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
      <Button variant="secondary" className="w-full" onClick={onCancel}>
        <X className="h-3.5 w-3.5" />
        {t.cancel}
      </Button>
    </div>
  );
}

const KINDS: { id: ClipCutout["behind"]; label: "cutoutNothing" | "cutoutBlurred" | "color" }[] = [
  { id: "none", label: "cutoutNothing" },
  { id: "blur", label: "cutoutBlurred" },
  { id: "color", label: "color" },
];
const CHECKS = "repeating-conic-gradient(color-mix(in srgb, var(--text-100) 16%, transparent) 0 25%, transparent 0 50%) 0 0 / 10px 10px";

function Behind({ ed, clip, cutout, asset, workspace, slug, t }: { ed: ClipEditor; clip: PersonClip; cutout: ClipCutout; asset: Asset | undefined; workspace: string; slug: string; t: T }) {
  const picture = useAssetThumbnail(workspace, slug, asset);
  const [error, setError] = useState<string | null>(null);
  const tile = (on: boolean) => cn("relative mb-1.5 flex h-11 items-center justify-center overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-200))] group-focus-visible:ring-2 group-focus-visible:ring-accent", on && "outline-2 outline-offset-1 outline-accent");
  const name = (on: boolean) => cn("group min-w-0 text-[11px] outline-none", on ? "text-text-100" : "text-text-300 hover:text-text-100");
  const pick = async () => {
    setError(null);
    try {
      const path = await openDialog({ multiple: false, filters: [{ name: t.media, extensions: PICTURES }] });
      const [file] = typeof path === "string" ? await importMedia(workspace, slug, [path]) : [];
      if (file) timelineActions.apply((tl, c) => putBehind(tl, c, clip.id, file).timeline);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const addText = () => {
    let id: string | null = null;
    timelineActions.apply((tl, c) => {
      const made = addTextBehind(tl, c, clip.id, t.defaultTitle);
      id = made.textId;
      return made.timeline;
    });
    if (id && getTimelineState().timeline) timelineActions.select([id]);
  };
  return (
    <>
      <div className="grid grid-cols-4 gap-1.5">
        {KINDS.map(({ id, label }) => {
          const on = cutout.behind === id;
          return (
            <button key={id} type="button" aria-pressed={on} onClick={() => ed.edit({ cutout: cutoutOf(id, cutout) }, "cutout.behind")} className={name(on)}>
              <span className={tile(on)} style={id === "none" ? { background: CHECKS } : id === "color" ? { background: cutout.color ?? DEFAULT_BEHIND_COLOR } : undefined}>
                {id === "blur" && picture && <img src={picture} alt="" draggable={false} className="absolute inset-0 h-full w-full scale-125 object-cover blur-[3px]" />}
                <UserRound className={cn("relative h-5 w-5", id === "none" ? "text-text-200" : "text-white")} strokeWidth={1.75} />
              </span>
              <span className="block truncate">{t[label]}</span>
            </button>
          );
        })}
        <button type="button" onClick={() => void pick()} className={name(false)}>
          <span className={tile(false)}>
            <ImageIcon className="h-[18px] w-[18px]" strokeWidth={1.75} />
          </span>
          <span className="block truncate">{t.cutoutPicture}</span>
        </button>
      </div>
      {cutout.behind === "blur" && (
        <AnimRow label={t.cutoutBlur} value={cutout.blur} fallback={DEFAULT_BLUR} factor={100} range={[0, 100]} min={0} max={100} suffix="%" from={clip.from} durationInFrames={clip.durationInFrames} labels={keyLabels(t)} onChange={(blur, p) => ed.edit({ cutout: { ...cutout, blur } }, "cutout.blur", p)} />
      )}
      {cutout.behind === "color" && (
        <Row label={t.color}>
          <ColorInput aria-label={`${t.cutout} · ${t.color}`} value={cutout.color ?? DEFAULT_BEHIND_COLOR} onChange={(color) => color && ed.edit({ cutout: { ...cutout, color } }, "cutout.color")} />
        </Row>
      )}
      {error && <p role="alert" className="text-[11.5px] leading-snug text-red-600 dark:text-red-400">{error}</p>}
      <Button variant="secondary" className="mt-0.5 w-full" onClick={addText}>
        <Type className="h-3.5 w-3.5" />
        {t.cutoutText}
      </Button>
    </>
  );
}

/** A text clip's "Behind the person", when there is a video or a photo under it. */
export function BehindPeopleRow({ clip, comp, timeline, workspace, slug, t }: { clip: TextClip; comp: Composition; timeline: Timeline; workspace: string; slug: string; t: T }) {
  const mb = useCutoutDownloadMb(workspace, slug);
  const under = useUnder(comp, clip);
  const state = useCutoutState(workspace, slug, timeline, comp, under);
  if (!clip.behindPeople && !canGoBehind(comp, clip)) return null;
  const set = (on: boolean) => {
    if (on) acceptCutoutDownload();
    timelineActions.apply((tl, c) => setBehindPeople(tl, c, clip.id, on));
  };
  return (
    <>
      <div className="flex h-7 items-center text-[12px] text-text-300">
        <span className="min-w-0 flex-1 truncate">{t.behindPeople}</span>
        <Toggle label={t.behindPeople} on={!!clip.behindPeople} onChange={set} />
      </div>
      {!clip.behindPeople && !!mb && <p className="text-[11.5px] text-text-400">{t.cutoutFirst.replace("{mb}", String(mb))}</p>}
      {clip.behindPeople && state && state.state !== "ready" && <CutoutProgress state={state} onCancel={() => set(false)} t={t} />}
    </>
  );
}

function useUnder(comp: Composition, text: TextClip) {
  const [kept, setKept] = useState(() => peopleUnder(comp, text).map((n) => n.clip));
  const now = peopleUnder(comp, text).map((n) => n.clip);
  const same = now.length === kept.length && now.every((c, i) => c === kept[i]);
  if (!same) setKept(now);
  return same ? kept : now;
}
