import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { assetMs } from "@/lib/video/assetTranscript";
import { momentSentences, momentTimes, type Moment } from "@/lib/video/shorts";
import type { Spoken } from "@/lib/video/shortsJob";
import { INPUT } from "../inspector/fields";
import { clockText, readClock } from "./clock";
import { ShortPreview, type ShortPlayer } from "./ShortPreview";
import { editMoment, lookAtMoment, momentFaces, type ShortsSession } from "./shortsActions";

/** Sentences shown around a moment, to start earlier or end later. */
const AROUND = 4;
/** "Play the end" starts this long before it. */
const END_MS = 3500;
/** The shortest a moment can be made by hand. */
const MIN_MS = 1000;

/** One proposal: the short as it will be, its title, what is said in it and where it starts and ends. */
export function MomentView({ id, s, spoken, m, disabled, wide }: { id: string; s: ShortsSession; spoken: Spoken; m: Moment; disabled: boolean; wide: boolean }) {
  const t = useTranslations().videoPanel;
  const player = useRef<ShortPlayer>(null);
  const [playing, setPlaying] = useState(false);
  const total = assetMs(s.asset) || Infinity;
  const change = (startMs: number, endMs: number) => editMoment(id, m.id, { startMs, endMs });

  // A moment later, so going through the list with the keyboard doesn't start a search at each one.
  useEffect(() => {
    const timer = setTimeout(() => void lookAtMoment(id, m), 500);
    return () => clearTimeout(timer);
  }, [id, m]);

  const preview = <ShortPreview ref={player} workspace={s.workspace} slug={s.slug} asset={s.asset} words={spoken.words} startMs={m.startMs} endMs={m.endMs} faces={momentFaces(m.id, m)} width={wide ? 236 : 168} onPlaying={setPlaying} />;
  return (
    <div className={cn("flex min-h-0 flex-1 gap-4 overflow-y-auto custom-scrollbar", !wide && "max-[420px]:flex-col max-[420px]:items-center")}>
      {preview}
      <div className="@container flex min-w-0 flex-1 flex-col gap-2.5 max-[420px]:w-full">
        <TitleField value={m.title} label={t.shortsName} disabled={disabled} onCommit={(title) => editMoment(id, m.id, { title })} />
        <Text spoken={spoken} m={m} total={total} disabled={disabled} onChange={change} />
        <div className="grid gap-2 @[260px]:grid-cols-2">
          <TimeField label={t.shortsStart} value={m.startMs} min={0} max={m.endMs - MIN_MS} disabled={disabled} onChange={(v) => change(v, m.endMs)} />
          <TimeField label={t.shortsEnd} value={m.endMs} min={m.startMs + MIN_MS} max={total} disabled={disabled} onChange={(v) => change(m.startMs, v)} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={() => (playing ? player.current?.pause() : player.current?.play(m.startMs))}>
            {playing ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            {playing ? t.shortsPause : t.shortsPlay}
          </Button>
          <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={() => player.current?.play(Math.max(m.startMs, m.endMs - END_MS))}>{t.shortsPlayEnd}</Button>
        </div>
        <p className="text-[11.5px] leading-snug text-text-400">{t.shortsDrag}</p>
      </div>
    </div>
  );
}

function TitleField({ value, label, disabled, onCommit }: { value: string; label: string; disabled: boolean; onCommit: (v: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text?.trim() && text.trim() !== value) onCommit(text.trim());
    setText(null);
  };
  return (
    <input
      value={text ?? value}
      aria-label={label}
      disabled={disabled}
      maxLength={90}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        else if (e.key === "Escape" && text !== null) {
          e.stopPropagation();
          setText(null);
        }
      }}
      className={cn(INPUT, "h-8 shrink-0 px-2.5 font-medium")}
    />
  );
}

/** What is said, with a mark where the short starts and another where it ends: they go from sentence to
 *  sentence, dragged or with the arrows. */
function Text({ spoken: { sentences }, m, total, disabled, onChange }: { spoken: Spoken; m: Moment; total: number; disabled: boolean; onChange: (startMs: number, endMs: number) => void }) {
  const t = useTranslations().videoPanel;
  const box = useRef<HTMLDivElement>(null);
  const range = momentSentences(sentences, m);
  // Fixed while a mark is dragged: the text can't move under the pointer.
  const [held, setHeld] = useState<[number, number] | null>(null);
  if (!range) return null;
  const [first, last] = range;
  const [from, to] = held ?? [Math.max(0, first - AROUND), Math.min(sentences.length - 1, last + AROUND)];

  const move = (edge: "start" | "end", sentence: number) => {
    const a = edge === "start" ? Math.max(0, Math.min(sentence, last)) : first;
    const b = edge === "end" ? Math.min(sentences.length - 1, Math.max(sentence, first)) : last;
    if (a === first && b === last) return;
    const times = momentTimes(sentences, a, b, total);
    // The end that isn't moved stays where the user left it, to the tenth.
    onChange(edge === "start" ? times.startMs : m.startMs, edge === "end" ? times.endMs : m.endMs);
  };
  const drag = (e: PointerEvent<HTMLSpanElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    setHeld([from, to]);
  };
  const follow = (edge: "start" | "end") => (e: PointerEvent<HTMLSpanElement>) => {
    if (!held) return;
    const at = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el instanceof HTMLElement && el.dataset.sentence && box.current?.contains(el)) as HTMLElement | undefined;
    if (at) move(edge, Number(at.dataset.sentence));
  };
  const keys = (edge: "start" | "end") => (e: KeyboardEvent) => {
    const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
    if (!step || disabled) return;
    e.preventDefault();
    e.stopPropagation();
    move(edge, (edge === "start" ? first : last) + step);
  };
  const mark = (edge: "start" | "end") => (
    <span
      key={edge}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={edge === "start" ? t.shortsStart : t.shortsEnd}
      aria-valuemin={1}
      aria-valuemax={sentences.length}
      aria-valuenow={(edge === "start" ? first : last) + 1}
      aria-valuetext={sentences[edge === "start" ? first : last].text}
      onPointerDown={drag}
      onPointerMove={follow(edge)}
      onPointerUp={() => setHeld(null)}
      onPointerCancel={() => setHeld(null)}
      onKeyDown={keys(edge)}
      className={cn("relative mx-[3px] inline-block h-[17px] w-[3px] translate-y-[3px] touch-none rounded-[1px] bg-accent outline-none before:absolute before:-inset-x-2 before:-inset-y-1 before:content-['']", !disabled && "cursor-ew-resize focus-visible:ring-2 focus-visible:ring-accent/50")}
    />
  );
  return (
    <div ref={box} dir="auto" className="min-h-[96px] flex-1 select-none overflow-y-auto rounded-[8px] bg-[var(--studio-well,var(--bg-0))] p-3 text-[13px] leading-[1.65] custom-scrollbar">
      {sentences.slice(from, to + 1).map((sentence, k) => {
        const i = from + k;
        const inside = i >= first && i <= last;
        return (
          <span key={i}>
            {i === first && mark("start")}
            <span data-sentence={i} className={inside ? "text-text-100" : "text-text-100/35"}>{sentence.text}</span>
            {i === last && mark("end")}{" "}
          </span>
        );
      })}
    </div>
  );
}

/** A moment of the video, to the tenth of a second: typed, or moved with the arrows (Shift, a second). */
function TimeField({ label, value, min, max, disabled, onChange }: { label: string; value: number; min: number; max: number; disabled: boolean; onChange: (ms: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const to = (ms: number) => {
    const next = Math.round(Math.max(min, Math.min(max, ms)));
    if (next !== value) onChange(next);
  };
  const commit = () => {
    const ms = text === null ? null : readClock(text);
    setText(null);
    if (ms !== null) to(ms);
  };
  return (
    <label className="flex h-8 min-w-0 items-center rounded-[6px] bg-[var(--studio-well,var(--bg-0))] px-2.5 text-[12px] font-medium text-text-200 focus-within:ring-1 focus-within:ring-inset focus-within:ring-accent/70">
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <input
        value={text ?? clockText(value)}
        disabled={disabled}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape" && text !== null) {
            e.stopPropagation();
            setText(null);
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            setText(null);
            to(value + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 1000 : 100));
          }
        }}
        className="w-[72px] shrink-0 bg-transparent text-right tabular-nums text-text-100 outline-none"
      />
    </label>
  );
}
