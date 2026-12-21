import { useSyncExternalStore } from "react";
import { canRecord, getRecorder, isRecording, type RecordKind } from "@/lib/video/recorder";
import { openLibrary } from "../library/openLibrary";

// Whether the media tab shows the recorder instead of the files, and what it would record.

let state: { open: boolean; kind: RecordKind } = { open: false, kind: "voice" };
const listeners = new Set<() => void>();
const set = (next: typeof state) => {
  state = next;
  for (const l of [...listeners]) l();
};

export const getRecordPanel = () => state;
export const useRecordPanel = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => state,
  );

/** Opens it beside the player, with nothing recorded yet: that takes a press of the user's. */
export function openRecordPanel(kind?: RecordKind): void {
  const now = getRecorder();
  const wanted = isRecording(now) ? now.kind : (kind ?? state.kind);
  set({ open: true, kind: canRecord(wanted) ? wanted : "voice" });
  openLibrary("media");
}

export const showRecordKind = (kind: RecordKind): void => set({ ...state, kind });
export const closeRecordPanel = (): void => set({ ...state, open: false });
