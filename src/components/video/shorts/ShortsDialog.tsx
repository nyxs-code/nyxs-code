import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronLeft, Loader2, Scissors, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useTranslations, type Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useTranscription } from "@/lib/video/assetTranscript";
import { lengthRange, SHORT_LENGTHS, type Moment } from "@/lib/video/shorts";
import { formatDuration } from "../timecode";
import { INPUT, Segmented } from "../inspector/fields";
import { MomentView } from "./MomentView";
import { closeShorts, createChosen, editShorts, noShortsModel, searchMoments, shortsModel, stopShorts, toggleMoment, useShorts, type ShortsSession } from "./shortsActions";

type T = Translations["videoPanel"];

/** "Make shorts…": listens to a long video, proposes its best moments and makes a vertical composition of
 *  each chosen one. Closing it stops nothing. */
export function ShortsDialog() {
  const { open, sessions } = useShorts();
  const session = open ? sessions[open] : undefined;
  if (!open || !session) return null;
  return session.step === "review" || session.step === "making" ? <Review key={open} id={open} s={session} /> : <Start key={open} id={open} s={session} />;
}

function Header({ t, s }: { t: T; s?: ShortsSession }) {
  return (
    <DialogHeader>
      <Scissors className="h-4 w-4 shrink-0 text-accent" />
      <DialogTitle className="shrink-0">{t.shortsTitle}</DialogTitle>
      {s && (
        <span className="min-w-0 truncate text-[12px] text-text-400">
          {s.asset.name}
          {s.asset.durationInFrames ? ` · ${formatDuration(s.asset.durationInFrames, s.asset.fps ?? 30)}` : ""}
        </span>
      )}
    </DialogHeader>
  );
}

const Muted = ({ children, role }: { children: ReactNode; role?: string }) => <p role={role} className="text-[11.5px] leading-[1.45] text-text-300">{children}</p>;
const Failure = ({ text }: { text: string }) => <p role="alert" className="rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] leading-snug text-red-600 dark:text-red-400">{text}</p>;

/** Before the proposals: what is wanted, and then the work. */
function Start({ id, s }: { id: string; s: ShortsSession }) {
  const t = useTranslations().videoPanel;
  const model = shortsModel();
  const working = s.step !== "setup";
  return (
    <Dialog open onClose={closeShorts} className="video-studio max-w-md">
      <Header t={t} />
      <div className="flex flex-col gap-3 px-4 pt-1">
        {working ? (
          <Working t={t} s={s} />
        ) : (
          <>
            <div>
              <p className="mb-1.5 text-[12px] font-semibold text-text-100">{t.shortsLength}</p>
              <Segmented value={s.length} onChange={(length) => editShorts(id, { length })} options={SHORT_LENGTHS.map((l) => ({ value: l, label: `${lengthRange(l).join("–")} s` }))} />
            </div>
            <label className="block">
              <span className="mb-1.5 block text-[12px] font-semibold text-text-100">{t.shortsAbout}</span>
              <input value={s.about} maxLength={200} placeholder={t.shortsAboutHint} onChange={(e) => editShorts(id, { about: e.target.value })} className={cn(INPUT, "h-8 px-2.5")} />
            </label>
            {!model && <Muted role="alert">{noShortsModel()}</Muted>}
            {model && s.minutes !== null && <Muted>{(s.minutes > 0 ? t.shortsListenFirst.replace("{n}", String(s.minutes)) : t.shortsModelOnly).replace("{model}", model)}</Muted>}
            {model && !!s.minutes && <Muted>{t.soundSentNote}</Muted>}
            {s.note && <Muted role="status">{s.note}</Muted>}
            {s.error && <Failure text={s.error} />}
          </>
        )}
      </div>
      <DialogFooter>
        {working ? (
          <>
            <Button variant="ghost" onClick={() => stopShorts(id)}>{t.shortsStop}</Button>
            <Button variant="secondary" onClick={closeShorts}>{t.shortsKeep}</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={closeShorts}>{t.reframeCancel}</Button>
            <Button variant="primary" disabled={!model} onClick={() => void searchMoments(id)}>{t.shortsSearch}</Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}

function Working({ t, s }: { t: T; s: ShortsSession }) {
  const heard = useTranscription(s.workspace, s.slug, s.asset.id);
  const min = (ms: number) => String(Math.round(ms / 60_000));
  const listening = s.step === "listening";
  const share = listening ? (heard ? heard.doneMs / heard.durationMs : 0) : s.progress ? s.progress[0] / s.progress[1] : null;
  const count = listening ? heard && t.shortsListened.replace("{done}", min(heard.doneMs)).replace("{total}", min(heard.durationMs)) : s.progress && t.shortsCount.replace("{done}", String(s.progress[0] + 1)).replace("{total}", String(s.progress[1]));
  return (
    <>
      <Progress label={listening ? t.shortsListening : t.shortsChoosing} count={count || undefined} share={share} />
      {listening && <Muted>{t.shortsCanClose}</Muted>}
    </>
  );
}

function Progress({ label, count, share }: { label: string; count?: string; share: number | null }) {
  return (
    <div>
      <div className="mb-2.5 flex items-center gap-2 text-[12.5px] font-medium text-text-200">
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count && <span className="shrink-0 text-[11.5px] font-normal tabular-nums text-text-400">{count}</span>}
        {share === null && <Loader2 className="h-3.5 w-3.5 animate-spin text-text-400" />}
      </div>
      {share !== null && (
        <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} className="h-1 overflow-hidden rounded-[2px] bg-bg-200">
          <div className="h-full rounded-[2px] bg-accent transition-[width]" style={{ width: `${share * 100}%` }} />
        </div>
      )}
    </div>
  );
}

/** Both columns need this much; with less, one at a time. */
const TWO_COLUMNS = 760;

function Review({ id, s }: { id: string; s: ShortsSession }) {
  const t = useTranslations().videoPanel;
  const model = shortsModel();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // In a narrow window, whether the moment is open over the list.
  const [looking, setLooking] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const wide = width >= TWO_COLUMNS;
  const making = s.step === "making";
  const current = s.moments.find((m) => m.id === s.current) ?? s.moments[0];
  const count = s.chosen.length;
  const list = (
    <div className={cn("flex min-h-0 flex-col", wide ? "w-[clamp(270px,34%,370px)] shrink-0" : "w-full")}>
      <div role="list" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto custom-scrollbar">
        {s.moments.map((m) => (
          <Row
            key={m.id}
            m={m}
            on={wide && m.id === current?.id}
            chosen={s.chosen.includes(m.id)}
            disabled={making}
            onOpen={() => {
              editShorts(id, { current: m.id });
              setLooking(true);
            }}
            onToggle={() => toggleMoment(id, m.id)}
          />
        ))}
      </div>
      <div className="mt-2.5 flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" disabled={making || !model} onClick={() => void searchMoments(id, true)}>
          <Sparkles className="h-3.5 w-3.5 text-text-300" />
          {t.shortsMore}
        </Button>
        {model && <span className="min-w-0 flex-1 text-[11.5px] leading-snug text-text-400">{t.shortsMoreHint.replace("{model}", model)}</span>}
      </div>
      {s.note && <div className="mt-2"><Muted role="status">{s.note}</Muted></div>}
    </div>
  );
  return (
    <Dialog open onClose={closeShorts} className="video-studio h-[min(640px,100%)] max-w-[1120px]">
      <Header t={t} s={s} />
      <div ref={ref} className="mx-4 flex min-h-0 flex-1 gap-4">
        {width > 0 && (wide || !looking || !current) && list}
        {width > 0 && current && s.spoken && (wide || looking) && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {!wide && (
              <button type="button" onClick={() => setLooking(false)} className="mb-2 flex h-7 w-fit shrink-0 items-center gap-1 rounded-[6px] pr-2 text-[12.5px] font-medium text-text-300 hover:bg-bg-200 hover:text-text-100">
                <ChevronLeft className="h-4 w-4" />
                {t.shortsBack}
              </button>
            )}
            <MomentView key={current.id} id={id} s={s} spoken={s.spoken} m={current} disabled={making} wide={wide} />
          </div>
        )}
      </div>
      {s.error && <div className="mx-4 mt-3"><Failure text={s.error} /></div>}
      <DialogFooter>
        {making ? (
          <div className="mr-auto min-w-0 max-w-[340px] flex-1">
            <Progress label={t.shortsMaking} count={s.progress ? t.shortsCount.replace("{done}", String(Math.min(s.progress[0] + 1, s.progress[1]))).replace("{total}", String(s.progress[1])) : undefined} share={s.progress ? s.progress[0] / s.progress[1] : null} />
          </div>
        ) : (
          wide && <span className="mr-auto min-w-0 text-[11.5px] leading-snug text-text-300">{t.shortsEach}</span>
        )}
        <Button variant="ghost" onClick={making ? () => stopShorts(id) : closeShorts}>{making ? t.shortsStop : t.reframeCancel}</Button>
        <Button variant="primary" disabled={!count || making} onClick={() => void createChosen(id)}>
          {count === 0 ? t.shortsCreateNone : count === 1 ? t.shortsCreateOne : t.shortsCreate.replace("{n}", String(count))}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function Row({ m, on, chosen, disabled, onOpen, onToggle }: { m: Moment; on: boolean; chosen: boolean; disabled: boolean; onOpen: () => void; onToggle: () => void }) {
  return (
    <div role="listitem" className={cn("flex gap-2.5 rounded-[6px] px-2.5 py-2", on ? "bg-bg-200" : "hover:bg-bg-200/50")}>
      <button
        type="button"
        role="checkbox"
        aria-checked={chosen}
        aria-label={m.title}
        disabled={disabled}
        onClick={onToggle}
        className={cn("mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border", chosen ? "border-accent bg-accent text-bg-0" : "border-text-400 hover:border-text-200")}
      >
        {chosen && <Check className="h-3 w-3" strokeWidth={3} />}
      </button>
      <button type="button" aria-current={on || undefined} onClick={onOpen} className="flex min-w-0 flex-1 gap-2.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-[12.5px] font-medium leading-snug text-text-100">{m.title}</span>
          <span className="mt-0.5 block text-[11.5px] leading-[1.4] text-text-300">{m.why}</span>
        </span>
        <span className="shrink-0 text-[11.5px] tabular-nums text-text-400">{formatDuration((m.endMs - m.startMs) / 1000, 1)}</span>
      </button>
    </div>
  );
}
