import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, ImageIcon } from "lucide-react";
import type { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { assetMs, estimateMinutes, MAX_TRANSCRIPT_MS, useTranscription } from "@/lib/video/assetTranscript";
import { lookMinutes } from "@/lib/video/pictureSearch";
import type { Asset } from "@/lib/video/timelineSchema";
import { Button } from "@/components/ui/button";
import { formatDuration } from "../timecode";
import { hear, searchByPicture, stopHearing, stopLooking, type SearchJobs } from "./searchJobs";
import { useStrain } from "./useStrain";

/** What the search would need to know more, said before it starts, and how far it is while it works. */

type T = ReturnType<typeof useTranslations>["videoPanel"];

interface CardProps {
  t: T;
  workspace: string;
  slug: string;
  jobs: SearchJobs;
}

export const Card = ({ children, ref }: { children: ReactNode; ref?: Ref<HTMLDivElement> }) => (
  <div ref={ref} className="mx-3 mt-2 flex flex-col gap-2 rounded-[8px] bg-[var(--studio-well,var(--bg-0))] p-2.5 text-[11.5px] leading-snug text-text-300">{children}</div>
);

const Title = ({ children }: { children: ReactNode }) => <p className="text-[12px] font-medium text-text-100">{children}</p>;

function Working({ t, title, count, share, note, onStop }: { t: T; title: string; count?: string; share: number; note?: string; onStop: () => void }) {
  const top = useRef<HTMLDivElement>(null);
  // It starts from a button at the end of the results, and it shows at the top of them.
  useEffect(() => {
    top.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  }, []);
  return (
    <Card ref={top}>
      <div className="flex items-center gap-2 text-[12px] font-medium text-text-100">
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {count && <span className="shrink-0 font-normal tabular-nums text-text-400">{count}</span>}
      </div>
      <div role="progressbar" aria-label={title} aria-valuenow={Math.round(share * 100)} className="h-1 overflow-hidden rounded-[2px] bg-bg-200">
        <span className="block h-full rounded-[2px] bg-accent transition-[width]" style={{ width: `${share * 100}%` }} />
      </div>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1">{note ?? t.searchKeepEditing}</span>
        <button type="button" onClick={onStop} className="shrink-0 rounded-[5px] px-1.5 py-1 text-[12px] font-medium text-text-300 hover:bg-bg-200 hover:text-text-100">
          {t.searchStop}
        </button>
      </div>
    </Card>
  );
}

export function HearingCard({ t, workspace, slug, jobs, byId }: CardProps & { byId: ReadonlyMap<string, Asset> }) {
  const now = jobs.hearing;
  const id = now?.ids[now.at] ?? "";
  const one = useTranscription(workspace, slug, id);
  if (!now) return null;
  const length = (x: string) => Math.max(1, assetMs(byId.get(x) ?? {}));
  const total = now.ids.reduce((n, x) => n + length(x), 0);
  const done = now.ids.slice(0, now.at).reduce((n, x) => n + length(x), 0) + (one?.doneMs ?? 0);
  const count = now.ids.length > 1 ? t.searchCount.replace("{n}", String(now.at + 1)).replace("{total}", String(now.ids.length)) : undefined;
  return <Working t={t} title={t.searchHearing.replace("{name}", byId.get(id)?.name ?? "")} count={count} share={Math.min(1, done / total)} onStop={() => stopHearing(workspace, slug)} />;
}

export function LookingCard({ t, workspace, slug, jobs }: CardProps) {
  const now = jobs.looking;
  if (!now) return null;
  const title = now.stage === "download" ? t.searchDownloading.replace("{n}", String(jobs.looked?.downloadMb ?? "")) : t.searchLooking;
  const note = now.stage === "line" ? t.cutoutQueued : now.stage === "playing" ? t.searchLookWaits : now.stage === "memory" ? t.searchMemoryWaits : undefined;
  return <Working t={t} title={title} count={now.stage === "start" ? undefined : `${Math.round(now.progress * 100)} %`} share={now.progress} note={note} onStop={() => stopLooking(workspace, slug)} />;
}

/** Says what nobody transcribed yet and what it takes, and does it only when asked. */
export function UnheardCard({ t, workspace, slug, jobs, unheard }: CardProps & { unheard: readonly Asset[] }) {
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const quiet = useQuiet(jobs.quietUntil);
  const problem = jobs.hearError && <p role="alert">{jobs.hearError}</p>;
  // The service isn't answering: trying again at once would only wait for the same.
  if (!unheard.length || quiet) return problem ? <Card>{problem}</Card> : null;
  const short = unheard.filter((a) => assetMs(a) <= MAX_TRANSCRIPT_MS);
  // A song has words too, but people speak in the footage: the sounds are there to choose.
  const videos = short.filter((a) => a.kind === "video");
  const usual = videos.length ? videos : short;
  const list = picked ? short.filter((a) => picked.has(a.id)) : usual;
  const ms = list.reduce((sum, a) => sum + assetMs(a), 0);
  const one = usual.length === 1;
  const title = !usual.length ? t.searchUnheardLong : videos.length ? (one ? t.searchUnheardOne : t.searchUnheard) : one ? t.searchUnheardFile : t.searchUnheardFiles;
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };
  const start = () => {
    setPicked(null);
    void hear(workspace, slug, list);
  };
  return (
    <Card>
      <Title>{title.replace("{n}", String(usual.length))}</Title>
      {picked && (
        <div className="-mx-1 max-h-44 overflow-y-auto custom-scrollbar">
          {unheard.map((a) => {
            const on = picked.has(a.id);
            const long = !short.includes(a);
            return (
              <button key={a.id} type="button" role="checkbox" aria-checked={on} disabled={long} onClick={() => toggle(a.id)} className="flex w-full items-center gap-2 rounded-[5px] p-1 text-left text-[12px] text-text-200 hover:bg-bg-200/70 disabled:pointer-events-none disabled:opacity-50">
                <span className={cn("flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border", on ? "border-accent bg-accent text-bg-0" : "border-text-400")}>{on && <Check className="h-2.5 w-2.5" strokeWidth={3} />}</span>
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                <span className="shrink-0 text-[11px] tabular-nums text-text-400">{long ? t.searchTooLong : a.durationInFrames ? formatDuration(a.durationInFrames, a.fps ?? 30) : ""}</span>
              </button>
            );
          })}
        </div>
      )}
      {list.length > 0 && (
        <p>
          {estimateMinutes(ms) > 1 ? t.searchUnheardTime.replace("{n}", String(Math.round(ms / 60_000))).replace("{m}", String(estimateMinutes(ms))) : t.searchUnheardSoon} {t.soundSentNote}
        </p>
      )}
      {problem}
      {short.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          <Button variant="primary" className="h-7 px-2.5 text-[12px]" disabled={!list.length} onClick={start}>
            {list.length > 1 ? (picked ? t.searchHearSome : t.searchHearAll).replace("{n}", String(list.length)) : t.searchHearOne}
          </Button>
          {picked ? (
            <Button variant="ghost" className="h-7 px-2.5 text-[12px]" onClick={() => setPicked(null)}>
              {t.reframeCancel}
            </Button>
          ) : (
            unheard.length > 1 && (
              <Button variant="ghost" className="h-7 bg-bg-200 px-2.5 text-[12px] text-text-100" onClick={() => setPicked(new Set(usual.map((a) => a.id)))}>
                {t.searchChoose}
              </Button>
            )
          )}
        </div>
      )}
    </Card>
  );
}

/** Whether it's still before a moment, drawing again when it comes. */
function useQuiet(until: number): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const left = until - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), left + 50);
    return () => clearTimeout(timer);
  }, [until]);
  return until > now;
}

/** What searching by picture takes on this computer, before it starts. */
export function PictureCard({ t, workspace, slug, jobs, words, assets, toLook }: CardProps & { words: string; assets: readonly Asset[]; toLook: readonly Asset[] }) {
  const strain = useStrain();
  const mb = jobs.looked?.downloadMb ?? 0;
  const minutes = lookMinutes(toLook.reduce((n, a) => n + (assetMs(a) / 1000 || 2), 0));
  const unseen = jobs.byPicture && toLook.length > 0;
  return (
    <Card>
      <Title>{unseen ? (toLook.length === 1 ? t.searchUnseenOne : t.searchUnseen.replace("{n}", String(toLook.length))) : t.searchSeen}</Title>
      <p>
        {t.searchSeenHow}
        {mb > 0 && ` ${t.searchSeenDownload.replace("{n}", String(mb))}`}
        {minutes > 1 && ` ${t.searchSeenTime.replace("{n}", String(minutes))}`}
      </p>
      {toLook.length > 0 && strain && <p>{strain === "memory" ? t.searchMemory : t.searchBattery}</p>}
      <Button variant="ghost" className="h-7 self-start bg-bg-200 px-2.5 text-[12px] text-text-100" onClick={() => void searchByPicture(workspace, slug, words, assets)}>
        <ImageIcon className="h-3.5 w-3.5 text-text-300" />
        {t.searchSeenGo}
      </Button>
    </Card>
  );
}
