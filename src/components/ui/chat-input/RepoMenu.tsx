import React, { useEffect, useRef, useState } from "react";
import { Book, Check, ChevronLeft, ChevronRight, Loader2, Lock, Plus, Search, X } from "lucide-react";
import { GithubMark } from "@/components/customize/logos";
import { useGithubRepos } from "@/components/projects/useGithubRepos";
import { repoName } from "@/lib/cloud/cloudTexts";
import { repoKey } from "@/lib/cloud/repoKey";
import { useGithubStatus } from "@/lib/githubAuth";
import { useTranslations } from "@/lib/i18n";
import { MENU_LINE as LINE, MENU_ROW as ROW, MENU_TITLE as TITLE } from "./folderMenu";
import { GithubConnectRow } from "./GithubConnectRow";
import { typedRepo, type OfferedRepo, type RepoSearch } from "./repoOffer";

// The menus that offer the user's repositories: for a session in the cloud that is about to start
// (CloudRepoSelector) and for one under way (SessionRepos).

export interface RowAction {
    kind: "add" | "remove";
    label: string;
    run: () => void;
}

/** One of the things a session can work with. `action`: its button, under the pointer. */
export function Choice({ icon: Icon, name, about, chosen = false, several = false, note, isPrivate, action, onPick }: {
    icon: React.ComponentType<{ className?: string }>;
    name: string;
    about?: string;
    chosen?: boolean;
    /** It is there besides another one. */
    several?: boolean;
    note?: string;
    isPrivate?: string;
    action?: RowAction;
    onPick?: () => void;
}) {
    const Mark = action?.kind === "remove" ? X : Plus;
    return (
        <div className={`group ${ROW} ${action ? "!pr-0.5" : ""}`}>
            <button type="button" role={several ? "menuitemcheckbox" : "menuitemradio"} aria-checked={chosen} onClick={onPick} className="flex flex-1 min-w-0 items-center gap-2 text-left">
                <Icon className={`w-3.5 h-3.5 shrink-0 ${chosen ? "text-accent" : "text-text-400"}`} />
                <span className={`truncate text-[13px] leading-5 text-text-100 ${about ? "shrink-0 max-w-[150px]" : "min-w-0"}`}>{name}</span>
                {about && <span className="min-w-0 truncate text-[11.5px] text-text-400">{about}</span>}
                {isPrivate && <Lock aria-label={isPrivate} className="w-3 h-3 ml-auto shrink-0 text-text-400" />}
                {note && <span className="ml-auto shrink-0 text-[11.5px] text-text-400">{note}</span>}
                {chosen && <Check className={`w-4 h-4 shrink-0 text-accent ${note ? "" : "ml-auto"}`} />}
            </button>
            {action && (
                <button
                    type="button"
                    onClick={action.run}
                    aria-label={action.label}
                    className="shrink-0 p-0.5 rounded-[4px] text-text-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-text-100 hover:bg-bg-300 transition-all"
                >
                    <Mark className="w-3.5 h-3.5" />
                </button>
            )}
        </div>
    );
}

/**
 * The menu itself: the search, the rows of whoever opens it (`children`), the user's repositories in
 * GitHub, and its foot. `listed`: the ones that have a row already.
 */
export function RepoMenu({ listed, rowOf, onEnter, onClose, children, foot, error }: {
    listed: (search: RepoSearch) => string[];
    /** A repository that is only in GitHub, or that the user typed the address of. */
    rowOf: (repo: OfferedRepo, shown: { name: string; icon: React.ComponentType<{ className?: string }>; isPrivate?: string }) => React.ReactNode;
    onEnter: (search: RepoSearch, first: string | null) => void;
    onClose: () => void;
    children: (search: RepoSearch) => React.ReactNode;
    foot?: React.ReactNode;
    error?: string | null;
}) {
    const { cloudSessions: t, github: tg } = useTranslations();
    const [all, setAll] = useState(false);
    const [query, setQuery] = useState("");
    const github = useGithubStatus();
    // Wherever the focus is: a row's button leaves with it when it's pressed. Before anybody else, or
    // the chat would take it for stopping the reply.
    const close = useRef(onClose);
    useEffect(() => {
        close.current = onClose;
    });
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            close.current();
        };
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    }, []);
    const q = query.trim().toLowerCase();
    const found = useGithubRepos(query, github.state === "connected" && (all || !!q));
    const search: RepoSearch = { query, q, all, matches: (...texts) => !q || texts.some((s) => s.toLowerCase().includes(q)) };
    const rows = new Set(listed(search).map(repoKey));
    const typed = typedRepo(query);
    const repos = all || q ? found.repos.filter((r) => !rows.has(repoKey(r.url))) : [];
    const own = children(search);
    const wrong = error ?? found.error;
    const some = rows.size > 0 || !!typed || repos.length > 0 || (!all && !q);
    return (
        <div data-mod-menu data-composer-menu role="menu" className="absolute bottom-full left-0 mb-2 w-72 bg-bg-100 border border-bg-300 rounded-[5px] shadow-2xl z-50 p-1">
            <div className="flex items-center gap-2 px-2 pt-0.5 pb-1 mb-1 border-b border-bg-300 dark:border-[#30302E]">
                <Search className="w-3.5 h-3.5 shrink-0 text-text-400" />
                <input
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key !== "Enter" || !q) return;
                        e.preventDefault();
                        onEnter(search, typed ?? repos[0]?.url ?? null);
                    }}
                    placeholder={tg.searchRepos}
                    aria-label={tg.searchRepos}
                    spellCheck={false}
                    className="min-w-0 flex-1 bg-transparent text-[13px] leading-5 text-text-100 placeholder:text-text-500 outline-none"
                />
            </div>
            <div className="max-h-[320px] overflow-y-auto custom-scrollbar">
                {all && (
                    <button type="button" role="menuitem" onClick={() => setAll(false)} className={ROW}>
                        <ChevronLeft className="w-3.5 h-3.5 shrink-0 text-text-400" />
                        <span className="text-[13px] leading-5 text-text-300">{t.allRepos}</span>
                    </button>
                )}
                {typed && rowOf({ url: typed }, { name: t.useRepo.replace("{repo}", repoName(typed)), icon: Book })}
                {own}
                {repos.length > 0 && !all && <div className={TITLE}>{t.allRepos}</div>}
                {repos.map((r) => (
                    <React.Fragment key={r.fullName}>{rowOf({ url: r.url }, { name: r.fullName, icon: GithubMark, ...(r.private ? { isPrivate: tg.private } : {}) })}</React.Fragment>
                ))}
                {found.loading && (
                    <p className="flex items-center gap-2 px-2 py-0.5 text-[12px] leading-5 text-text-400">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        {tg.loading}
                    </p>
                )}
                {all && found.partial && !q && <p className="px-2 py-1 text-[12px] text-text-400">{tg.reposPartial}</p>}
                {!some && !found.loading && !wrong && <p className="px-2 py-0.5 text-[12px] leading-5 text-text-400">{tg.noRepos}</p>}
                {wrong && <p role="alert" className="px-2 py-0.5 text-[12px] text-danger">{wrong}</p>}
            </div>
            {!all && !q && (
                <>
                    <div className={LINE} />
                    {github.state === "disconnected" ? (
                        <GithubConnectRow iconClass="w-3.5 h-3.5" />
                    ) : (
                        <button type="button" role="menuitem" onClick={() => setAll(true)} className={ROW}>
                            <GithubMark className="w-3.5 h-3.5 shrink-0 text-text-400" />
                            <span className="flex-1 text-[13px] leading-5 text-text-100">{t.allRepos}</span>
                            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-text-400" />
                        </button>
                    )}
                    {foot}
                </>
            )}
        </div>
    );
}
