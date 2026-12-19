import { runGit } from "@/lib/gitErrors";
import { invoke } from "@/lib/ipc";

/** The address of each folder's `origin`, in their order; null for a folder without one. Read from
 *  the repositories' own files in one call: asking git is a process per folder. `known` says whether
 *  an address names a repository the caller recognises; one it doesn't may be a shorthand of the
 *  user's git configuration (`insteadOf`), which only git can read. */
export async function originUrls(folders: string[], known: (url: string) => boolean): Promise<(string | null)[]> {
  if (!folders.length) return [];
  const read = await invoke<(string | null)[] | null>("git_remote_urls", { folders, remote: "origin" }).catch(() => null);
  return Promise.all(
    folders.map(async (folder, i) => {
      const url = read?.[i];
      if (url && known(url)) return url;
      const r = await runGit(folder, ["remote", "get-url", "origin"], 5_000).catch(() => null);
      return (r?.code === 0 && r.stdout.trim()) || null;
    }),
  );
}
