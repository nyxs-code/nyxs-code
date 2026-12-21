import { useEffect, useRef, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslations, type Translations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PanelHeader } from "./PanelChrome";
import { CAPTION_STYLES, CAPTION_STYLE_LABEL_KEY, type CaptionStyleDef, type CaptionStyleId } from "@/lib/video/captionStyles";
import { setCaptionStyleDragData } from "../timeline/dnd";
import { hasOsFiles } from "../media";
import { applyCaptionStyle, clearCaptionStyleNotice, useCaptionStyleNotice } from "./captionActions";
import { clearCaptionNote, importSubtitles, useCaptionLanguages } from "./captionLanguageActions";
import { CaptionLanguages } from "./CaptionLanguages";
import { CaptionPicture } from "./CaptionPicture";

const LABEL_KEYS = CAPTION_STYLE_LABEL_KEY as Record<CaptionStyleId, keyof Translations["videoLibrary"]["captionStyles"]>;

/** The Subtitles tab: the captions by language and as files, and every ready-made style, played on its
 *  card while hovered, dropped or double-clicked. */
export function CaptionsPanel({ workspace, slug }: { workspace: string; slug: string }) {
  const tr = useTranslations();
  const t = tr.videoLibrary;
  const names = t.captionStyles;
  const notice = useCaptionStyleNotice();
  const { note, placing } = useCaptionLanguages();
  const [dropping, setDropping] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => clearCaptionStyleNotice(), []);
  const error =
    notice?.kind === "error"
      ? notice.reason === "no-clip" ? t.captionNoClip
        : notice.reason === "not-signed-in" ? t.captionNotSignedIn
        : notice.reason === "no-speech" ? t.captionNoSpeech
        : notice.reason === "no-audio" ? t.captionNoAudio
        : notice.reason === "unavailable" ? tr.videoAgent.captionsServiceDown
        : t.captionFailed.replace("{error}", notice.message ?? "")
      : null;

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
        const [file] = Array.from(e.dataTransfer.files);
        if (file) void importSubtitles(file);
      }}
    >
      <PanelHeader title={t.captions}>
        <Button variant="ghost" className="bg-bg-200 px-2.5 text-[12.5px] text-text-100" onClick={() => fileRef.current?.click()} disabled={placing}>
          {placing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5 text-text-300" />}
          {tr.videoPanel.import}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".srt,.vtt"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            // The same file can be picked again.
            e.target.value = "";
            if (file) void importSubtitles(file);
          }}
        />
      </PanelHeader>
      {notice?.kind === "working" && (
        <div className="mx-2 mb-2 flex items-center gap-1.5 rounded-[6px] bg-bg-200 px-2 py-1.5 text-[11.5px] text-text-300">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
          <span className="min-w-0 flex-1">{t.captionWorking}</span>
        </div>
      )}
      {notice?.kind === "done" && (
        <div className="mx-2 mb-2 flex items-start gap-1 rounded-[6px] bg-bg-200 px-2 py-1.5 text-[11.5px] leading-snug text-text-200">
          <span className="min-w-0 flex-1 break-words">
            {notice.created ? t.captionCreated.replace("{words}", String(notice.words)) : t.captionStyled}
          </span>
          <button type="button" onClick={clearCaptionStyleNotice} aria-label={t.dismiss} className="shrink-0 rounded-[4px] p-0.5 hover:bg-bg-300">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      {error && (
        <div role="alert" className="mx-2 mb-2 flex items-start gap-1 rounded-[6px] bg-red-500/10 px-2 py-1.5 text-[11.5px] leading-snug text-red-600 dark:text-red-400">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button type="button" onClick={clearCaptionStyleNotice} aria-label={t.dismiss} className="shrink-0 rounded-[4px] p-0.5 hover:bg-red-500/10">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      {note && <NoteLine error={note.kind === "error"} text={note.text} dismiss={t.dismiss} onDismiss={clearCaptionNote} />}
      <CaptionLanguages workspace={workspace} slug={slug} />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2.5 custom-scrollbar">
        <p className="mx-0.5 mb-2 text-[12px] font-semibold text-text-100">{t.subsStyles}</p>
        <div className="flex flex-col gap-1.5">
          {CAPTION_STYLES.map((def) => (
            <CaptionCard key={def.id} def={def} label={names[LABEL_KEYS[def.id]]} />
          ))}
        </div>
        <p className="mx-0.5 mt-2 text-[11px] leading-[1.35] text-text-400">{t.captionHint}</p>
      </div>
      {dropping && (
        <div className="pointer-events-none absolute inset-1 flex items-center justify-center rounded-[8px] border-2 border-dashed border-accent/60 bg-accent/5">
          <span className="text-[12.5px] text-text-200">{t.subsDropHere}</span>
        </div>
      )}
    </div>
  );
}

/** A result or an error of the tab, until it's dismissed. */
function NoteLine({ error, text, dismiss, onDismiss }: { error?: boolean; text: string; dismiss: string; onDismiss: () => void }) {
  return (
    <div role={error ? "alert" : "status"} className={cn("mx-3 mb-2 flex items-start gap-1 rounded-[6px] px-2 py-1.5 text-[11.5px] leading-snug", error ? "bg-red-500/10 text-red-600 dark:text-red-400" : "bg-bg-200 text-text-200")}>
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <button type="button" onClick={onDismiss} aria-label={dismiss} className={cn("shrink-0 rounded-[4px] p-0.5", error ? "hover:bg-red-500/10" : "hover:bg-bg-300")}>
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

function CaptionCard({ def, label }: { def: CaptionStyleDef; label: string }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      draggable
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragStart={(e) => setCaptionStyleDragData(e.dataTransfer, def.id)}
      onDoubleClick={() => void applyCaptionStyle(def.id)}
      className={cn("cursor-grab overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-0))] active:cursor-grabbing", hovered && "ring-1 ring-text-400")}
    >
      <CaptionPicture def={def} playing={hovered} className="h-[72px]" />
      <div className="flex items-center gap-1 px-1.5 py-1 text-[11.5px] text-text-200">
        <span className="min-w-0 truncate">{label}</span>
      </div>
    </div>
  );
}
