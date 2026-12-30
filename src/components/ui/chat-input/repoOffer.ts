import { useEffect, useState } from "react";
import { repoName } from "@/lib/cloud/cloudTexts";
import { repoKey } from "@/lib/cloud/repoKey";
import { originUrls } from "@/lib/gitRemotes";
import { isRemotePath } from "@/lib/remote";
import { workspaceName } from "@/lib/workspace";

// The repositories the menus of a session in the cloud offer (RepoMenu.tsx).

/** An address with a host and an owner: what the cloud can clone. */
const isHosted = (url: string) => /^[\w-]+(?:\.[\w-]+)+\/.+\/./.test(repoKey(url));
/** `app`, of `acme/app`. */
export const shortName = (url: string) => repoName(url).split("/").at(-1) || url;
export const sameRepo = (a: string, b: string) => repoKey(a) === repoKey(b);

/** A repository on offer, with this PC's folder of it when there is one. */
export interface OfferedRepo {
    url: string;
    folder?: string;
}
export const offeredName = (r: OfferedRepo) => (r.folder ? workspaceName(r.folder) : shortName(r.url));

/** The repositories of the user's folders, the one used last first; null until they're read. */
export function useProjectRepos(folders: string[], open: boolean): (OfferedRepo & { folder: string })[] | null {
    const [repos, setRepos] = useState<(OfferedRepo & { folder: string })[] | null>(null);
    const key = folders.filter((f) => !isRemotePath(f)).join("\n");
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
export function typedRepo(query: string): string | null {
    const url = query.trim();
    return /^(https?:\/\/|ssh:\/\/|git@)\S+$/i.test(url) && isHosted(url) ? url : null;
}

/** What a menu of repositories is looking at. */
export interface RepoSearch {
    query: string;
    /** `query` as it is compared. */
    q: string;
    /** Every repository of the user, instead of the first rows. */
    all: boolean;
    matches: (...texts: string[]) => boolean;
}
