import { useEffect, useRef, type ReactNode } from "react";
import { Dialog, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SettingsSearch } from "./SettingsSearch";
import { revealSettingRow } from "./revealSettingRow";
import type { SettingsSearchSource } from "./settingsSearchIndex";

/** A group of the Settings menu: split from the one above by an inset line, with an optional
 *  heading (Nyxs Video's are titled; Nyxs' own aren't). */
export interface SettingsNavGroup<S extends string> {
  heading?: string;
  items: { id: S; label: string; icon: ReactNode; badge?: string }[];
}

/**
 * The Settings dialog of Nyxs and of Nyxs Video: the title, the search box over the menu, the
 * menu in groups, and the page. Each app gives its pages, its menu and what its search looks
 * through.
 */
export function SettingsShell<S extends string>({
  title,
  groups,
  active,
  onSelect,
  onClose,
  search,
  searchIcon,
  children,
}: {
  title: string;
  groups: SettingsNavGroup<S>[];
  active: S;
  onSelect: (id: S) => void;
  onClose: () => void;
  /** Nyxs' own pages when left out. */
  search?: SettingsSearchSource<S>;
  searchIcon?: (section: S) => ReactNode;
  children: ReactNode;
}) {
  // A row picked in the search box: its page opens, then the row scrolls into view and lights up.
  const contentRef = useRef<HTMLDivElement>(null);
  const stopReveal = useRef<(() => void) | null>(null);
  useEffect(() => () => stopReveal.current?.(), []);
  const openResult = (section: S, row?: string, near?: string) => {
    stopReveal.current?.();
    stopReveal.current = null;
    if (section !== active) {
      onSelect(section);
      contentRef.current?.scrollTo?.({ top: 0 });
    }
    if (row) stopReveal.current = revealSettingRow(() => contentRef.current, row, near);
  };

  return (
    // A dialog over the app (the title bar stays free so the window can still be
    // moved; over an open website it waits for the page, or on Windows cuts a hole in it).
    // Its size: 1024 px wide, which keeps a page's rows at a readable length; on a smaller window it
    // fills what there is (the backdrop keeps a margin around it).
    <Dialog open onClose={onClose} className="max-w-[1024px] h-[min(900px,100%)] overflow-hidden">
      <DialogHeader className="h-11 pl-4 pr-4 pt-0 pb-0 border-b border-bg-300">
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>

      {/* Menus opened from here keep the dialog's own color over a theme's glass (index.css). */}
      <div data-settings-pane className="flex flex-1 min-h-0">
        <nav className="w-[215px] shrink-0 flex flex-col border-r border-text-100/[0.07]">
          <SettingsSearch onPick={openResult} source={search} icon={searchIcon} />
          <div className="flex-1 overflow-y-auto custom-scrollbar px-4 pt-2 pb-4">
            {groups.map((g, gi) => (
              <div key={gi}>
                {gi > 0 && <div className="mx-3 my-3 border-t border-text-100/[0.1]" />}
                {g.heading && <div className="px-2 pt-0.5 pb-1.5 text-[12px] leading-4 font-medium text-text-400">{g.heading}</div>}
                <ul className="flex flex-col gap-px">
                  {g.items.map((it) => (
                    <li key={it.id}>
                      <button
                        onClick={() => onSelect(it.id)}
                        aria-current={active === it.id ? "page" : undefined}
                        className={`w-full flex min-h-[31px] items-center gap-2 rounded-[8px] py-1 pl-2 pr-1.5 text-left text-[14px] leading-5 font-[450] text-text-100 transition-colors ${active === it.id ? "bg-text-100/10" : "hover:bg-text-100/[0.05]"}`}
                      >
                        {it.icon}
                        <span className="min-w-0 flex-1 break-words">{it.label}</span>
                        {it.badge && <span className="rounded-[6px] px-1.5 py-0.5 text-[11px] bg-text-100/[0.07] text-text-400">{it.badge}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </nav>

        {/* Every page fills the same width with the same margins, so none leaves an empty strip. */}
        <div ref={contentRef} className="flex-1 min-w-0 overflow-y-auto custom-scrollbar pl-4 pr-[30px] pt-4 pb-6">{children}</div>
      </div>
    </Dialog>
  );
}
