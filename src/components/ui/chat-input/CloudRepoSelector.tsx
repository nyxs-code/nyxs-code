import React, { useEffect, useRef, useState } from "react";
import { Book, Check, ChevronLeft, ChevronRight, Folder, Loader2, Lock, Search, SquarePen } from "lucide-react";
import { BranchMenuRow } from "@/components/branch/BranchMenuRow";
import { useBranchPicker } from "@/components/branch/useBranchPicker";
import { GithubMark } from "@/components/customize/logos";
import { useGithubConnect } from "@/components/projects/useGithubConnect";
import { useGithubRepos } from "@/components/projects/useGithubRepos";
import { setCloudChosen, setCloudRepo, useCloudRepo } from "@/lib/cloud/cloudPlace";
import { repoName } from "@/lib/cloud/cloudTexts";
import { repoKey } from "@/lib/cloud/repoKey";
import { useGithubStatus } from "@/lib/githubAuth";
import { originUrls } from "@/lib/gitRemotes";
import { useTranslations } from "@/lib/i18n";
import { isCloudPath, isRemotePath } from "@/lib/remote";
import { chosenFolder } from "@/lib/scratch";
import { workspaceName } from "@/lib/workspace";

/** An address with a host and an owner: what the cloud can clone. */
const isHosted = (url: string) => /^[\w-]+(?:\.[\w-]+)+\/.+\/./.test(repoKey(url));
const shortName = (url: string) => repoName(url).split("/").at(-1) || url;

interface ProjectRepo {
    folder: string;
    url: string;
}

/** The repositories of the user's folders, the one used last first; null until they're read. */
function useProjectRepos(folders: string[], open: boolean): ProjectRepo[] | null {
    const [repos, setRepos] = useState<ProjectRepo[] | null>(null);
    const key = folders.join("\n");
    useEffect(() => {
        if (!open) return;
        let alive = true;
        const list = key ? key.split("\n") : [];
        void originUrls(list, isHosted).then((urls) => {
            if (!alive) return;
            const seen = new Set<string>();
            setRepos(
                urls.flatMap((url, i) => {
                    if (!url || !isHosted(url) || seen.has(repoKey(url))) return [];
                    seen.add(repoKey(url));
                    return [{ folder: list[i], url }];
                }),
            );
        });
        return () => void (alive = false);
    }, [key, open]);
    return repos;
}

/** What the user typed, when it's the address of a repository. */
function typedRepo(query: string): string | null {
    const url = query.trim();
    return /^(https?:\/\/|ssh:\/\/|git@)\S+$/i.test(url) && isHosted(url) ? url : null;
}

const ROW = "w-full flex items-center gap-2 px-2 py-0.5 rounded-[5px] text-left transition-colors hover:bg-bg-200 dark:hover:bg-[#30302E]";
const LINE = "my-1 h-px bg-bg-300 dark:bg-[#30302E]";
const TITLE = "px-2 pt-0.5 pb-1 text-[12px] text-text-400";

/** One of the things a session can start from. */
function Choice({ icon: Icon, name, about, chosen, onPick }: { icon: typeof Book; name: string; about?: string; chosen: boolean; onPick: () => void }) {
    return (
        <button type="button" role="menuitemradio" aria-checked={chosen} onClick={onPick} className={ROW}>
            <Icon className={`w-3.5 h-3.5 shrink-0 ${chosen ? "text-accent" : "text-text-400"}`} />
            <span className={`truncate text-[13px] leading-5 text-text-100 ${about ? "shrink-0 max-w-[150px]" : "min-w-0"}`}>{name}</span>
            {about && <span className="min-w-0 truncate text-[11.5px] text-text-400">{about}</span>}
            {chosen && <Check className="w-4 h-4 ml-auto shrink-0 text-accent" />}
        </button>
    );
}

/** What a session in the cloud starts from: nothing, or a repository. This PC's folders aren't
 *  there: one only stands for its repository, and brings along what isn't pushed if asked. */
export const CloudRepoSelector: React.FC<{
    workspace?: string | null;
    recentWorkspaces: string[];
    /** Null: no folder. */
    onSelect?: (path: string | null) => void;
    /** Opens the picker of the cloud computer's folders. */
    onPickFolder: () => void;
}> = ({ workspace, recentWorkspaces, onSelect, onPickFolder }) => {
    const { cloudSessions: t, chatInput: tc, github: tg } = useTranslations();
    const [open, setOpen] = useState(false);
    /** Every repository of the user, instead of the first rows. */
    const [all, setAll] = useState(false);
    const [query, setQuery] = useState("");
    const ref = useRef<HTMLDivElement>(null);
    const folder = chosenFolder(workspace);
    const repo = useCloudRepo();
    const url = folder ? null : repo;
    const github = useGithubStatus();
    const { waiting, error: connectError, connect } = useGithubConnect();
    const folders = [...new Set([...(folder ? [folder] : []), ...recentWorkspaces])];
    const projects = useProjectRepos(folders.filter((f) => !isRemotePath(f)), open);
    const q = query.trim().toLowerCase();
    const found = useGithubRepos(query, open && github.state === "connected" && (all || !!q));
    const branch = useBranchPicker(isCloudPath(folder) ? null : folder, ref);

    useEffect(() => {
        const handle = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("mousedown", handle);
        return () => document.removeEventListener("mousedown", handle);
    }, []);

    const toggle = () => {
        setAll(false);
        setQuery("");
        setOpen((o) => !o);
    };
    const pick = (next: { folder?: string; url?: string }) => {
        setOpen(false);
        // Out of a folder of the cloud's computer, which is the cloud whatever was chosen.
        setCloudChosen(true);
        setCloudRepo(next.url ?? null);
        onSelect?.(next.folder ?? null);
    };
    const pickUrl = (address: string) => {
        const here = projects?.find((p) => repoKey(p.url) === repoKey(address));
        pick(here ? { folder: here.folder } : { url: address });
    };

    const matches = (...texts: string[]) => !q || texts.some((s) => s.toLowerCase().includes(q));
    const shownProjects = all ? [] : (projects ?? []).filter((p) => matches(workspaceName(p.folder), repoName(p.url)));
    const shownFolders = all ? [] : folders.filter((f) => isCloudPath(f) && matches(workspaceName(f)));
    const showsChosen = !all && !!url && matches(repoName(url));
    const listed = new Set(shownProjects.map((p) => repoKey(p.url)));
    const repos = all || q ? found.repos.filter((r) => !listed.has(repoKey(r.url))) : [];
    const typed = typedRepo(query);
    const scratch = !all && matches(tc.startFromScratch);
    const rows = scratch || showsChosen || !!typed || shownProjects.length + shownFolders.length + repos.length > 0;
    const error = found.error || connectError;
    const Icon = isCloudPath(folder) ? Folder : folder || url ? Book : SquarePen;

    return (
        <div className="relative" ref={ref}>
            <button
                type="button"
                onClick={toggle}
                aria-haspopup="menu"
                aria-expanded={open}
                className={`inline-flex items-center gap-1.5 max-w-[220px] h-6 px-1.5 rounded-[5px] text-[12px] transition-colors ${open ? "bg-bg-200 text-text-100" : "text-text-300 hover:text-text-100 hover:bg-bg-200"}`}
            >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span data-fold="folder" className="truncate">{folder ? workspaceName(folder) : url ? shortName(url) : tc.startFromScratch}</span>
            </button>
            {open && (
                <div data-mod-menu data-composer-menu role="menu" className="absolute bottom-full left-0 mb-2 w-72 bg-bg-100 border border-bg-300 rounded-[5px] shadow-2xl z-50 p-1">
                    <div className="flex items-center gap-2 px-2 pt-0.5 pb-1 mb-1 border-b border-bg-300 dark:border-[#30302E]">
                        <Search className="w-3.5 h-3.5 shrink-0 text-text-400" />
                        <input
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
                                if (typed) pickUrl(typed);
                                else if (shownProjects[0]) pick({ folder: shownProjects[0].folder });
                                else if (repos[0]) pickUrl(repos[0].url);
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
                        {scratch && <Choice icon={SquarePen} name={tc.startFromScratch} chosen={!folder && !url} onPick={() => pick({})} />}
                        {showsChosen && <Choice icon={Book} name={shortName(url)} about={repoName(url)} chosen onPick={() => setOpen(false)} />}
                        {typed && <Choice icon={Book} name={t.useRepo.replace("{repo}", repoName(typed))} chosen={false} onPick={() => pickUrl(typed)} />}
                        {shownProjects.length > 0 && (
                            <>
                                {!q && <div className={LINE} />}
                                <div className={TITLE}>{t.yourProjects}</div>
                                {shownProjects.map((p) => (
                                    <Choice key={p.folder} icon={Book} name={workspaceName(p.folder)} about={repoName(p.url)} chosen={p.folder === folder} onPick={() => pick({ folder: p.folder })} />
                                ))}
                            </>
                        )}
                        {shownFolders.length > 0 && (
                            <>
                                {!q && <div className={LINE} />}
                                <div className={TITLE}>{t.cloudFolders}</div>
                                {shownFolders.map((f) => (
                                    <Choice key={f} icon={Folder} name={workspaceName(f)} chosen={f === folder} onPick={() => pick({ folder: f })} />
                                ))}
                            </>
                        )}
                        {repos.length > 0 && !all && <div className={TITLE}>{t.allRepos}</div>}
                        {repos.map((r) => (
                            <button key={r.fullName} type="button" role="menuitem" onClick={() => pickUrl(r.url)} className={ROW}>
                                <GithubMark className="w-3.5 h-3.5 shrink-0 text-text-400" />
                                <span className="min-w-0 flex-1 truncate text-[13px] leading-5 text-text-100">{r.fullName}</span>
                                {r.private && <Lock aria-label={tg.private} className="w-3 h-3 shrink-0 text-text-400" />}
                            </button>
                        ))}
                        {found.loading && (
                            <p className="flex items-center gap-2 px-2 py-0.5 text-[12px] leading-5 text-text-400">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                {tg.loading}
                            </p>
                        )}
                        {all && found.partial && !q && <p className="px-2 py-1 text-[12px] text-text-400">{tg.reposPartial}</p>}
                        {!rows && !found.loading && !error && <p className="px-2 py-0.5 text-[12px] leading-5 text-text-400">{tg.noRepos}</p>}
                        {error && <p role="alert" className="px-2 py-0.5 text-[12px] text-danger">{error}</p>}
                    </div>
                    {!all && !q && (
                        <>
                            <div className={LINE} />
                            {github.state === "disconnected" ? (
                                <button type="button" role="menuitem" onClick={() => void connect()} className={ROW}>
                                    <GithubMark className="w-3.5 h-3.5 shrink-0 text-text-400" />
                                    <span className="flex-1 text-[13px] leading-5 text-text-100">{waiting ? tg.waiting : tg.connect}</span>
                                    {waiting && <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-text-400" />}
                                </button>
                            ) : (
                                <button type="button" role="menuitem" onClick={() => setAll(true)} className={ROW}>
                                    <GithubMark className="w-3.5 h-3.5 shrink-0 text-text-400" />
                                    <span className="flex-1 text-[13px] leading-5 text-text-100">{t.allRepos}</span>
                                    <ChevronRight className="w-3.5 h-3.5 shrink-0 text-text-400" />
                                </button>
                            )}
                            <button type="button" role="menuitem" onClick={() => { setOpen(false); onPickFolder(); }} className={ROW}>
                                <Folder className="w-3.5 h-3.5 shrink-0 text-text-400" />
                                <span className="text-[13px] leading-5 text-text-100">{t.openCloudFolder}</span>
                            </button>
                            {branch.data && folder && (
                                <>
                                    <div className={LINE} />
                                    <BranchMenuRow picker={branch} folder={workspaceName(folder)} onPicked={() => setOpen(false)} />
                                </>
                            )}
                        </>
                    )}
                </div>
            )}
            {branch.overlays}
        </div>
    );
};
