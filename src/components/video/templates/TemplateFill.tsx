import { useState, type DragEvent } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, Loader2, Music, Plus, Upload, X } from "lucide-react";
import { getLanguage, useTranslations, type Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { TemplateSlot } from "@/lib/video/templates";
import type { TemplateInfo } from "@/lib/video/videoApi";
import { Button } from "@/components/ui/button";
import { hasOsFiles, pathsOfDroppedFiles, PICTURE_EXTENSIONS } from "../media";
import type { SlotProblem, useTemplateFill } from "./useTemplateFill";

const SOUNDS = ["mp3", "wav", "m4a", "aac", "ogg", "flac"];
const SLOT_MIME = "application/x-nyxs-template-slot";
const FIELD = "w-full rounded-[6px] border border-bg-300 bg-bg-0 px-2.5 text-[13px] text-text-100 outline-none placeholder:text-text-400 focus:border-accent/70";

type T = Translations["videoPanel"];

const secs = (n: number) => `${n.toLocaleString(getLanguage(), { maximumFractionDigits: n < 10 ? 1 : 0 })} s`;

function problemText({ error, state }: SlotProblem, length: number | null, kind: TemplateSlot["kind"], t: T): string | null {
  if (error === "unsupported") return kind === "audio" ? t.tplWrongSound : t.tplWrongPicture;
  if (error) return t.tplUnreadable;
  if (state === "ok" || length === null) return null;
  return (state === "slow" ? t.tplWillSlow : kind === "audio" ? t.tplWillEnd : t.tplWillHold).replace("{secs}", secs(length));
}

interface Props {
  template: TemplateInfo;
  fill: ReturnType<typeof useTemplateFill>;
  /** Where dropped files are kept while the video is made; null when there is no folder yet. */
  workspace: string | null;
  name: string;
  onName: (name: string) => void;
  onSubmit: () => void;
}

/** The places of a template to fill: files, chosen all together or one by one, and the texts. */
export function TemplateFill({ template, fill, workspace, name, onName, onSubmit }: Props) {
  const t = useTranslations().videoPanel;
  const [over, setOver] = useState<string | null>(null);
  const pictures = template.slots.filter((s) => s.kind !== "audio");
  const sounds = template.slots.filter((s) => s.kind === "audio");

  const pick = (slot?: TemplateSlot) =>
    void fill.choose(async () => {
      const extensions = slot?.kind === "audio" ? SOUNDS : slot ? PICTURE_EXTENSIONS : [...(pictures.length ? PICTURE_EXTENSIONS : []), ...(sounds.length ? SOUNDS : [])];
      const picked = await openDialog({ multiple: !slot, filters: [{ name: t.media, extensions }] });
      return !picked ? [] : Array.isArray(picked) ? picked : [picked];
    }, slot?.id);
  /** A file from the system, or another place's, let go on this one (on none, files take the empty ones). */
  const drop = (e: DragEvent, slot?: TemplateSlot) => {
    setOver(null);
    const from = e.dataTransfer.getData(SLOT_MIME);
    if (!from && (!workspace || !hasOsFiles(e))) return;
    e.preventDefault();
    e.stopPropagation();
    if (!from && workspace) {
      const files = Array.from(e.dataTransfer.files);
      void fill.choose(() => pathsOfDroppedFiles(workspace, files), slot?.id);
    } else if (slot) fill.swap(from, slot.id);
  };
  const dragOver = (e: DragEvent, slot?: TemplateSlot) => {
    if (!(workspace && hasOsFiles(e)) && !e.dataTransfer.types.includes(SLOT_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    setOver(slot?.id ?? null);
  };
  const slotProps = (slot: TemplateSlot): SlotProps => {
    const f = fill.files[slot.id];
    const file = f && !f.looking ? f.file : null;
    const length = file?.asset?.durationInFrames ? file.asset.durationInFrames / (file.asset.fps ?? 30) : null;
    const problem = fill.problem(slot.id);
    return {
      slot,
      t,
      looking: !!f?.looking,
      filled: !!file?.asset,
      picture: file?.picture ?? null,
      name: file ? (file.asset?.name ?? file.path.replace(/^.*[\\/]/, "")) : null,
      note: problemText(problem, length, slot.kind, t),
      bad: !!problem.error,
      over: over === slot.id,
      onPick: () => pick(slot),
      onClear: () => fill.clear(slot.id),
      drag: {
        draggable: !!file,
        onDragStart: (e: DragEvent) => {
          e.dataTransfer.setData(SLOT_MIME, slot.id);
          e.dataTransfer.effectAllowed = "move";
        },
        onDragOver: (e: DragEvent) => dragOver(e, slot),
        onDragLeave: () => setOver(null),
        onDrop: (e: DragEvent) => drop(e, slot),
      },
    };
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 custom-scrollbar" onDragOver={(e) => dragOver(e)} onDrop={(e) => drop(e)}>
      <label className="block">
        <span className="mb-1.5 block text-[12px] font-medium text-text-200">{t.name}</span>
        <input
          value={name}
          placeholder={template.name}
          onChange={(e) => onName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSubmit();
          }}
          className={cn(FIELD, "h-8")}
        />
      </label>
      {template.missing.length > 0 && (
        <p role="alert" className="mt-2.5 flex items-start gap-1.5 text-[12px] leading-snug text-warning">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          {t.tplLost.replace("{names}", template.missing.map((f) => f.name).join(", "))}
        </p>
      )}
      {fill.error && <p role="alert" className="mt-2.5 break-words rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{fill.error}</p>}
      {template.slots.length > 0 && (
        <div className="mb-2 mt-3.5 flex items-center gap-2">
          <span className="min-w-0 flex-1 text-[12px] font-medium text-text-200">{pictures.length ? t.tplYourFiles : t.tplSounds}</span>
          {fill.extra > 0 && <span role="status" className="text-[11.5px] text-text-400">{(fill.extra === 1 ? t.tplExtraOne : t.tplExtra).replace("{n}", String(fill.extra))}</span>}
          {template.slots.length > 1 && (
            <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={() => pick()} disabled={fill.looking || !fill.ready}>
              <Upload className="h-3.5 w-3.5 text-text-300" />
              {t.tplPickMany}
            </Button>
          )}
        </div>
      )}
      {pictures.length > 0 && (
        <div className="grid grid-cols-2 gap-x-2.5 gap-y-3 min-[480px]:grid-cols-3">
          {pictures.map((s) => (
            <PictureSlot key={s.id} {...slotProps(s)} example={template.examples[s.id]} />
          ))}
        </div>
      )}
      {sounds.length > 0 && pictures.length > 0 && <div className="mb-1 mt-4 text-[12px] font-medium text-text-200">{t.tplSounds}</div>}
      {sounds.map((s) => (
        <SoundSlot key={s.id} {...slotProps(s)} />
      ))}
      {template.texts.length > 0 && (
        <>
          <div className="mb-1.5 mt-4 text-[12px] font-medium text-text-200">{t.tplTexts}</div>
          <div className="grid gap-1.5 pb-1">
            {template.texts.map((x) => (
              <textarea
                key={x.key}
                rows={Math.min(3, x.text.split("\n").length)}
                aria-label={x.text}
                placeholder={x.text}
                value={fill.texts[x.key] ?? ""}
                onChange={(e) => fill.setText(x.key, e.target.value)}
                className={cn(FIELD, "resize-none py-[5px] leading-5")}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

interface SlotProps {
  slot: TemplateSlot;
  t: T;
  looking: boolean;
  /** It has a file that can be used. */
  filled: boolean;
  picture: string | null;
  name: string | null;
  note: string | null;
  /** The file can't be used. */
  bad: boolean;
  over: boolean;
  onPick: () => void;
  onClear: () => void;
  drag: { draggable: boolean; onDragStart: (e: DragEvent) => void; onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void };
}

function PictureSlot({ slot, t, looking, filled, picture, name, note, bad, over, onPick, onClear, drag, example }: SlotProps & { example: string | undefined }) {
  const src = picture ?? (filled ? null : example);
  return (
    <div className="group relative min-w-0" {...drag}>
      <button type="button" onClick={onPick} aria-label={`${slot.name}, ${secs(slot.seconds)}: ${name ?? t.tplPick}`} className="peer block w-full min-w-0 text-left outline-none">
        <span className={cn("relative block aspect-[16/10] overflow-hidden rounded-[6px] bg-bg-0 [button:focus-visible>&]:ring-2 [button:focus-visible>&]:ring-accent", over ? "ring-2 ring-accent" : filled ? "group-hover:ring-1 group-hover:ring-text-400" : "border border-dashed border-text-400")}>
          {src && <img src={convertFileSrc(src)} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />}
          {!filled && (
            <span className="absolute inset-0 flex items-center justify-center gap-1.5 bg-[color-mix(in_srgb,var(--bg-0)_72%,transparent)] text-[12px] font-medium text-text-100">
              {looking ? (
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
              ) : bad ? (
                <AlertTriangle className="h-4 w-4 text-warning" />
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" />
                  {t.tplPick}
                </>
              )}
            </span>
          )}
          <span className="absolute bottom-[5px] right-[5px] rounded-[4px] bg-black/60 px-[5px] py-px text-[10.5px] font-semibold tabular-nums text-white">{secs(slot.seconds)}</span>
        </span>
        <span className={cn("mt-[5px] block truncate text-[11.5px]", filled ? "text-text-200" : "text-text-400")}>{name ?? t.tplExample.replace("{name}", slot.name)}</span>
        {note && <span className={cn("block text-[11px] leading-snug", bad ? "text-danger" : "text-warning")}>{note}</span>}
      </button>
      {name && <ClearButton label={t.tplClear} onClick={onClear} className="absolute right-[5px] top-[5px] bg-black/60 text-white opacity-0 hover:bg-black/80 focus-visible:opacity-100 group-hover:opacity-100" />}
    </div>
  );
}

function SoundSlot({ slot, t, looking, filled, name, note, bad, over, onPick, onClear, drag }: SlotProps) {
  return (
    <div className={cn("-mx-2 flex min-h-[42px] items-center gap-2.5 rounded-[6px] px-2 py-1", over ? "ring-2 ring-accent" : "hover:bg-bg-200/50")} {...drag}>
      <span className="flex h-[30px] w-12 shrink-0 items-center justify-center rounded-[6px] bg-bg-0 text-text-400">{looking ? <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" /> : <Music className="h-3.5 w-3.5" />}</span>
      <span className="min-w-0 flex-1 leading-[1.35]">
        <span className={cn("block truncate text-[12.5px]", filled ? "text-text-100" : "text-text-400")}>{name ?? t.tplExample.replace("{name}", slot.name)}</span>
        <span className={cn("block text-[11px] tabular-nums", bad ? "text-danger" : note ? "text-warning" : "text-text-400")}>{note ?? secs(slot.seconds)}</span>
      </span>
      {name && <ClearButton label={t.tplClear} onClick={onClear} className="text-text-300 hover:bg-bg-200 hover:text-text-100" />}
      <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12px] text-text-100" onClick={onPick}>
        {t.tplPick}
      </Button>
    </div>
  );
}

function ClearButton({ label, onClick, className }: { label: string; onClick: () => void; className: string }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px]", className)}>
      <X className="h-3 w-3" />
    </button>
  );
}
