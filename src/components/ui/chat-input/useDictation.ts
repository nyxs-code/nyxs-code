import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { shortcutFor } from "@/lib/keyBindings";
import { LiveDraft, joinDraft } from "@/lib/liveDraft";
import type { TranscribeErrorReason } from "@/lib/transcribe";
import { useDictationDots } from "./useDictationDots";
import { useVoiceInput, type VoiceSend } from "./useVoiceInput";

interface DictationOptions {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** The box's text, and how to change it. */
  value: string;
  onChange: (next: string) => void;
  /** Enter while listening: the draft with what was said, once it arrives. `false` leaves it in the
   *  box, not sent. */
  onSend: (draft: string, send: Exclude<VoiceSend, false>) => boolean | void;
  /** Dictate with the user's Claude plan. Left out, it does when the model chosen in Nyxs is on it. */
  claude?: boolean;
}

/**
 * Dictating into a text box, the same everywhere in Nyxs: the words land in the text as they are
 * said, the mound of dots rises from the box and follows the voice, the shortcut (Ctrl+D) starts
 * and stops it, and a failure says why. Every box with a microphone uses this with the pieces of
 * `Dictation.tsx`; none records or draws on its own (skill nyxs-reuse).
 */
export function useDictation({ textareaRef, value, onChange, onSend, claude }: DictationOptions) {
  const liveRef = useRef<LiveDraft | null>(null);
  const caretRef = useRef<number | null>(null);
  const valueRef = useRef(value);
  // In the commit itself: a later effect would put an older text back over words that arrived
  // in between, and they would look like an edit of the user's.
  useLayoutEffect(() => {
    valueRef.current = value;
  }, [value]);
  useEffect(() => {
    if (caretRef.current == null) return;
    const at = caretRef.current;
    caretRef.current = null;
    textareaRef.current?.focus();
    textareaRef.current?.setSelectionRange(at, at);
  }, [value, textareaRef]);

  const put = (next: string, caret: number) => {
    valueRef.current = next;
    caretRef.current = caret;
    onChange(next);
  };

  // Why the last dictation failed, so the box says it instead of pretending nothing happened.
  const [error, setError] = useState<TranscribeErrorReason | null>(null);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onError = useCallback((reason: TranscribeErrorReason) => {
    setError(reason);
    if (errorTimer.current) clearTimeout(errorTimer.current);
    errorTimer.current = setTimeout(() => setError(null), reason === "mic-blocked" ? 20_000 : 5000);
  }, []);
  useEffect(() => () => {
    if (errorTimer.current) clearTimeout(errorTimer.current);
  }, []);

  // Live dictation writes into the draft as the words come, around what the user edits.
  const onLiveText = (text: string) => {
    const current = valueRef.current;
    const live = liveRef.current ?? (liveRef.current = new LiveDraft(current));
    const next = live.update(text, current);
    if (next === current) return;
    // The caret follows the words, unless the user is fixing something further back.
    const caret = caretRef.current ?? textareaRef.current?.selectionStart ?? current.length;
    put(next, caret < current.length ? caret : next.length);
  };

  const onTranscript = (text: string, send: VoiceSend) => {
    setError(null);
    const live = liveRef.current;
    liveRef.current = null;
    // The final transcript replaces the live words; what the user edited stays as is.
    const draft = live ? live.update(text, valueRef.current) : joinDraft(valueRef.current, text);
    if (send && onSend(draft, send) !== false) return;
    if (draft !== valueRef.current) put(draft, draft.length);
    textareaRef.current?.focus();
  };

  const voice = useVoiceInput({ textareaRef, onTranscript, onLiveText, onError, claude });
  const { voiceState, getVoiceLevel, toggleVoice, cancelVoice } = voice;
  const dots = useDictationDots(voiceState, getVoiceLevel, value);

  const toggleRef = useRef(toggleVoice);
  useEffect(() => {
    toggleRef.current = voiceState === "transcribing" ? () => {} : toggleVoice;
  });
  /** On the element the shortcut works from (`DictationTextarea` puts it on itself). */
  const hostRef = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || shortcutFor(e) !== "dictation") return;
      e.preventDefault();
      e.stopPropagation();
      toggleRef.current();
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, []);

  /** Call it when the box is emptied by a send: words that came and were sent in one go never
   *  reached a commit, and the next dictation would start from them. */
  const forget = useCallback(() => {
    valueRef.current = "";
  }, []);
  /** Call it when the box closes: drops what is being recorded. */
  const cancel = useCallback(() => {
    liveRef.current = null;
    setError(null);
    cancelVoice();
  }, [cancelVoice]);

  return { voice, recording: voiceState === "recording", error, hostRef, forget, cancel, ...dots };
}

export type Dictation = ReturnType<typeof useDictation>;
