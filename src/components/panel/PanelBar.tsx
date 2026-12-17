import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import type { ViewId } from "@/components/ViewsPanel";
import { useTranslations } from "@/lib/i18n";
import { useCloseOnBlur } from "@/lib/useCloseOnBlur";
import { cn } from "@/lib/utils";
import { AddGlyph, CloseGlyph, CollapseGlyph, ExpandGlyph, MinimizeGlyph } from "./icons";
import { PANEL_BUTTON } from "./panelSlot";
import { useTabDrag } from "./useTabDrag";
import { ViewMenuItems } from "./ViewList";

/** A tab as the bar draws it: a view, a page of the browser or a terminal. */
export interface BarTab {
  id: string;
  label: string;
  Icon: ComponentType<{ className?: string }>;
  /** A page's own icon, in place of the browser's. */
  image?: string;
}

const MENU_WIDTH = 240;
const MENU = "rounded-[8px] border border-bg-300 bg-bg-100 p-1 shadow-xl";

/** A page's icon, or the view's while there is none or it doesn't load. */
function TabIcon({ tab }: { tab: BarTab }) {
  const [failed, setFailed] = useState("");
  if (!tab.image || failed === tab.image) return <tab.Icon className="h-4 w-4 shrink-0" />;
  return <img src={tab.image} alt="" draggable={false} onError={() => setFailed(tab.image ?? "")} className="h-4 w-4 shrink-0 object-contain" />;
}

/** Closes a menu on a click outside it, on Escape and when the window loses the focus (a click on
 *  the browser's page goes to its native webview, not to this document). */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; });
  useCloseOnBlur(open, close);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) closeRef.current(); };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Before the app's own Escape, which stops the reply.
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return ref;
}

/** Up and down move through an open menu's items. */
function moveInMenu(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
}

interface PanelBarProps {
  tabs: BarTab[];
  activeId: string | null;
  onActivate: (id: string) => void;
  onClose: (ids: string[]) => void;
  onReorder: (ids: string[]) => void;
  started: boolean;
  /** The session has a plan: the "+" menu offers the Plan view. */
  hasPlan?: boolean;
  onOpenView: (view: ViewId) => void;
  onPrepareView?: (view: ViewId) => void;
  /** The element the view in front draws its buttons into. */
  actionsRef: (el: HTMLElement | null) => void;
  onMinimize?: () => void;
  maximized: boolean;
  onToggleMaximize: () => void;
}

/** The side panel's bar: a tab for everything open in it, "+" to open more, the buttons of the
 *  view in front, and the panel's own (minimize, expand). The title bar, right above, hides it. */
export function PanelBar({ tabs, activeId, onActivate, onClose, onReorder, started, hasPlan, onOpenView, onPrepareView, actionsRef, onMinimize, maximized, onToggleMaximize }: PanelBarProps) {
  const t = useTranslations().views;
  const listRef = useRef<HTMLDivElement>(null);
  /** The "+" menu is open, and on which side of the button it fits in the window. */
  const [adding, setAdding] = useState<"left" | "right" | null>(null);
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const addRef = useDismiss(!!adding, () => setAdding(null));
  const tabMenuRef = useDismiss(!!tabMenu, () => setTabMenu(null));

  // The tab in front is always in sight, with more tabs than fit.
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [activeId, tabs.length]);

  const ids = tabs.map((tab) => tab.id);
  const [moved, setMoved] = useState("");
  const { order, dragging, startDrag, nudge } = useTabDrag({
    listRef,
    ids,
    onReorder,
    onActivate,
    onMoved: (id, now) =>
      setMoved(
        t.movedTab
          .replace("{name}", tabs.find((tab) => tab.id === id)?.label ?? "")
          .replace("{place}", String(now.indexOf(id) + 1))
          .replace("{total}", String(now.length)),
      ),
  });

  const onTabKey = (id: string) => (e: KeyboardEvent) => {
    const at = ids.indexOf(id);
    if (e.ctrlKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      nudge(id, e.key === "ArrowRight" ? 1 : -1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const to = (at + (e.key === "ArrowRight" ? 1 : -1) + ids.length) % ids.length;
      onActivate(ids[to]);
      listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onActivate(id);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      onClose([id]);
    }
  };

  const menuAt = tabMenu ? ids.indexOf(tabMenu.id) : -1;
  const tabMenuItems = tabMenu
    ? [
        { label: t.closeTab, close: [tabMenu.id] },
        { label: t.closeOtherTabs, close: ids.filter((id) => id !== tabMenu.id) },
        { label: t.closeTabsToRight, close: ids.slice(menuAt + 1) },
        { label: t.closeAllTabs, close: ids },
      ].filter((item) => item.close.length > 0)
    : [];

  return (
    // Tabs as Edge draws them: a strip in the window frame's color, the tab in front in the view's
    // own color and joined to it (index.css's .panel-tab-on curves its bottom corners into it),
    // the others flat on the strip with a line between two of them.
    <div className="relative z-30 flex h-10 shrink-0 items-end gap-1 bg-bg-frame px-2">
      {tabs.length > 0 && (
        // Padded so the tab in front's curves aren't cut by the scroller.
        <div ref={listRef} role="tablist" aria-label={t.panelTabs} className="relative -mx-2 flex min-w-0 items-end gap-[3px] self-stretch overflow-x-auto no-scrollbar px-2">
          {order.flatMap((id) => tabs.find((tab) => tab.id === id) ?? []).map((tab, i, shown) => {
            const on = tab.id === activeId;
            const prevOn = i > 0 && shown[i - 1].id === activeId;
            return (
              <div
                key={tab.id}
                data-tab-id={tab.id}
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                onClick={() => onActivate(tab.id)}
                onPointerDown={startDrag(tab.id)}
                onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); onClose([tab.id]); } }}
                onContextMenu={(e) => { e.preventDefault(); setTabMenu({ id: tab.id, x: e.clientX, y: e.clientY }); }}
                onKeyDown={onTabKey(tab.id)}
                className={cn(
                  "group relative flex h-[34px] min-w-[4.5rem] max-w-[12.5rem] shrink cursor-default select-none items-center gap-1.5 rounded-t-[8px] pl-3 pr-1 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
                  // Under the pointer, a tab on the strip takes the shape of the one in front, fainter.
                  on ? "panel-tab-on z-[1] bg-bg-100 text-text-100" : "text-text-300 hover:bg-bg-100/60 hover:text-text-100",
                  dragging === tab.id && "z-10 shadow-md",
                )}
              >
                {/* The line between two tabs on the strip, as Edge's; none beside the one in front. */}
                {i > 0 && !on && !prevOn && (
                  <span aria-hidden className="panel-tab-sep pointer-events-none absolute -left-[2px] top-1/2 h-4 w-px -translate-y-1/2 bg-bg-300 group-hover:opacity-0" />
                )}
                <TabIcon tab={tab} />
                {/* The close button has its room after the name, in every tab. */}
                <span className="flex min-w-0 flex-1">
                  <span className="min-w-0 truncate">{tab.label}</span>
                  <span aria-hidden className="ml-auto w-[26px] shrink-0" />
                </span>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => { e.stopPropagation(); onClose([tab.id]); }}
                  aria-label={t.closeTab}
                  className="absolute right-1 flex h-[22px] w-[22px] items-center justify-center rounded-[4px] hover:bg-bg-300/70 hover:text-text-100"
                >
                  <CloseGlyph className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div ref={addRef} className="relative mb-[4px] shrink-0">
        <button
          type="button"
          onClick={(e) => {
            const left = e.currentTarget.getBoundingClientRect().left;
            setAdding(adding ? null : left + MENU_WIDTH + 8 > window.innerWidth ? "right" : "left");
          }}
          aria-label={t.newTab}
          aria-haspopup="menu"
          aria-expanded={!!adding}
          data-tooltip={adding ? undefined : t.newTab}
          className={cn(PANEL_BUTTON, adding && "bg-bg-300 text-text-100")}
        >
          <AddGlyph className="h-[18px] w-[18px]" />
        </button>
        {adding && (
          <div data-mod-menu role="menu" aria-label={t.newTab} data-webview-hole onKeyDown={moveInMenu} style={{ width: MENU_WIDTH }} className={cn("absolute top-full z-50 mt-1", adding === "left" ? "left-0" : "right-0", MENU)}>
            <ViewMenuItems started={started} hasPlan={hasPlan} onPrepare={onPrepareView} onOpen={(v) => { setAdding(null); onOpenView(v); }} />
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1" />

      <div ref={actionsRef} className="peer flex shrink-0 items-center gap-0.5 self-center empty:hidden" />
      <span className="mx-1 h-4 w-px shrink-0 self-center bg-bg-300 peer-empty:hidden" />
      {onMinimize && (
        <button type="button" onClick={onMinimize} aria-label={t.minimizePanel} data-tooltip={t.minimizePanel} className={cn(PANEL_BUTTON, "self-center")}>
          <MinimizeGlyph className="h-4 w-4" />
        </button>
      )}
      <button
        type="button"
        onClick={onToggleMaximize}
        aria-label={maximized ? t.showChat : t.diffExpandPanel}
        data-tooltip={maximized ? t.showChat : t.diffExpandPanel}
        className={cn(PANEL_BUTTON, "self-center")}
      >
        {maximized ? <CollapseGlyph className="h-4 w-4" /> : <ExpandGlyph className="h-4 w-4" />}
      </button>
      <span role="status" className="sr-only">{moved}</span>
      {tabMenu && (
        <div
          ref={tabMenuRef}
          data-mod-menu
          role="menu"
          data-webview-hole
          onKeyDown={moveInMenu}
          style={{ left: Math.min(tabMenu.x, window.innerWidth - 264), top: tabMenu.y }}
          className={cn("fixed z-[70] w-64", MENU)}
        >
          {tabMenuItems.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onClick={() => { setTabMenu(null); onClose(item.close); }}
              className="block w-full truncate rounded-[6px] px-2 py-1 text-left text-[13px] text-text-100 hover:bg-bg-200"
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
