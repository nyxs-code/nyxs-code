/** A folder's path as one text, whichever way it is written: either slash, one at the end or not, and
 *  any capitals on Windows (as `normalized_project_key` in Rust). */
export function folderKey(path: string): string {
  const p = path.trim().replace(/^\\\\\?\\/, "");
  if (/^[a-z]:/i.test(p) || p.includes("\\")) return p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return p.replace(/\/+$/, "") || p;
}

export const sameFolder = (a: string, b: string): boolean => a === b || folderKey(a) === folderKey(b);
