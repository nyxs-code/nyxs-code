/** The sidebar's width range, in px. The update card's audit draws it at both ends. */
export const SIDEBAR_MIN = 224;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 288;

export const clampSidebarWidth = (w: number): number => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w)));
