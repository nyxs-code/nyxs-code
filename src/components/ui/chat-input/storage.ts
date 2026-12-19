import { livePreview } from "@/lib/attachmentPreviews";
import type { PickedElement } from "@/lib/pickedElement";
import { chosenFolder } from "@/lib/scratch";
import type { AttachedFile, PastedSnippet, SendPayload } from "./types";

/** What was typed in a session and not sent yet. The composer is one component shared by every
 *  session, so without this a half-written message followed you into the next one. */
export interface InputDraft {
    message: string;
    files: AttachedFile[];
    pastedContent: PastedSnippet[];
    elements: PickedElement[];
}

/** The draft of the new-session box of a folder. */
export const newSessionDraft = (workspace: string | null | undefined) => `new:${chosenFolder(workspace) ?? ""}`;

let carried: string | null = null;
/** What is written in the box `key` goes along with the user to the next one: they are choosing in
 *  it where the session works. Null when they stayed. */
export function carryDraft(key: string | null): void {
    carried = key;
}

/** Whether the draft of `key` goes along now that its box shows another. */
export function takeCarriedDraft(key: string): boolean {
    const goes = carried === key;
    carried = null;
    return goes;
}

const DRAFTS_STORAGE_KEY = "nyxs.inputDrafts";
const drafts = new Map<string, InputDraft>();
/** How long typing waits before the texts go to sessionStorage. */
const STORE_DELAY_MS = 400;

/** Only the text survives a reload (sessionStorage); files and picks live in memory. The texts
 *  are read from storage once and kept here: every key used to read, parse and write back every
 *  session's draft. */
let texts: Record<string, string> | null = null;
let storeTimer: ReturnType<typeof setTimeout> | null = null;

function storedDraftTexts(): Record<string, string> {
    if (texts) return texts;
    try {
        const raw = sessionStorage.getItem(DRAFTS_STORAGE_KEY);
        const parsed = raw ? (JSON.parse(raw) as unknown) : null;
        texts = parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
    } catch {
        texts = {};
    }
    return texts;
}

/** Writes the texts now: before the page goes (a reload), or when the delay is up. */
export function flushDraftTexts(): void {
    if (storeTimer) clearTimeout(storeTimer);
    storeTimer = null;
    if (!texts) return;
    try {
        sessionStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(texts));
    } catch { /* storage full or unavailable: the in-memory draft still holds */ }
}

if (typeof window !== "undefined") window.addEventListener("pagehide", flushDraftTexts);

export function loadDraft(key: string): InputDraft | null {
    const kept = drafts.get(key);
    if (kept) return kept;
    const text = storedDraftTexts()[key];
    return typeof text === "string" && text ? { message: text, files: [], pastedContent: [], elements: [] } : null;
}

/** Puts a draft before what its box has already. */
export function addToDraft(key: string, draft: InputDraft): void {
    const now = loadDraft(key);
    saveDraft(key, {
        message: [draft.message, now?.message ?? ""].filter((m) => m.trim()).join("\n\n"),
        files: [...draft.files, ...(now?.files ?? [])],
        pastedContent: [...draft.pastedContent, ...(now?.pastedContent ?? [])],
        elements: [...draft.elements, ...(now?.elements ?? [])],
    });
}

const returned = new Set<(key: string) => void>();
/** Calls `cb` when something came back to a draft, whose box may be on screen. */
export function onDraftReturned(cb: (key: string) => void): () => void {
    returned.add(cb);
    return () => void returned.delete(cb);
}

/** Gives a message back to the box it was written in, on screen or not, before what the user wrote
 *  there meanwhile. */
export function returnToDraft(key: string, payload: SendPayload): void {
    // A thumbnail freed once the message seemed to be on its way is drawn again.
    addToDraft(key, { message: payload.message, files: payload.files.map(livePreview), pastedContent: payload.pastedContent, elements: payload.elements ?? [] });
    for (const cb of [...returned]) cb(key);
}

export function saveDraft(key: string, draft: InputDraft): void {
    const empty = !draft.message && !draft.files.length && !draft.pastedContent.length && !draft.elements.length;
    if (empty) drafts.delete(key);
    else drafts.set(key, draft);
    const all = storedDraftTexts();
    if ((all[key] ?? "") === draft.message) return;
    if (draft.message) all[key] = draft.message;
    else delete all[key];
    storeTimer ??= setTimeout(flushDraftTexts, STORE_DELAY_MS);
}
