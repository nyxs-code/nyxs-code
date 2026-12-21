import type { ReactNode, Ref, RefObject, TextareaHTMLAttributes } from "react";
import { useTranslations } from "@/lib/i18n";
import { openMicSettings } from "@/lib/micAccess";
import type { TranscribeErrorReason } from "@/lib/transcribe";
import { useAutoHeight } from "@/lib/useAutoHeight";
import { cn } from "@/lib/utils";
import { DictationWords } from "./DictationWords";
import { Icons } from "./icons";
import type { Dictation } from "./useDictation";

// What dictating looks like, for every box that uses `useDictation`: the dots, the words landing
// in the text and why it failed. The button is `MicButton` (VoiceControls.tsx).

/** The mound of dots. Inside the element with `boxRef`, which must be a stacking context with its
 *  own background: the dots go under its text. */
export function DictationCanvas({ canvasRef }: { canvasRef: Ref<HTMLCanvasElement> }) {
  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute left-0 top-0 -z-10 rounded-[8px]" />;
}

/** Why the last dictation failed, under the text; nothing otherwise. */
export function DictationError({ error }: { error: TranscribeErrorReason | null }) {
  const t = useTranslations().chatInput;
  if (!error) return null;
  const text = { "no-mic": t.voiceNoMic, "mic-refused": t.voiceMicRefused, "mic-blocked": t.voiceMicBlocked, "not-signed-in": t.voiceSignIn, empty: t.voiceEmpty, failed: t.voiceFailed }[error];
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-1.5 text-[12px] text-danger">
      <Icons.AlertTriangle className="h-3.5 w-3.5 shrink-0" />
      <span>{text}</span>
      {error === "mic-blocked" && (
        <button type="button" onClick={openMicSettings} className="shrink-0 font-medium underline underline-offset-2 hover:no-underline">
          {t.voiceMicOpenSettings}
        </button>
      )}
    </div>
  );
}

interface DictationTextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> {
  dictation: Dictation;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (next: string) => void;
  /** It grows with its text up to this many px, then it scrolls. */
  maxHeight?: number;
}

/** The text area dictated words land in, in the chat box's type. It has no border or padding of
 *  its own: the copy of the text that shows the words arriving is laid exactly over it. */
export function DictationTextarea({ dictation, textareaRef, value, onChange, placeholder, className, maxHeight = 19 * 18, ...rest }: DictationTextareaProps) {
  const t = useTranslations().chatInput;
  const { recording, showWords, hostRef, regionRef, overlayRef } = dictation;
  useAutoHeight(textareaRef, value, maxHeight);
  return (
    <div ref={hostRef} className="min-w-0 flex-1">
      <div ref={regionRef} className="relative text-text-100">
        {showWords && <DictationWords text={value} overlayRef={overlayRef} />}
        <textarea
          rows={1}
          {...rest}
          ref={textareaRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={recording ? t.voiceRecording : placeholder}
          aria-label={rest["aria-label"] ?? placeholder}
          className={cn(
            "custom-scrollbar relative block w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-[13px] font-normal leading-[19px] antialiased outline-none placeholder:text-text-500",
            showWords ? "text-transparent caret-text-100" : "text-text-100",
            recording && "placeholder:italic",
            className,
          )}
        />
      </div>
    </div>
  );
}

/** The text area in a frame of its own, for a small box with its buttons under it (a comment, a
 *  question about a selection). `children` goes over the frame's bottom edge (a suggestions list). */
export function DictationField({ children, ...props }: DictationTextareaProps & { children?: ReactNode }) {
  const { boxRef, canvasRef } = props.dictation;
  return (
    <div ref={boxRef} className="relative isolate rounded-[6px] border border-bg-300 bg-bg-0 p-2 focus-within:border-accent">
      <DictationCanvas canvasRef={canvasRef} />
      <DictationTextarea rows={3} maxHeight={19 * 8} {...props} />
      {children}
    </div>
  );
}
