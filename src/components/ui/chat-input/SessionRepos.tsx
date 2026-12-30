import React, { useEffect, useRef, useState } from "react";
import { Book, Folder, Loader2, Plus } from "lucide-react";
import { cloudSessions } from "@/lib/cloud/cloudAccount";
import { CloudError } from "@/lib/cloud/cloudApi";
import { useOpenCloudSession } from "@/lib/cloud/cloudPane";
import { MAX_REPOS } from "@/lib/cloud/cloudPlace";
import { refusalText, repoName } from "@/lib/cloud/cloudTexts";
import { repoKey } from "@/lib/cloud/repoKey";
import { useTranslations } from "@/lib/i18n";
import { workspaceName } from "@/lib/workspace";
import { AddedChip } from "./AddedChip";
import { MENU_LINE as LINE, MENU_TITLE as TITLE } from "./folderMenu";
import { Choice, RepoMenu } from "./RepoMenu";
import { offeredName, sameRepo, shortName, useProjectRepos, type OfferedRepo, type RepoSearch } from "./repoOffer";

/** The repositories of a session in the cloud that has started, and the menu that adds another. They
 *  can't be taken away: they may have work of the agent's. */
export const SessionRepos: React.FC<{ id: string; recentWorkspaces: string[] }> = ({ id, recentWorkspaces }) => {
    const { cloudSessions: t } = useTranslations();
    const [open, setOpen] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** Asked for, and the server hasn't answered. */
    const [adding, setAdding] = useState<string[]>([]);
    const ref = useRef<HTMLDivElement>(null);
    const session = useOpenCloudSession(id);
    const projects = useProjectRepos(recentWorkspaces, open);

    useEffect(() => {
        const handle = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("mousedown", handle);
        return () => document.removeEventListener("mousedown", handle);
    }, []);

    const row = session?.row;
    if (!row) return null;
    const { view, working } = session;
    const others = row.repos ?? [];
    const mine = [...(row.repo ? [row.repo] : []), ...others];
    const here = new Set((view.repos ?? []).map((r) => repoKey(r.url)));
    const cloning = working && view.detail === "cloning";
    const add = ({ url }: OfferedRepo) => {
        setError(null);
        setAdding((was) => [...was, url]);
        void cloudSessions()
            .addRepo(id, { url })
            .catch((e: unknown) => setError(refusalText(e instanceof CloudError ? (e.code ?? String(e.status)) : String(e), t, e instanceof CloudError ? e.limit : undefined)))
            .finally(() => setAdding((was) => was.filter((u) => u !== url)));
    };
    const has = (url: string) => mine.some((r) => sameRepo(r.url, url));
    const rowOf = (r: OfferedRepo, shown?: { name: string; icon: React.ComponentType<{ className?: string }>; isPrivate?: string }) => {
        const waits = adding.some((u) => sameRepo(u, r.url));
        const can = !has(r.url) && !waits && mine.length < MAX_REPOS;
        return (
            <Choice
                key={r.url}
                icon={waits ? Spinner : (shown?.icon ?? Book)}
                name={shown?.name ?? offeredName(r)}
                about={shown ? undefined : repoName(r.url)}
                isPrivate={shown?.isPrivate}
                chosen={has(r.url)}
                several
                action={can ? { kind: "add", label: t.addNamed.replace("{name}", offeredName(r)), run: () => add(r) } : undefined}
                onPick={() => {
                    if (can) add(r);
                }}
            />
        );
    };
    const mineIn = ({ all, matches }: RepoSearch) => (all ? [] : mine.filter((r) => matches(repoName(r.url))));
    const projectsIn = ({ all, matches }: RepoSearch) => (all ? [] : (projects ?? []).filter((p) => !has(p.url) && matches(workspaceName(p.folder), repoName(p.url))));
    const Icon = row.repo ? Book : row.folder ? Folder : Plus;

    return (
        <>
            <div className="relative" ref={ref}>
                <button
                    type="button"
                    // One the server hasn't got yet has nothing to add to.
                    disabled={!row.rev}
                    onClick={() => { setError(null); setOpen((o) => !o); }}
                    aria-haspopup="menu"
                    aria-expanded={open}
                    className={`inline-flex items-center gap-1.5 max-w-[220px] h-6 px-1.5 rounded-[5px] text-[12px] transition-colors ${open ? "bg-bg-200 text-text-100" : "text-text-300 enabled:hover:text-text-100 enabled:hover:bg-bg-200"}`}
                >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span data-fold="folder" className="truncate">{row.repo ? shortName(row.repo.url) : row.folder ? workspaceName(row.folder) : t.addRepository}</span>
                </button>
                {open && (
                    <RepoMenu
                        listed={(s) => [...mineIn(s), ...projectsIn(s)].map((r) => r.url)}
                        rowOf={rowOf}
                        error={error}
                        onClose={() => setOpen(false)}
                        onEnter={(s, first) => {
                            const project = projectsIn(s)[0];
                            const next = first && (sameRepo(first, s.query) || !project) ? { url: first } : project;
                            if (next && !has(next.url) && mine.length < MAX_REPOS) add(next);
                        }}
                    >
                        {(s) => {
                            const own = mineIn(s);
                            const offered = projectsIn(s);
                            return (
                                <>
                                    {own.length > 0 && (
                                        <>
                                            <div className={TITLE}>{t.inThisSession}</div>
                                            {own.map((r) => (
                                                <Choice key={r.url} icon={Book} name={shortName(r.url)} about={repoName(r.url)} chosen several note={r === row.repo ? t.mainRepo : undefined} />
                                            ))}
                                        </>
                                    )}
                                    {offered.length > 0 && (
                                        <>
                                            {own.length > 0 && <div className={LINE} />}
                                            <div className={TITLE}>{t.addFromProjects}</div>
                                            {offered.map((p) => rowOf(p))}
                                        </>
                                    )}
                                </>
                            );
                        }}
                    </RepoMenu>
                )}
            </div>
            {others.map((r) => {
                const waits = cloning && !here.has(repoKey(r.url));
                return <AddedChip key={r.url} icon={waits ? Loader2 : Book} iconClass={waits ? "animate-spin" : ""} name={shortName(r.url)} />;
            })}
        </>
    );
};

const Spinner = ({ className = "" }: { className?: string }) => <Loader2 className={`${className} animate-spin`} />;
