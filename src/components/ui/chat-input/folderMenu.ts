export const MENU_ROW = "w-full flex items-center gap-2 px-2 py-0.5 rounded-[5px] text-left transition-colors hover:bg-bg-200 dark:hover:bg-[#30302E]";
export const MENU_LINE = "my-1 h-px bg-bg-300 dark:bg-[#30302E]";
export const MENU_TITLE = "px-2 pt-0.5 pb-1 text-[12px] text-text-400";

/** With up to this many recent folders all of them show. */
const SHOW_ALL = 4;
/** With more, these many, and the rest behind "Show more". */
const SHOW_FIRST = 3;

/** The recent folders to show before "Show more": the first ones, the open folder always among them. */
export function foldersAtFirst(folders: string[], open: string | null): string[] {
    if (folders.length <= SHOW_ALL) return folders;
    const first = folders.slice(0, SHOW_FIRST);
    return !open || first.includes(open) || !folders.includes(open) ? first : [...first.slice(0, -1), open];
}
