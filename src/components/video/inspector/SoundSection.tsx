import { useEffect, type ReactNode } from "react";
import { getLanguage, type Translations } from "@/lib/i18n";
import { canImprove, DEFAULT_CLEAN, trackOf, type SoundProgress } from "@/lib/video/clipSound";
import { cancelImprove, forgetEnd, hearOriginal, startImprove, useSoundJobs } from "@/lib/video/soundJobs";
import { useUnreadableSound } from "@/lib/video/soundFormat";
import { acceptSoundDownload, retrySounds, useClipSoundState } from "@/lib/video/soundSources";
import type { Clip, Composition } from "@/lib/video/timelineSchema";
import { timelineActions } from "@/lib/video/timelineStore";
import { Button } from "@/components/ui/button";
import { Section, Segmented, SliderField, Toggle } from "./fields";

type T = Translations["videoPanel"];

const NOTE = "text-[11.5px] leading-snug text-text-300";

function ToggleRow({ label, on, disabled, onChange }: { label: string; on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className={disabled ? "pointer-events-none flex h-8 items-center justify-between opacity-60" : "flex h-8 items-center justify-between"}>
      <span className="truncate text-[12px] font-medium text-text-200">{label}</span>
      <Toggle on={on} label={label} onChange={onChange} />
    </div>
  );
}

function progressText(p: SoundProgress, t: T): string {
  const text = { waiting: t.soundWaiting, download: t.soundDownloading, clean: t.soundCleaning, measure: t.soundMeasuring, mix: t.soundMixing }[p.stage];
  const of = p.clips > 1 ? `${t.soundClipOf.replace("{i}", String(p.clip)).replace("{n}", String(p.clips))} · ` : "";
  return `${of}${text}${p.progress !== null && p.stage !== "measure" ? ` ${Math.round(p.progress * 100)} %` : ""}`;
}

function Failed({ error, t, onRetry }: { error: string; t: T; onRetry?: () => void }) {
  return (
    <div className="flex items-start gap-2">
      <p role="alert" className="min-w-0 flex-1 break-words text-[11.5px] leading-snug text-danger">{t.soundFailed.replace("{error}", error)}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="shrink-0 rounded-[6px] px-1.5 py-0.5 text-[11.5px] font-medium text-text-200 hover:bg-bg-200">
          {t.soundRetry}
        </button>
      )}
    </div>
  );
}

/** What the first cleaning downloads, asked before it starts. */
function AskDownload({ mb, t, onYes, onNo }: { mb: number; t: T; onYes: () => void; onNo?: () => void }) {
  return (
    <div className="rounded-[6px] bg-[var(--studio-well,var(--bg-200))] p-2.5">
      <p className="text-[11.5px] leading-snug text-text-200">{t.soundAskDownload.replace("{n}", String(mb))}</p>
      <div className="mt-2 flex justify-end gap-1.5">
        {onNo && <Button variant="ghost" className="h-7 px-2.5 text-[12px]" onClick={onNo}>{t.soundNotNow}</Button>}
        <Button variant="primary" className="h-7 px-2.5 text-[12px]" onClick={onYes}>{t.soundDownload}</Button>
      </div>
    </div>
  );
}

/** "Improve the sound": the voice without its noise and at the volume every clip shares. What it does is
 *  in `clipSound.ts`, the same as the agent's `improve_sound`. */
export function SoundSection({ clip, comp, workspace, slug, t }: { clip: Clip; comp: Composition; workspace: string; slug: string; t: T }) {
  const silent = useUnreadableSound({ workspace, slug }, canImprove(clip) ? clip.assetId : undefined);
  if (!canImprove(clip) || clip.volume === 0) return null;
  if (silent) {
    return (
      <Section title={t.soundTitle}>
        <p className={NOTE}>{t.soundCantRead} {t.soundUnreadableHint}</p>
      </Section>
    );
  }
  return <Improve key={clip.id} clip={clip} comp={comp} workspace={workspace} slug={slug} t={t} />;
}

function Improve({ clip, comp, workspace, slug, t }: { clip: Extract<Clip, { type: "video" | "audio" }>; comp: Composition; workspace: string; slug: string; t: T }) {
  const { jobs, ends, original } = useSoundJobs();
  const made = useClipSoundState(workspace, slug, clip, comp.fps);
  useEffect(() => () => hearOriginal(null), []);
  const job = jobs.find((j) => j.clipIds.includes(clip.id));
  const end = ends[clip.id];
  const clean = clip.sound?.clean ?? 0;
  const gain = clip.sound?.gainDb;
  const cleaning = job?.wish.clean ?? clean;
  const leveling = job?.wish.level ?? gain !== undefined;
  const track = trackOf(comp, clip.id);
  const heard = comp.tracks.some((tr) => !tr.muted && !tr.hidden && tr.clips.some((c) => c.id === clip.id));
  const start = (clips: typeof clip[], wish: { clean?: number; level?: boolean }) => void startImprove(workspace, slug, comp.id, clips, comp.fps, wish);

  let below: ReactNode = null;
  if (job) {
    const { progress } = job.progress;
    below = (
      <div role="status">
        <p className={NOTE}>{progressText(job.progress, t)}</p>
        <div className="mt-1.5 flex items-center gap-2">
          <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--studio-well,var(--bg-200))]">
            <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
          </div>
          <button type="button" onClick={() => cancelImprove(job.id)} className="shrink-0 rounded-[6px] px-1.5 py-0.5 text-[11.5px] text-text-400 hover:bg-bg-200 hover:text-text-100">
            {t.soundCancel}
          </button>
        </div>
      </div>
    );
  } else if (end?.download) {
    const { mb, again } = end.download;
    below = (
      <AskDownload
        mb={mb}
        t={t}
        onNo={() => forgetEnd(clip.id)}
        onYes={() => {
          acceptSoundDownload();
          again();
        }}
      />
    );
  } else if (heard && made?.state === "download") {
    // A project made on another computer: until then the clip plays its original.
    below = <AskDownload mb={made.mb} t={t} onYes={acceptSoundDownload} />;
  } else if (end?.error) {
    below = <Failed error={end.error} t={t} />;
  } else if (heard && made?.state === "failed") {
    below = <Failed error={made.error} t={t} onRetry={retrySounds} />;
  } else if (heard && made?.state === "preparing") {
    below = <p role="status" className={NOTE}>{t.soundMixing}</p>;
  } else if (!clip.sound && !end?.quiet) {
    below = <p className={NOTE}>{t.soundHint}</p>;
  }

  const db = (v: number) => Math.abs(v).toLocaleString(getLanguage(), { maximumFractionDigits: 1 });
  const level = end?.quiet ? t.soundQuiet : gain === undefined ? null : gain >= 0.5 ? t.soundRaised.replace("{n}", db(gain)) : gain <= -0.5 ? t.soundLowered.replace("{n}", db(gain)) : t.soundSame;

  return (
    <Section title={t.soundTitle}>
      <ToggleRow label={t.soundClean} on={cleaning > 0} disabled={!!job} onChange={(on) => start([clip], { clean: on ? DEFAULT_CLEAN : 0 })} />
      {cleaning > 0 && (
        <SliderField
          label={t.soundCleanAmount}
          value={cleaning * 100}
          range={[0, 100]}
          min={5}
          max={100}
          suffix="%"
          disabled={!!job}
          onChange={(v) => void timelineActions.updateClip(clip.id, { sound: { ...clip.sound, clean: v / 100 } } as Partial<Clip>, `inspector:${clip.id}:soundClean`)}
        />
      )}
      <ToggleRow label={t.soundLevel} on={leveling} disabled={!!job} onChange={(on) => start([clip], { level: on })} />
      {!job && level && <p className={NOTE}>{level}</p>}
      {below}
      {!job && clip.sound && heard && made?.state === "ready" && (
        <Segmented
          value={original === clip.id ? "before" : "after"}
          options={[{ value: "before", label: t.soundBefore }, { value: "after", label: t.soundAfter }]}
          onChange={(v) => hearOriginal(v === "before" ? clip.id : null)}
        />
      )}
      {!job && clip.sound && track && track.clips.length > 1 && (
        <Button variant="secondary" className="h-7 w-full text-[12px]" onClick={() => start(track.clips, { clean, level: gain !== undefined })}>
          <span className="truncate">{t.soundApplyTrack.replace("{name}", track.name)}</span>
        </Button>
      )}
    </Section>
  );
}
