import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Film, X } from "lucide-react";
import { DictationError, DictationField } from "@/components/ui/chat-input/Dictation";
import { useDictation } from "@/components/ui/chat-input/useDictation";
import { MicButton } from "@/components/ui/chat-input/VoiceControls";
import { useTranslations } from "@/lib/i18n";
import type { VideoSelection } from "@/lib/video/editorSelection";
import { formatTimecode } from "../timecode";
import { selectionWhat, selectionWhen } from "../videoSelectionLabel";

/**
 * The box "Ask Nyxs…" opens where the user right-clicked: what goes with the message on top,
 * then what they write. Enter sends it to the chat with the selection taken at the click.
 */
export function AskNyxsBox({ x, y, selection, initialText, onSend, onClose }: { x: number; y: number; selection: VideoSelection; initialText?: string; onSend(text: string): void; onClose(): void }) {
  const t = useTranslations().videoTimeline;
  const ref = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(initialText ?? "");
  // Kept inside the window once its size is known, as the context menu is.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
  }, [x, y]);

  const send = (draft: string) => {
    const said = draft.trim();
    if (!said) return;
    onSend(said);
    onClose();
  };
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation({ textareaRef, value: text, onChange: setText, onSend: send });
  const { voice, recording } = dictation;
  const submit = () => {
    if (recording) void voice.stopVoice("send");
    else send(text);
  };
  const when = selectionWhen(selection, formatTimecode);

  return (
    <>
      <div className="fixed inset-0 z-[90]" onPointerDown={onClose} aria-hidden />
      <div
        ref={ref}
        role="dialog"
        aria-label={t.askNyxs}
        data-webview-hole
        onPointerDown={(e) => e.stopPropagation()}
        className="fixed z-[91] w-[320px] rounded-[8px] border border-bg-300 bg-bg-100 p-2.5 shadow-2xl"
        style={{ left: x, top: y }}
      >
        <p className="mb-1.5 flex min-w-0 items-center gap-1.5 text-[12px] text-text-400">
          <Film className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            {selectionWhat(selection, t)}
            {when && ` · ${when}`}
          </span>
        </p>
        <DictationField
          dictation={dictation}
          textareaRef={textareaRef}
          autoFocus
          value={text}
          placeholder={t.askPlaceholder}
          onChange={setText}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") onClose();
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <DictationError error={dictation.error} />
        <div className="mt-2 flex items-center gap-2">
          <MicButton voice={voice} menu="start" />
          <button type="button" onClick={onClose} aria-label={t.askCancel} className="ml-auto flex h-7 w-7 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-200">
            <X className="h-4 w-4" />
          </button>
          <button type="button" disabled={!text.trim() && !recording} onClick={submit} aria-label={t.askSend} className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-text-100 text-bg-0 disabled:opacity-40">
            <ArrowUp className="h-4 w-4" />
          </button>
        </div>
      </div>
    </>
  );
}
