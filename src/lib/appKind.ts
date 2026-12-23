/** Which of the two apps this page belongs to. They share this code and the installer, and nothing
 *  while they run: each has its own process, account, settings, sessions and agent. */
export type AppKind = "code" | "video";

/** Read from the page's address rather than set at start: modules that read it while they load
 *  get the right answer whatever order they load in. */
const kind: AppKind = typeof location !== "undefined" && /\/video\.html$/.test(location.pathname) ? "video" : "code";

export const appKind = (): AppKind => kind;

export const isVideoApp = (): boolean => kind === "video";
