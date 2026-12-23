import React, { useState, useRef, useEffect } from "react";
import { ClaudeIcon } from "@/components/ui/ClaudeIcon";
import { useGithubStatus } from "@/lib/githubAuth";
import { sameFolder } from "@/lib/sameFolder";
import { chosenFolder } from "@/lib/scratch";
import { workspaceName } from "@/lib/workspace";
import { useTranslations } from "@/lib/i18n";
import { applyEnvironment, savedEnvironments, setPendingEnvironment, usePendingEnvironment, useSavedEnvironments, type SavedEnvironment } from "@/lib/environments";
import { EnvironmentDialog } from "./EnvironmentDialog";
import { EnvironmentsMenuRow } from "./EnvironmentsMenuRow";
import { GithubConnectRow } from "./GithubConnectRow";
import { foldersAtFirst, MENU_LINE, MENU_ROW, MENU_TITLE } from "./folderMenu";
import { BranchMenuRow } from "@/components/branch/BranchMenuRow";
import { useBranchPicker } from "@/components/branch/useBranchPicker";

/** Asks GitHub who is signed in, so only while the menu is open. */
function GithubWhenMissing() {
    return useGithubStatus().state === "disconnected" && <GithubConnectRow iconClass="w-4 h-4" />;
}

export const WorkspaceSelector: React.FC<{
    workspace?: string | null;
    recentWorkspaces: string[];
    /** Null: without a folder. */
    onSelect?: (path: string | null) => void;
    onClose?: (path: string) => void;
    onPick?: () => void;
    /** A session can start without a folder: not on another machine. */
    scratch?: boolean;
}> = ({ workspace: openFolder, recentWorkspaces, onSelect, onClose, onPick, scratch = true }) => {
    const workspace = chosenFolder(openFolder);
    const t = useTranslations().chatInput;
    const te = useTranslations().environments;
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    /** Every recent folder, instead of the first ones. */
    const [all, setAll] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const environments = useSavedEnvironments();
    const pendingId = usePendingEnvironment();
    // The environment picked for the next session, while its folder is still the open one.
    const current = environments.find((e) => e.id === pendingId && e.folder === workspace) ?? null;
    const [editing, setEditing] = useState<{ env: SavedEnvironment | null } | null>(null);
    // The folder's branch lives in this menu.
    const branch = useBranchPicker(current ? null : workspace, ref);

    useEffect(() => {
        const handle = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("mousedown", handle);
        return () => document.removeEventListener("mousedown", handle);
    }, []);

    // On the new-session screen, Ctrl+Alt+1–9 picks an environment,
    // Ctrl+Alt+0 opens New environment. This selector only shows there.
    const pickRef = useRef<(env: SavedEnvironment) => void>(() => {});
    useEffect(() => { pickRef.current = (env) => applyEnvironment(env, (p) => onSelect?.(p)); });
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || !e.altKey || e.shiftKey) return;
            const digit = /^Digit([0-9])$/.exec(e.code)?.[1];
            if (digit === undefined) return;
            // AltGr arrives as Ctrl+Alt on Windows and types @ # | with these keys: that's text,
            // never the shortcut. Cmd+Option on macOS types nothing.
            if (!e.metaKey && (e.getModifierState?.("AltGraph") || (e.key.length === 1 && e.key !== digit))) return;
            if (digit === "0") {
                e.preventDefault();
                setEditing({ env: null });
                return;
            }
            const env = savedEnvironments()[Number(digit) - 1];
            if (!env) return;
            e.preventDefault();
            pickRef.current(env);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    const items = workspace && !recentWorkspaces.some((p) => sameFolder(p, workspace)) ? [workspace, ...recentWorkspaces] : recentWorkspaces;
    const isOpen = (path: string) => !!workspace && sameFolder(path, workspace);
    const q = query.trim().toLowerCase();
    const matches = (...texts: string[]) => texts.some((s) => s.toLowerCase().includes(q));
    const folders = q ? items.filter((p) => matches(workspaceName(p), p)) : all ? items : foldersAtFirst(items, items.find(isOpen) ?? null);
    const foundEnvironments = q ? environments.filter((e) => matches(e.name, workspaceName(e.folder))) : [];
    const hidden = q ? 0 : items.length - folders.length;

    const toggle = () => {
        setQuery("");
        setAll(false);
        setOpen((o) => !o);
    };
    // What was pressed goes away with the press: the focus goes back to the search, so the keys (Escape)
    // still reach the menu.
    const backToSearch = () => searchRef.current?.focus();
    const pickFolder = (path: string | null) => {
        setPendingEnvironment(null);
        onSelect?.(path);
        setOpen(false);
    };
    const pickEnvironment = (env: SavedEnvironment) => {
        applyEnvironment(env, (p) => onSelect?.(p));
        setOpen(false);
    };
    const edit = (env: SavedEnvironment | null) => {
        setEditing({ env });
        setOpen(false);
    };
    const check = <ClaudeIcon name="Check" className="w-4 h-4 text-accent shrink-0" />;
    return (
        <div className="relative" ref={ref}>
            <button
                onClick={() => (!scratch && items.length === 0 && environments.length === 0 ? onPick?.() : toggle())}
                aria-haspopup="menu"
                aria-expanded={open}
                className={`inline-flex items-center gap-1.5 max-w-[220px] h-6 px-1.5 rounded-[5px] text-[12px] transition-colors ${open ? "bg-bg-200 text-text-100" : "text-text-300 hover:text-text-100 hover:bg-bg-200"}`}
                type="button"
            >
                <ClaudeIcon name={current ? "Box" : workspace || !scratch ? "Folder" : "Create"} className={`w-3.5 h-3.5 shrink-0 ${current ? "text-accent" : ""}`} />
                <span data-fold="folder" className="truncate">{current ? current.name : workspace ? workspaceName(workspace) : scratch ? t.startFromScratch : t.chooseFolder}</span>
                <ClaudeIcon name="CaretDown" className="w-3 h-3 shrink-0" />
            </button>
            {open && (
                <div data-mod-menu data-composer-menu role="menu" className="absolute bottom-full left-0 mb-2 w-72 bg-bg-100 border border-bg-300 rounded-[5px] shadow-2xl z-50 p-1">
                    <input
                        ref={searchRef}
                        autoFocus
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                setOpen(false);
                            }
                            if (e.key !== "Enter" || !q) return;
                            e.preventDefault();
                            if (folders[0]) pickFolder(folders[0]);
                            else if (foundEnvironments[0]) pickEnvironment(foundEnvironments[0]);
                        }}
                        placeholder={t.searchFolders}
                        aria-label={t.searchFolders}
                        spellCheck={false}
                        className="mb-1 w-full rounded-[5px] border border-bg-300 bg-bg-0 px-2 py-1 text-[13px] text-text-100 outline-none placeholder:text-text-500 focus:border-text-500"
                    />
                    {folders.length > 0 && (
                        <>
                            <div className={MENU_TITLE}>{t.recentWorkspaces}</div>
                            <div className="max-h-60 overflow-y-auto">
                                {folders.map((path) => {
                                    const active = isOpen(path);
                                    return (
                                        <div key={path} className="group w-full flex items-center gap-1 pr-2 rounded-[5px] transition-colors hover:bg-bg-200 dark:hover:bg-[#30302E]">
                                            <button type="button" role="menuitemradio" aria-checked={active && !current} onClick={() => pickFolder(path)} className="flex-1 min-w-0 flex items-center gap-2 pl-2 py-0.5 text-left">
                                                <ClaudeIcon name="Folder" className={`w-4 h-4 shrink-0 ${active && !current ? "text-accent" : "text-text-400"}`} />
                                                <span className="text-[13px] leading-5 text-text-100 truncate">{workspaceName(path)}</span>
                                            </button>
                                            {active ? !current && check : (
                                                <button
                                                    type="button"
                                                    onClick={() => { onClose?.(path); backToSearch(); }}
                                                    aria-label={t.removeRecent.replace("{name}", workspaceName(path))}
                                                    className="-mr-1.5 shrink-0 p-0.5 rounded-[4px] text-text-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-text-100 hover:bg-bg-300 transition-all"
                                                >
                                                    <ClaudeIcon name="X" className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                            {hidden > 0 && (
                                <button type="button" role="menuitem" onClick={() => { setAll(true); backToSearch(); }} className={MENU_ROW}>
                                    <ClaudeIcon name="CaretDown" className="w-4 h-4 shrink-0 text-text-400" />
                                    <span className="text-[13px] leading-5 text-text-300">{t.showMoreFolders.replace("{n}", String(hidden))}</span>
                                </button>
                            )}
                        </>
                    )}
                    {foundEnvironments.length > 0 && (
                        <>
                            <div className={MENU_TITLE}>{te.title}</div>
                            {foundEnvironments.map((env) => (
                                <button key={env.id} type="button" role="menuitemradio" aria-checked={current?.id === env.id} onClick={() => pickEnvironment(env)} className={MENU_ROW}>
                                    <ClaudeIcon name="Box" className={`w-4 h-4 shrink-0 ${current?.id === env.id ? "text-accent" : "text-text-400"}`} />
                                    <span className="min-w-0 truncate text-[13px] leading-5 text-text-100">{env.name}</span>
                                    <span className="min-w-0 truncate text-[11.5px] text-text-400">{workspaceName(env.folder)}</span>
                                </button>
                            ))}
                        </>
                    )}
                    {q ? folders.length + foundEnvironments.length === 0 && <p className="px-2 py-0.5 text-[12px] leading-5 text-text-400">{t.noFolderMatches}</p> : (
                        <>
                            {folders.length > 0 && <div className={MENU_LINE} />}
                            {scratch && (
                                <>
                                    <button type="button" role="menuitemradio" aria-checked={!workspace} onClick={() => pickFolder(null)} className={MENU_ROW}>
                                        <ClaudeIcon name="Create" className={`w-4 h-4 shrink-0 ${workspace ? "text-text-400" : "text-accent"}`} />
                                        <span className="flex-1 text-[13px] leading-5 text-text-100">{t.startFromScratch}</span>
                                        {!workspace && check}
                                    </button>
                                    <div className={MENU_LINE} />
                                </>
                            )}
                            <GithubWhenMissing />
                            <EnvironmentsMenuRow environments={environments} current={current} onPick={pickEnvironment} onEdit={edit} />
                            <button type="button" role="menuitem" onClick={() => { setPendingEnvironment(null); onPick?.(); setOpen(false); }} className={MENU_ROW}>
                                <ClaudeIcon name="FolderOpen" className="w-4 h-4 shrink-0 text-text-400" />
                                <span className="text-[13px] leading-5 text-text-100">{t.openAFolder}</span>
                            </button>
                            {branch.data && workspace && (
                                <>
                                    <div className={MENU_LINE} />
                                    <BranchMenuRow picker={branch} folder={workspaceName(workspace)} onPicked={() => setOpen(false)} />
                                </>
                            )}
                        </>
                    )}
                </div>
            )}
            {branch.overlays}
            {editing && (
                <EnvironmentDialog
                    env={editing.env}
                    defaultFolder={workspace ?? null}
                    onClose={() => setEditing(null)}
                    onSaved={(env) => { if (!editing.env) applyEnvironment(env, (p) => onSelect?.(p)); }}
                />
            )}
        </div>
    );
};
