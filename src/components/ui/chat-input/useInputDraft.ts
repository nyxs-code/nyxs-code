import { useState, useRef, useEffect } from "react";
import type { PickedElement } from "@/lib/pickedElement";
import { noteComposerTyping } from "@/lib/claudeCodePrewarm";
import type { AttachedFile, PastedSnippet } from "./types";
import { addToDraft, loadDraft, onDraftReturned, saveDraft, takeCarriedDraft, type InputDraft } from "./storage";

/** The unsent message, files, pasted snippets and picked elements of the session `draftKey` names. */
export function useInputDraft(draftKey: string) {
    const [message, setMessage] = useState(() => loadDraft(draftKey)?.message ?? "");
    const [files, setFiles] = useState<AttachedFile[]>(() => loadDraft(draftKey)?.files ?? []);
    const [pastedContent, setPastedContent] = useState<PastedSnippet[]>(() => loadDraft(draftKey)?.pastedContent ?? []);
    const [attachedElements, setAttachedElements] = useState<PickedElement[]>(() => loadDraft(draftKey)?.elements ?? []);

    // Switching sessions files the draft away under the one being left and brings back the
    // other's. Unmounting (new chat ↔ open chat use different composers) files it too.
    const draftRef = useRef<InputDraft>({ message, files, pastedContent, elements: attachedElements });
    const draftKeyRef = useRef(draftKey);
    useEffect(() => {
        const show = () => {
            const next = loadDraft(draftKey);
            setMessage(next?.message ?? "");
            setFiles(next?.files ?? []);
            setPastedContent(next?.pastedContent ?? []);
            setAttachedElements(next?.elements ?? []);
        };
        // A message that couldn't be sent comes back to it.
        const off = onDraftReturned((key) => {
            if (key === draftKey) show();
        });
        if (draftKeyRef.current !== draftKey) {
            if (takeCarriedDraft(draftKeyRef.current)) {
                saveDraft(draftKeyRef.current, { message: "", files: [], pastedContent: [], elements: [] });
                addToDraft(draftKey, draftRef.current);
            } else saveDraft(draftKeyRef.current, draftRef.current);
            draftKeyRef.current = draftKey;
            show();
        }
        return off;
    }, [draftKey]);
    useEffect(() => () => saveDraft(draftKeyRef.current, draftRef.current), []);
    // Saved as it changes, so a reload without switching keeps the text too.
    useEffect(() => {
        draftRef.current = { message, files, pastedContent, elements: attachedElements };
        saveDraft(draftKeyRef.current, draftRef.current);
    }, [message, files, pastedContent, attachedElements]);
    /** Empties the box and forgets its draft now: the message was sent. A first message opens its chat
     *  before the emptied box is ever drawn, and this box, going away, saved the sent text again: it
     *  was waiting in the next new session. */
    const clearDraft = () => {
        draftRef.current = { message: "", files: [], pastedContent: [], elements: [] };
        saveDraft(draftKeyRef.current, draftRef.current);
        setMessage("");
        setFiles([]);
        setPastedContent([]);
        setAttachedElements([]);
    };
    // The first character in an empty box: a Claude Code session's process can start meanwhile.
    const typedRef = useRef(message.trim() !== "");
    useEffect(() => {
        const typed = message.trim() !== "";
        if (typed && !typedRef.current) noteComposerTyping(draftKey);
        typedRef.current = typed;
    }, [message, draftKey]);
    return { message, setMessage, files, setFiles, pastedContent, setPastedContent, attachedElements, setAttachedElements, clearDraft };
}
