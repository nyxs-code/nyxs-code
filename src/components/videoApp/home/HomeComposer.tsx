import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Clock } from "lucide-react";
import { ClaudeIcon } from "@/components/ui/ClaudeIcon";
import { ComposerAttachments } from "@/components/ui/chat-input/Attachments";
import { FileDropOverlay } from "@/components/ui/chat-input/FileDropOverlay";
import { Icons } from "@/components/ui/chat-input/icons";
import { ModelSelector } from "@/components/ui/chat-input/ModelSelector";
import type { AttachedFile, PastedSnippet } from "@/components/ui/chat-input/types";
import { useComposerAttachments } from "@/components/ui/chat-input/useComposerAttachments";
import { useVoiceInput } from "@/components/ui/chat-input/useVoiceInput";
import { MicButton } from "@/components/ui/chat-input/VoiceControls";
import { AspectGlyph } from "@/components/video/AspectGlyph";
import { FORMATS, formatLabels, type FormatId } from "@/components/video/formats";
import { useTranslations } from "@/lib/i18n";
import { isComposingKey } from "@/lib/imeKeys";
import type { PickedElement } from "@/lib/pickedElement";
import { useAutoHeight } from "@/lib/useAutoHeight";
import { useSettings } from "@/lib/useSettings";
import { openVideoManageModels, openVideoProviders } from "../chat/modelDialogs";
import { ChipMenu } from "./ChipMenu";
import type { AskOptions } from "./types";
import { useHomeModel } from "./useHomeModel";

/** The lengths the duration chip offers, in seconds. */
const DURATIONS = [15, 30, 60, 180, 600];
/** The chat composer's: 18 lines. */
const MAX_TEXT_HEIGHT = 19 * 18;

export interface ComposerHandle {
  /** Writes a text in the box, for the user to finish (an idea's request), with the caret at its end. */
  fill: (text: string) => void;
  focus: () => void;
}

/**
 * The start's composer: the chat composer's box (attachments, dropping files on the page,
 * dictation, the model menu) with what a video asks for under it, its format and its length,
 * instead of the folder and permission chips a coding session has.
 */
export function HomeComposer({ format, onFormat, duration, onDuration, onAsk, handleRef }: {
  format: FormatId;
  onFormat: (f: FormatId) => void;
  duration: number;
  onDuration: (seconds: number) => void;
  onAsk: (text: string, options: AskOptions) => void;
  handleRef?: RefObject<ComposerHandle | null>;
}) {
  const t = useTranslations().videoApp;
  const tInput = useTranslations().chatInput;
  const formatNames = formatLabels(useTranslations().videoPanel);
  const enterNewline = (useSettings().settings as { enterNewline?: boolean }).enterNewline ?? false;
  const model = useHomeModel();
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const [pastedContent, setPastedContent] = useState<PastedSnippet[]>([]);
  // The start has no page to pick elements from; the attachments row still takes the list.
  const [elements, setElements] = useState<PickedElement[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(textareaRef, message, MAX_TEXT_HEIGHT);
  const { dropZone, fileInputRef, focusComposer, pickFiles, handleFiles, handlePaste } = useComposerAttachments({ textareaRef, setFiles, setPastedContent, acceptDrops: true });

  // The caret goes to the end of a filled text once it is in the box.
  const caretAtEnd = useRef(false);
  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      fill: (text) => {
        caretAtEnd.current = true;
        setMessage(text);
      },
      focus: () => textareaRef.current?.focus(),
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef]);
  useEffect(() => {
    const box = textareaRef.current;
    if (!caretAtEnd.current || !box) return;
    caretAtEnd.current = false;
    box.focus();
    box.setSelectionRange(message.length, message.length);
  }, [message]);

  const hasContent = Boolean(message.trim() || files.length || pastedContent.length);
  const send = (text: string) => {
    if (!text.trim() && !files.length && !pastedContent.length) return;
    onAsk(text, { format, duration, model: model.selectedModel, effort: model.effort, files, pastedContent });
    setMessage("");
    setFiles([]);
    setPastedContent([]);
  };

  const voice = useVoiceInput({
    textareaRef,
    onTranscript: (text, sendNow) => {
      const next = message && text && !/\s$/.test(message) ? `${message} ${text}` : message + text;
      if (sendNow) send(next);
      else setMessage(next);
      textareaRef.current?.focus();
    },
  });

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(e) || e.key !== "Enter") return;
    const withMod = e.ctrlKey || e.metaKey;
    // The chat's rule: Enter sends, unless Settings says Enter writes a line (then Ctrl+Enter).
    if (enterNewline ? !withMod : e.shiftKey) return;
    e.preventDefault();
    if (voice.voiceState === "recording") void voice.stopVoice("send");
    else send(message);
  };

  const formatOptions = FORMATS.map((f) => ({
    id: f.id,
    label: `${formatNames[f.id]} ${f.ratio}`,
    note: `${f.width}×${f.height}`,
    icon: <AspectGlyph width={f.width} height={f.height} size={14} />,
  }));
  const durationOptions = DURATIONS.map((s) => ({
    id: s,
    label: s < 60 ? t.seconds.replace("{n}", String(s)) : t.minutes.replace("{n}", String(s / 60)),
    icon: <Clock className="h-3.5 w-3.5" />,
  }));

  return (
    <div data-composer className="relative w-full font-sans">
      <div className="!box-content relative z-10 flex cursor-text flex-col items-stretch rounded-[8px] border border-black/[0.22] bg-bg-100 font-sans antialiased shadow-[0_2px_14px_0_rgba(0,0,0,0.05)] transition-[border-color,box-shadow] duration-[120ms] ease-[cubic-bezier(.32,.72,0,1)] focus-within:border-text-500/70 hover:border-text-500/50 dark:border-white/[0.14]">
        <div className="flex flex-col gap-1.5 px-3 py-[7px]">
          <ComposerAttachments attachedElements={elements} setAttachedElements={setElements} files={files} setFiles={setFiles} pastedContent={pastedContent} setPastedContent={setPastedContent} />
          <div className="flex items-end gap-1.5">
            <button
              type="button"
              onClick={pickFiles}
              aria-label={tInput.addFilesOrPhotos}
              className="mb-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-text-400 transition-colors duration-[120ms] ease-[cubic-bezier(.32,.72,0,1)] hover:bg-bg-200 hover:text-text-200 active:scale-95"
            >
              <ClaudeIcon name="Add" className="h-4 w-4" />
            </button>
            <div className="relative min-w-0 flex-1 self-center text-text-100">
              <textarea
                ref={textareaRef}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onPaste={handlePaste}
                onKeyDown={onKeyDown}
                placeholder={voice.voiceState === "recording" ? tInput.voiceRecording : t.placeholder}
                aria-label={t.placeholder}
                rows={1}
                className="custom-scrollbar block w-full resize-none overflow-hidden border-0 bg-transparent py-0 text-[13px] font-normal leading-[19px] text-text-100 antialiased outline-none placeholder:text-text-500"
                style={{ minHeight: "19px" }}
              />
            </div>
            {hasContent && (
              <button
                type="button"
                onClick={() => send(message)}
                aria-label={tInput.sendMessage}
                data-tooltip={tInput.sendMessage}
                data-tooltip-kbd={enterNewline ? "Ctrl+Enter" : "Enter"}
                className="mb-0.5 inline-flex h-7 w-7 shrink-0 animate-fade-in items-center justify-center rounded-[7px] text-text-300 transition-colors duration-[120ms] hover:bg-bg-200 hover:text-text-100 active:scale-95"
              >
                <Icons.Enter className="h-4 w-4" />
              </button>
            )}
            <MicButton voice={voice} />
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between gap-1.5 px-1 pt-1.5">
        <div className="flex shrink-0 items-center gap-1">
          <ChipMenu label={t.format} value={format} options={formatOptions} onChange={onFormat} />
          <ChipMenu label={t.duration} value={duration} options={durationOptions} onChange={onDuration} />
        </div>
        {/* The chat's model menu opens upwards, over the conversation; here the composer is at the
            top of the page, so it opens under the chip instead. */}
        <div className="flex min-w-0 items-center gap-1 [&_[data-composer-menu]]:bottom-auto [&_[data-composer-menu]]:top-full [&_[data-composer-menu]]:mb-0 [&_[data-composer-menu]]:mt-2">
          <ModelSelector
            models={model.models}
            selectedModel={model.selectedModel}
            onSelect={model.onModelChange}
            onConnectProvider={openVideoProviders}
            onManageModels={openVideoManageModels}
            effort={model.effort}
            onEffortChange={model.onEffortChange}
            effortLevels={model.effortLevels}
            allowUltracode={false}
          />
        </div>
      </div>
      {dropZone && <FileDropOverlay zone={dropZone} />}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) handleFiles(e.target.files);
          e.target.value = "";
          void focusComposer();
        }}
      />
    </div>
  );
}
