import { useRef, useState, type ReactNode } from "react";
import { ArrowUpDown, Captions, Ellipsis, Eye, EyeOff, FileDown, FileType, Languages, Loader2, RotateCw, Rows2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SettingSelect } from "@/components/settings/SettingSelect";
import { getLanguage, useTranslations, type Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SECOND_SIZE } from "@/lib/video/captionLook";
import type { SubtitleLanguages } from "@/lib/video/captionLanguages";
import { captionTrack, removeSecond, setSecondLook, swapTrackLanguages, trackLanguage, trackPhrases, type CaptionTrack } from "@/lib/video/subtitleActions";
import { LEGACY_ENCODINGS, type SubtitleFormat } from "@/lib/video/subtitleFile";
import { SUBTITLE_LANGUAGES, subtitleLanguageName } from "@/lib/video/subtitleLanguages";
import { useTimelineStore } from "@/lib/video/timelineStore";
import type { Composition } from "@/lib/video/timelineSchema";
import { getVideoSettings, setVideoSettings } from "@/lib/video/videoSettings";
import { Segmented, SliderField } from "../inspector/fields";
import { ContextMenu, type MenuItem } from "../timeline/TimelineMenus";
import { applyCaptionStyle } from "./captionActions";
import { cancelImport, editCaptions, jobKey, noModelText, placeImport, rereadImport, saveSubtitles, translateCaptions, translationPlan, useCaptionLanguages, type PendingImport } from "./captionLanguageActions";

type T = Translations["videoLibrary"];

/** Who reads each old encoding, in their own words. */
const ENCODING_NAMES: Record<(typeof LEGACY_ENCODINGS)[number], string> = {
  "windows-1252": "English, Español, Français…",
  "windows-1250": "Čeština, Polski, Magyar…",
  "windows-1251": "Русский, Українська…",
  "windows-1253": "Ελληνικά",
  "windows-1254": "Türkçe",
  "windows-1255": "עברית",
  "windows-1256": "العربية",
  shift_jis: "日本語",
  gb18030: "简体中文",
  big5: "繁體中文",
  "euc-kr": "한국어",
};

/** The language to offer first: the last one picked, or English, or the interface's for an English video. */
function firstLanguage(from: string | undefined): string {
  const same = (a: string, b: string | undefined) => a.split("-")[0] === b?.split("-")[0];
  // Settings › Subtitles, which also keeps the last one picked here.
  const saved = getVideoSettings().subtitleLanguage;
  if (saved && !same(saved, from)) return saved;
  if (!same("en", from)) return "en";
  const own = getLanguage();
  return SUBTITLE_LANGUAGES.find((c) => same(c, own) && !same(c, from)) ?? "es";
}

function Box({ children }: { children: ReactNode }) {
  return <div className="mx-3 mb-2.5 @container flex shrink-0 flex-col gap-2 rounded-[8px] bg-[var(--studio-well,var(--bg-0))] p-2.5 text-[12px]">{children}</div>;
}

function Line({ icon: Icon, label, note, children }: { icon: typeof Captions; label: string; note?: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-6 items-center gap-2 font-medium text-text-200">
      <Icon className="h-[15px] w-[15px] shrink-0 text-text-400" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {/* In a narrow panel the buttons stay and this goes. */}
      {note && <span className={cn("shrink-0 text-[11.5px] font-normal tabular-nums text-text-400", children && "hidden @[200px]:inline")}>{note}</span>}
      {children}
    </div>
  );
}

const Hint = ({ children }: { children: ReactNode }) => <p className="text-[11.5px] leading-[1.4] text-text-300">{children}</p>;

function SmallIcon({ label, onClick, children, expanded }: { label: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; children: ReactNode; expanded?: boolean }) {
  return (
    <button type="button" aria-label={label} aria-expanded={expanded} onClick={onClick} className={cn("-mx-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-200 hover:text-text-100", expanded && "bg-bg-200 text-text-100")}>
      {children}
    </button>
  );
}

/** The top of the Subtitles tab: the composition's captions by language, where they come from and where
 *  they go. */
export function CaptionLanguages({ workspace, slug }: { workspace: string; slug: string }) {
  const t = useTranslations().videoLibrary;
  const comp = useTimelineStore((s) => s.timeline?.compositions.find((c) => c.id === s.compositionId) ?? null);
  const selected = useTimelineStore((s) => s.selection.clipIds[0]);
  const { pending, placing, job } = useCaptionLanguages();
  if (!comp) return null;
  if (pending) return <ImportBox key={pending.name} t={t} pending={pending} placing={placing} />;
  const track = captionTrack(comp, selected);
  if (!track) return <EmptyBox t={t} comp={comp} placing={placing} />;
  return <TrackBox key={track.trackId} t={t} comp={comp} track={track} name={slug} job={job?.key === jobKey(workspace, slug, comp.id, track.trackId) ? job : null} busy={!!job} />;
}

function EmptyBox({ t, comp, placing }: { t: T; comp: Composition; placing: boolean }) {
  const soundSent = useTranslations().videoPanel.soundSentNote;
  const speech = comp.tracks.some((tr) => tr.clips.some((c) => c.type === "video" || c.type === "audio"));
  return (
    <Box>
      {placing ? (
        <Line icon={Captions} label={t.subsPlacing}>
          <Loader2 className="h-3.5 w-3.5 animate-spin text-text-400" />
        </Line>
      ) : (
        <>
          {speech && (
            <Button variant="primary" className="w-full text-[12.5px]" onClick={() => void applyCaptionStyle(getVideoSettings().captionStyle)}>
              {t.subsTranscribe}
            </Button>
          )}
          {speech && <Hint>{soundSent}</Hint>}
          <Hint>{t.subsDropHint}</Hint>
        </>
      )}
    </Box>
  );
}

function ImportBox({ t, pending, placing }: { t: T; pending: PendingImport; placing: boolean }) {
  const [as, setAs] = useState<"second" | "replace">("second");
  return (
    <Box>
      <Line icon={Captions} label={pending.name} note={phrases(t, pending.cues.length)} />
      {!pending.sure && (
        <>
          <div dir="auto" className="rounded-[6px] bg-bg-100 px-2 py-1.5 text-[11.5px] leading-[1.4] text-text-200">
            {pending.cues.slice(0, 2).map((c, i) => (
              <div key={i} className="truncate">{c.text.replace(/\n/g, " ")}</div>
            ))}
          </div>
          <Hint>{t.subsLooksWrong}</Hint>
          <SettingSelect
            pane
            filled
            align="left"
            ariaLabel={t.subsLooksWrong}
            value={pending.encoding}
            placeholder={pending.encoding.toUpperCase()}
            options={LEGACY_ENCODINGS.map((id) => ({ id: id as string, label: ENCODING_NAMES[id] }))}
            onChange={rereadImport}
          />
        </>
      )}
      {pending.trackId && <Segmented value={as} onChange={setAs} options={[{ value: "second", label: t.subsSecond }, { value: "replace", label: t.subsReplace }]} />}
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" className="text-[12.5px]" onClick={cancelImport} disabled={placing}>{t.subsCancel}</Button>
        <Button variant="primary" className="text-[12.5px]" disabled={placing} onClick={() => void placeImport(pending.trackId ? as : "new")}>
          {placing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t.subsAdd}
        </Button>
      </div>
    </Box>
  );
}

const phrases = (t: T, n: number) => (n === 1 ? t.subsPhrase : t.subsPhrases).replace("{n}", String(n));

function TrackBox({ t, comp, track, name, job, busy }: { t: T; comp: Composition; track: CaptionTrack; name: string; job: ReturnType<typeof useCaptionLanguages>["job"]; busy: boolean }) {
  const lang = getLanguage();
  const from = trackLanguage(track);
  const second = track.clips.find((c) => c.second)?.second;
  const spoken = trackPhrases(track, comp.fps);
  const translated = spoken.filter((p) => p.second).length;
  // Null: not choosing. A language: the box that says who translates is open.
  const [choice, setChoice] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ kind: "more" | "save"; x: number; y: number } | null>(null);
  const [format, setFormat] = useState<SubtitleFormat>("srt");
  const nameOf = (code: string | undefined, other: string) => (code && code !== "und" ? subtitleLanguageName(code, lang) : other);
  const firstName = nameOf(from, t.subsOriginal);
  const secondName = nameOf(second?.language, t.subsSecond);
  const openMenu = (kind: "more" | "save") => (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ kind, x: r.left, y: r.bottom + 4 });
  };
  const save = (which: SubtitleLanguages) => void saveSubtitles(name, which, format);
  const items: (MenuItem | null)[] =
    menu?.kind === "save"
      ? [
          { label: firstName, icon: Captions, onSelect: () => save("first") },
          ...(second ? [{ label: secondName, icon: Languages, onSelect: () => save("second") }, { label: t.subsBoth, icon: Rows2, onSelect: () => save("both") }] : []),
          null,
          { label: t.subsFormat, icon: FileType, onSelect: () => {}, chips: (["srt", "vtt"] as const).map((f) => ({ label: f.toUpperCase(), active: format === f, onSelect: () => { setFormat(f); setMenu(menu); } })) },
        ]
      : [
          { label: t.subsMakeMain, icon: ArrowUpDown, onSelect: () => editCaptions((tl, c) => swapTrackLanguages(tl, c, track)) },
          // One translation at a time: while another one runs it isn't offered.
          ...(busy ? [] : [{ label: t.subsRetranslate, icon: RotateCw, onSelect: () => setChoice(second?.language ?? firstLanguage(from)) }]),
          null,
          { label: t.subsRemove, icon: Trash2, danger: true, onSelect: () => editCaptions((tl, c) => removeSecond(tl, c, track.trackId)) },
        ];

  return (
    <Box>
      <Line icon={Captions} label={firstName} note={phrases(t, spoken.length)} />
      {job ? (
        <TranslatingRow t={t} job={job} name={subtitleLanguageName(job.language, lang)} />
      ) : choice !== null ? (
        <Translate t={t} comp={comp} trackId={track.trackId} from={from} choice={choice} onChoice={setChoice} />
      ) : second ? (
        <>
          <Line icon={Languages} label={secondName} note={phrases(t, translated)}>
            <SmallIcon label={second.hidden ? t.subsShow : t.subsHide} onClick={() => editCaptions((tl, c) => setSecondLook(tl, c, track.trackId, { hidden: second.hidden ? undefined : true }))}>
              {second.hidden ? <EyeOff className="h-[15px] w-[15px]" /> : <Eye className="h-[15px] w-[15px]" />}
            </SmallIcon>
            <SmallIcon label={t.subsMore} expanded={menu?.kind === "more"} onClick={openMenu("more")}>
              <Ellipsis className="h-[15px] w-[15px]" />
            </SmallIcon>
          </Line>
          {!second.hidden && (
            <div className="flex flex-col gap-2 [--studio-well:var(--bg-100)]">
              <div className="flex">
                <SliderField
                  label={t.subsSize}
                  value={Math.round((second.size ?? SECOND_SIZE) * 100)}
                  range={[40, 120]}
                  min={30}
                  max={200}
                  suffix="%"
                  onChange={(v) => editCaptions((tl, c) => setSecondLook(tl, c, track.trackId, { size: v / 100 }), "captions:second-size")}
                />
              </div>
              <Segmented
                value={second.position ?? "below"}
                onChange={(position) => editCaptions((tl, c) => setSecondLook(tl, c, track.trackId, { position }))}
                options={[{ value: "below", label: t.subsBelow }, { value: "above", label: t.subsAbove }]}
              />
            </div>
          )}
        </>
      ) : (
        <Button variant="ghost" className="w-full min-w-0 bg-bg-100 px-2 text-[12.5px] text-text-100" disabled={busy} onClick={() => setChoice(firstLanguage(from))}>
          <Languages className="hidden h-3.5 w-3.5 shrink-0 text-text-300 @[170px]:block" />
          <span className="truncate">{t.subsAddSecond}</span>
        </Button>
      )}
      {choice === null && (
        <Button variant="ghost" className="w-full min-w-0 bg-bg-100 px-2 text-[12.5px] text-text-100" aria-haspopup="menu" aria-expanded={menu?.kind === "save"} onClick={openMenu("save")}>
          <FileDown className="hidden h-3.5 w-3.5 shrink-0 text-text-300 @[170px]:block" />
          <span className="truncate">{t.subsSave}</span>
        </Button>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </Box>
  );
}

function TranslatingRow({ t, job, name }: { t: T; job: NonNullable<ReturnType<typeof useCaptionLanguages>["job"]>; name: string }) {
  return (
    <>
      <Line icon={Languages} label={name} note={t.subsProgress.replace("{done}", String(job.done)).replace("{total}", String(job.total))} />
      <div role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done} className="h-1 overflow-hidden rounded-[2px] bg-bg-200">
        <div className="h-full rounded-[2px] bg-accent transition-[width]" style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }} />
      </div>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Hint>{t.subsKeepEditing}</Hint>
        </div>
        <Button variant="ghost" className="text-[12.5px]" onClick={job.stop}>{t.subsCancel}</Button>
      </div>
    </>
  );
}

function Translate({ t, comp, trackId, from, choice, onChoice }: { t: T; comp: Composition; trackId: string; from: string | undefined; choice: string; onChoice: (v: string | null) => void }) {
  const lang = getLanguage();
  const plan = translationPlan(comp, trackId);
  const started = useRef(false);
  const start = () => {
    if (started.current) return;
    started.current = true;
    setVideoSettings({ subtitleLanguage: choice });
    void translateCaptions(trackId, choice);
    onChoice(null);
  };
  return (
    <>
      <Line icon={Languages} label={t.subsSecond} />
      <SettingSelect
        pane
        filled
        align="left"
        ariaLabel={t.subsSecond}
        value={choice}
        options={SUBTITLE_LANGUAGES.filter((c) => c !== from).map((id) => ({ id: id as string, label: subtitleLanguageName(id, lang) }))}
        onChange={onChoice}
      />
      {plan.model ? (
        <Hint>
          {t.subsModel.replace("{model}", plan.model)}
          {plan.parts > 1 && ` ${t.subsParts.replace("{n}", String(plan.phrases)).replace("{parts}", String(plan.parts))}`}
        </Hint>
      ) : (
        <Hint>{noModelText()}</Hint>
      )}
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" className="text-[12.5px]" onClick={() => onChoice(null)}>{t.subsCancel}</Button>
        <Button variant="primary" className="text-[12.5px]" disabled={!plan.model} onClick={start}>{t.subsTranslate}</Button>
      </div>
    </>
  );
}
