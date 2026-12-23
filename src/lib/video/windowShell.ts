// Nyxs Video's window as the agent drives and reads it: its pages, its folder and its Settings. The
// window registers itself (VideoApp.tsx), as the editor does with `registerEditorShell`.

/** The window's pages, in the sidebar's order. */
export const WINDOW_PAGES = ["home", "videos", "templates", "library", "channel"] as const;
export type WindowPage = (typeof WINDOW_PAGES)[number];

export interface WindowShell {
  /** The page on screen, or behind the project that is open. */
  page(): WindowPage;
  /** Shows a page: behind the project that is open, if there is one. */
  goTo(page: WindowPage): void;
  /** The folder whose videos it lists. */
  folder(): string | null;
  /** Another folder, kept for the next start, as in the sidebar's list. */
  switchFolder(path: string): Promise<void>;
  /** The page Settings is on (as `videoSettingsNav.tsx` names it), or null while it's closed. */
  settings(): string | null;
  openSettings(page: string | null): void;
}

let shell: WindowShell | null = null;

export function registerWindowShell(next: WindowShell): () => void {
  shell = next;
  return () => {
    if (shell === next) shell = null;
  };
}

/** Null in a test, or before the window has drawn. */
export const windowShell = (): WindowShell | null => shell;

/** Settings' pages as the agent names them, and as the window does. */
export const SETTINGS_PAGES: Readonly<Record<string, string>> = {
  editor: "editor",
  export: "export",
  audio: "audio",
  subtitles: "subtitles",
  record: "record",
  storage: "storage",
  account: "cuenta",
  providers: "providers",
  usage: "uso",
  appearance: "apariencia",
  your_nyxs: "tunyxs",
  notifications: "notificaciones",
  privacy: "privacidad",
  desktop: "escritorio",
};
