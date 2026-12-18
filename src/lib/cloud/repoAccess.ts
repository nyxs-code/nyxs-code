import { useEffect, useState } from "react";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

const http = tauriFetch as unknown as typeof fetch;

export const isGithub = (url: string) => /^https:\/\/github\.com\//i.test(url);

const known = new Map<string, Promise<boolean | null>>();

/** Whether anybody can read the repository, asked as a clone without an account would. Null when
 *  its server doesn't say: without an answer nothing is said to the user either. */
export function repoIsPublic(url: string): Promise<boolean | null> {
  let asked = known.get(url);
  if (!asked) {
    const at = `${url.replace(/\/+$/, "").replace(/\.git$/, "")}.git/info/refs?service=git-upload-pack`;
    asked = http(at, { method: "GET", credentials: "omit" }).then(
      (r) => {
        void r.body?.cancel().catch(() => undefined);
        return r.ok ? true : [401, 403, 404].includes(r.status) ? false : null;
      },
      () => null,
    );
    known.set(url, asked);
    void asked.then((is) => is === null && known.delete(url));
  }
  return asked;
}

/** The same, for a notice; nothing is asked without a `url`. */
export function useRepoIsPublic(url: string | null): boolean | null {
  const [read, setRead] = useState<{ url: string; is: boolean | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    let alive = true;
    void repoIsPublic(url).then((is) => alive && setRead({ url, is }));
    return () => void (alive = false);
  }, [url]);
  return read && read.url === url ? read.is : null;
}
