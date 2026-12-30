import React, { useEffect, useRef, useState } from "react";
import { Book, Folder, SquarePen } from "lucide-react";
import { BranchMenuRow } from "@/components/branch/BranchMenuRow";
import { useBranchPicker } from "@/components/branch/useBranchPicker";
import { MAX_REPOS, setAddedRepos, setCloudChosen, setCloudRepo, useCloudRepo, type PlaceRepo } from "@/lib/cloud/cloudPlace";
import { repoName } from "@/lib/cloud/cloudTexts";
import { useTranslations } from "@/lib/i18n";
import { isCloudPath } from "@/lib/remote";
import { chosenFolder } from "@/lib/scratch";
import { workspaceName } from "@/lib/workspace";
import { AddedChip } from "./AddedChip";
import { MENU_LINE as LINE, MENU_ROW as ROW, MENU_TITLE as TITLE } from "./folderMenu";
import { Choice, RepoMenu, type RowAction } from "./RepoMenu";
import { offeredName, sameRepo, shortName, useProjectRepos, type OfferedRepo, type RepoSearch } from "./repoOffer";

const NO_MORE: PlaceRepo[] = [];

/** What a session in the cloud starts from: nothing, or a repository, and the others it works with.
 *  This PC's folders aren't there: one only stands for its repository, and brings along what isn't
 *  pushed if asked. */
export const CloudRepoSelector: React.FC<{
    workspace?: string | null;
    recentWorkspaces: string[];
    /** The repository of `workspace`, once it's known. */
    mainUrl?: string;
    /** The ones added to it. */
    more?: PlaceRepo[];
    /** Null: no folder. */
    onSelect?: (path: string | null) => void;
    /** Opens the picker of the cloud computer's folders. */
    onPickFolder: () => void;
}> = ({ workspace, recentWorkspaces, mainUrl, more = NO_MORE, onSelect, onPickFolder }) => {
    const { cloudSessions: t, chatInput: tc } = useTranslations();
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const folder = chosenFolder(workspace);
    const repo = useCloudRepo();
    const url = folder ? null : repo;
    const folders = [...new Set([...(folder ? [folder] : []), ...recentWorkspaces])];
    const projects = useProjectRepos(folders, open);
    const branch = useBranchPicker(isCloudPath(folder) ? null : folder, ref);

    useEffect(() => {
        const handle = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("mousedown", handle);
        return () => document.removeEventListener("mousedown", handle);
    }, []);

    const added = more.map(({ url: at, folder: here }): OfferedRepo => ({ url: at, ...(here ? { folder: here } : {}) }));
    /** The one the session starts from, when it is a repository. */
    const mainAt = url ?? mainUrl ?? projects?.find((p) => p.folder === folder)?.url;
    const main: OfferedRepo | null = mainAt && !isCloudPath(folder) ? { url: mainAt, ...(folder ? { folder } : {}) } : null;
    const hasPlace = !!folder || !!url;

    const start = (next: { folder?: string; url?: string }, others: OfferedRepo[]) => {
        setOpen(false);
        // Out of a folder of the cloud's computer, which is the cloud whatever was chosen.
        setCloudChosen(true);
        setAddedRepos(others);
        setCloudRepo(next.url ?? null);
        onSelect?.(next.folder ?? null);
    };
    /** This PC's folder of it goes before its address. */
    const known = (r: OfferedRepo): OfferedRepo => (r.folder ? r : (projects?.find((p) => sameRepo(p.url, r.url)) ?? r));
    const pickRepo = (picked: OfferedRepo) => {
        const next = known(picked);
        // One that was added changes places with the main one.
        const swaps = added.some((r) => sameRepo(r.url, next.url));
        const others = added.map((r) => (sameRepo(r.url, next.url) ? main : r)).filter((r): r is OfferedRepo => !!r);
        start(next.folder ? { folder: next.folder } : { url: next.url }, swaps ? others : added);
    };
    const remove = (r: OfferedRepo) => setAddedRepos(added.filter((a) => !sameRepo(a.url, r.url)));
    const actionOf = (r: OfferedRepo): RowAction | undefined => {
        if (added.some((a) => sameRepo(a.url, r.url))) return { kind: "remove", label: tc.removeFolder.replace("{name}", offeredName(r)), run: () => remove(r) };
        const isMain = !!main && sameRepo(main.url, r.url);
        if (!hasPlace || isMain || added.length + 1 >= MAX_REPOS) return undefined;
        return { kind: "add", label: t.addNamed.replace("{name}", offeredName(r)), run: () => setAddedRepos([...added, known(r)]) };
    };
    const rowOf = (r: OfferedRepo, shown?: { name: string; icon: React.ComponentType<{ className?: string }>; isPrivate?: string }) => {
        const isMain = r.folder ? r.folder === folder : !!url && sameRepo(url, r.url);
        const isAdded = added.some((a) => sameRepo(a.url, r.url));
        return (
            <Choice
                key={r.folder ?? r.url}
                icon={shown?.icon ?? Book}
                name={shown?.name ?? offeredName(r)}
                about={shown ? undefined : repoName(r.url)}
                isPrivate={shown?.isPrivate}
                chosen={isMain || isAdded}
                several={isAdded}
                note={isMain && added.length ? t.mainRepo : undefined}
                action={actionOf(r)}
                onPick={() => (isMain ? setOpen(false) : pickRepo(r))}
            />
        );
    };

    const projectsIn = ({ all, matches }: RepoSearch) => (all ? [] : (projects ?? []).filter((p) => matches(workspaceName(p.folder), repoName(p.url))));
    /** Chosen, and with no folder in this PC: they have no other row. */
    const chosenIn = ({ all, matches }: RepoSearch) =>
        all ? [] : [...(url ? [{ url }] : []), ...added].filter((r) => matches(repoName(r.url)) && !(projects ?? []).some((p) => sameRepo(p.url, r.url)));
    const Icon = isCloudPath(folder) ? Folder : folder || url ? Book : SquarePen;

    return (
        <>
            <div className="relative" ref={ref}>
                <button
                    type="button"
                    onClick={() => setOpen((o) => !o)}
                    aria-haspopup="menu"
                    aria-expanded={open}
                    className={`inline-flex items-center gap-1.5 max-w-[220px] h-6 px-1.5 rounded-[5px] text-[12px] transition-colors ${open ? "bg-bg-200 text-text-100" : "text-text-300 hover:text-text-100 hover:bg-bg-200"}`}
                >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span data-fold="folder" className="truncate">{folder ? workspaceName(folder) : url ? shortName(url) : tc.startFromScratch}</span>
                </button>
                {open && (
                    <RepoMenu
                        listed={(s) => [...chosenIn(s), ...projectsIn(s)].map((r) => r.url)}
                        rowOf={rowOf}
                        onClose={() => setOpen(false)}
                        onEnter={(s, first) => {
                            const project = projectsIn(s)[0];
                            if (first && (sameRepo(first, s.query) || !project)) pickRepo({ url: first });
                            else if (project) pickRepo(project);
                        }}
                        foot={
                            <>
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
                        }
                    >
                        {(s) => {
                            const chosen = chosenIn(s);
                            const own = projectsIn(s);
                            const cloudFolders = s.all ? [] : folders.filter((f) => isCloudPath(f) && s.matches(workspaceName(f)));
                            return (
                                <>
                                    {!s.all && s.matches(tc.startFromScratch) && <Choice icon={SquarePen} name={tc.startFromScratch} chosen={!hasPlace} onPick={() => start({}, [])} />}
                                    {chosen.map((r) => rowOf(r))}
                                    {own.length > 0 && (
                                        <>
                                            {!s.q && <div className={LINE} />}
                                            <div className={TITLE}>{t.yourProjects}</div>
                                            {own.map((p) => rowOf(p))}
                                        </>
                                    )}
                                    {cloudFolders.length > 0 && (
                                        <>
                                            {!s.q && <div className={LINE} />}
                                            <div className={TITLE}>{t.cloudFolders}</div>
                                            {cloudFolders.map((f) => (
                                                <Choice key={f} icon={Folder} name={workspaceName(f)} chosen={f === folder} onPick={() => start({ folder: f }, added)} />
                                            ))}
                                        </>
                                    )}
                                </>
                            );
                        }}
                    </RepoMenu>
                )}
                {branch.overlays}
            </div>
            {added.map((r) => (
                <AddedChip key={r.url} icon={Book} name={offeredName(r)} removeLabel={tc.removeFolder.replace("{name}", offeredName(r))} onRemove={() => remove(r)} />
            ))}
        </>
    );
};
