// The browser of a cloud session's agent: a Chromium with no window in its computer, run by Rust
// (src-tauri/src/headless_browser). The tools are the built-in browser's own (browserTools.ts); this
// only offers them tabs, as the preview panel does in the app (previewControl.ts).
import { classifyAddress } from "@/components/views/preview/addressInput";
import { browserSearch } from "@/lib/featureSettings";
import { invoke } from "@/lib/ipc";
import {
  OPEN_PREVIEW_EVENT,
  previewSlotOf,
  registerPreviewBrowser,
  registerPreviewTab,
  setPreviewFront,
  setPreviewSlots,
  siteLoadedText,
  type JpegShot,
  type PreviewController,
} from "@/lib/previewControl";
import { searchUrl } from "@/lib/searchEngines";
import { joinPath } from "@/tools/paths";

/** What the agent has to know of this browser, besides what its tools say. */
export const BROWSER_NOTE = `- The built-in browser works here, and its tools are the same: use it to open and try what you build. It is a Chromium with no window in this computer, so your dev server's http://localhost:PORT opens in it. The user doesn't see it, whatever the tools say of a panel: tell them what you checked, and show them a screenshot when the look matters (each one says where it was saved). Its cookies and storage are this session's alone and go when it closes, after a while without use. Dialogs (alert, confirm, prompt) are accepted by themselves and noted in console_logs; downloads are refused.`;

interface Opened {
  url: string;
  title: string;
  complete: boolean;
}

/** A screen to lay a page out for until its picture says its size. */
const SCREEN = { x: 0, y: 0, width: 1280, height: 800 };

/** The address Chromium opens for what the agent wrote: a website, a search or a file. */
export async function addressFor(asked: string, folder: string | null): Promise<string> {
  const target = classifyAddress(asked);
  if (target.kind === "web") return target.url;
  if (target.kind === "search") return searchUrl(target.query, browserSearch());
  const path = target.path;
  if (/^[a-z]+:/i.test(path)) return path;
  // What follows a page's name stays out of the file's.
  const [, file, rest] = /^([^?#]*)(.*)$/s.exec(path)!;
  if (!file.startsWith("/") && !folder) throw new Error("This session has no folder yet: pass the file's whole path.");
  const full = file.startsWith("/") ? file : joinPath(folder!, file.replace(/^\.\//, ""));
  if (!/\.html?$/i.test(full)) return `file://${encodeURI(full).replace(/[?#]/g, encodeURIComponent)}`;
  // A page is served, not read as a file: its modules and requests work as on a server.
  const slash = full.lastIndexOf("/");
  const site = await invoke<string>("agent_set_preview_root", { root: full.slice(0, slash) || "/", profile: null });
  const port = /:(\d+)$/.exec(site)?.[1];
  if (!port) throw new Error(`${asked} couldn't be served.`);
  return `http://nyxspreview.localhost:${port}/${encodeURIComponent(full.slice(slash + 1))}${rest}`;
}

function headlessTab(chat: string, tab: string, folder: () => string | null): PreviewController {
  let url = "";
  const open = async (address: string | null, asked: string) => {
    const page = await invoke<Opened>("headless_browser_open", { chat, tab, url: address });
    url = page.url || url;
    return siteLoadedText(page.complete ? page : null, asked);
  };
  return {
    headless: true,
    info: () => ({ kind: url ? "external" : "empty", url }),
    navigate: async (asked) => open(await addressFor(asked, folder()), asked),
    reload: async () => {
      if (!url) throw new Error("There is no page to reload. Use navigate first.");
      return (await open(null, url)).replace(/^Loaded /, "Reloaded ");
    },
    exec: async (cmd, args = {}, timeoutMs = 15_000) => {
      if (!url) throw new Error("The browser has no page open. Use navigate first.");
      const out = await invoke<string>("preview_agent_run", { tab, cmd, args, timeoutMs });
      url = /^Done\. The page navigated to (\S+?)\.(?:\s|$)/.exec(out)?.[1] ?? url;
      return out;
    },
    bounds: () => (url ? SCREEN : null),
    capture: async (_area, max, crop) => {
      const shot = invoke<JpegShot>("headless_browser_shot", { chat, tab, max, crop: crop ? [crop.x, crop.y, crop.width, crop.height] : null });
      // It may have moved by itself since the last command.
      const now = await invoke<{ url?: string } | null>("preview_agent_status", { tab }).catch(() => null);
      if (now?.url) url = now.url;
      return shot;
    },
    onScreen: () => true,
  };
}

const slots: Record<string, string> = {};
const closers = new Map<string, () => void>();

/** The browser of a session, there from the first time its agent wants it. */
function browserOf(chat: string, folder: () => string | null): void {
  if (previewSlotOf(chat)) return;
  const slot = `headless:${chat}`;
  const undo: (() => void)[] = [];
  let count = 0;
  const openTab = () => {
    const tab = `${slot}:${++count}`;
    undo.push(registerPreviewTab(slot, tab, headlessTab(chat, tab, folder)));
    setPreviewFront(slot, tab, true);
    return tab;
  };
  undo.push(
    registerPreviewBrowser(slot, {
      workspace: folder,
      isAgentTab: () => true,
      openAgentTab: openTab,
      claimTab: () => {},
      focusTab: (tab) => setPreviewFront(slot, tab, true),
    }),
  );
  openTab();
  slots[chat] = slot;
  setPreviewSlots({ ...slots });
  closers.set(chat, () => undo.forEach((f) => f()));
}

/** Gives each session's agent a browser when it asks for one. `folderOf`: where a session works. */
export function offerBrowsers(folderOf: (session: string) => string | null): void {
  window.addEventListener(OPEN_PREVIEW_EVENT, (e) => {
    const { chat } = (e as CustomEvent<{ chat?: string }>).detail;
    if (chat) browserOf(chat, () => folderOf(chat));
  });
}

/** The session is over here: its browser goes, with what it kept. */
export function closeBrowser(session: string): void {
  const close = closers.get(session);
  if (!close) return;
  close();
  closers.delete(session);
  delete slots[session];
  setPreviewSlots({ ...slots });
  void invoke("headless_browser_close", { chat: session }).catch(() => undefined);
}
