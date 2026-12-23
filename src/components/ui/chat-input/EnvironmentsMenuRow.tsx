import { useState } from "react";
import { Settings2 } from "lucide-react";
import { ClaudeIcon } from "@/components/ui/ClaudeIcon";
import type { SavedEnvironment } from "@/lib/environments";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { workspaceName } from "@/lib/workspace";
import { MENU_LINE, MENU_ROW } from "./folderMenu";

/** The folder menu's "Environments" row and its submenu: the saved ones, with their shortcuts, and a
 *  new one. */
export function EnvironmentsMenuRow({ environments, current, onPick, onEdit }: {
    environments: SavedEnvironment[];
    current: SavedEnvironment | null;
    onPick: (env: SavedEnvironment) => void;
    /** Null: a new one. */
    onEdit: (env: SavedEnvironment | null) => void;
}) {
    const t = useTranslations().environments;
    const [open, setOpen] = useState(false);
    return (
        <div className="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
            <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen(true)}
                onKeyDown={(e) => {
                    if (e.key !== "ArrowRight") return;
                    e.preventDefault();
                    setOpen(true);
                }}
                className={cn(MENU_ROW, open && "bg-bg-200 dark:bg-[#30302E]")}
            >
                <ClaudeIcon name="Box" className={`w-4 h-4 shrink-0 ${current ? "text-accent" : "text-text-400"}`} />
                <span className="shrink-0 text-[13px] leading-5 text-text-100">{t.title}</span>
                <span className="min-w-0 flex-1 truncate text-right text-[12px] text-text-400">{current?.name}</span>
                <ClaudeIcon name="CaretRight" className="w-3.5 h-3.5 shrink-0 text-text-400" />
            </button>
            {/* `pl-1` instead of a margin, so the pointer crossing to the submenu never leaves the row. */}
            {open && (
                <div className="absolute bottom-0 left-full z-50 pl-1">
                    <div
                        data-mod-menu
                        data-composer-menu
                        role="menu"
                        aria-label={t.title}
                        onKeyDown={(e) => {
                            if (e.key !== "Escape" && e.key !== "ArrowLeft") return;
                            e.preventDefault();
                            e.stopPropagation();
                            setOpen(false);
                        }}
                        className="w-72 rounded-[5px] border border-bg-300 bg-bg-100 p-1 shadow-2xl"
                    >
                        {environments.length > 0 && (
                            <>
                                <div className="max-h-64 overflow-y-auto">
                                    {environments.map((env, i) => (
                                        <div key={env.id} className="group flex w-full items-center gap-1 rounded-[5px] pr-0.5 transition-colors hover:bg-bg-200 dark:hover:bg-[#30302E]">
                                            <button type="button" role="menuitemradio" aria-checked={current?.id === env.id} onClick={() => onPick(env)} className="flex min-w-0 flex-1 items-center gap-2 py-0.5 pl-2 text-left">
                                                <ClaudeIcon name="Box" className={`w-4 h-4 shrink-0 ${current?.id === env.id ? "text-accent" : "text-text-400"}`} />
                                                <span className="min-w-0 truncate text-[13px] leading-5 text-text-100">{env.name}</span>
                                                <span className="min-w-0 truncate text-[11.5px] text-text-400">{workspaceName(env.folder)}</span>
                                            </button>
                                            {i < 9 && <span className="shrink-0 text-[11px] tabular-nums text-text-500">Ctrl+Alt+{i + 1}</span>}
                                            <button
                                                type="button"
                                                onClick={() => onEdit(env)}
                                                aria-label={t.editTitle}
                                                className="shrink-0 rounded-[4px] p-0.5 text-text-400 opacity-0 transition-all hover:bg-bg-300 hover:text-text-100 focus-visible:opacity-100 group-hover:opacity-100"
                                            >
                                                <Settings2 className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                                <div className={MENU_LINE} />
                            </>
                        )}
                        <button type="button" role="menuitem" onClick={() => onEdit(null)} className={MENU_ROW}>
                            <ClaudeIcon name="Add" className="w-4 h-4 shrink-0 text-text-400" />
                            <span className="flex-1 whitespace-nowrap text-[13px] leading-5 text-text-100">{t.newEnvironment}</span>
                            <span className="text-[11px] tabular-nums text-text-500">Ctrl+Alt+0</span>
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
