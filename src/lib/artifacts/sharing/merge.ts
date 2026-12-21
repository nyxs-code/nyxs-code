import { diffArrays } from "diff";

// Putting a local change back on top of what someone else wrote meanwhile (a 409 from the server):
// the change is what went from `base` (the server's content this computer last had) to `mine`,
// replayed on `theirs`. Null when it can't be replayed without guessing.

/** A change of one side, on the base's lines: `[start, end)` replaced by `lines`. */
interface Edit {
  start: number;
  end: number;
  lines: string[];
}

/** Lines with their own line break, so joining them gives the text back exactly. */
const linesOf = (text: string) => text.split(/(?<=\n)/);

function editsOf(base: string[], other: string[]): Edit[] {
  const out: Edit[] = [];
  let at = 0;
  let open: Edit | null = null;
  for (const part of diffArrays(base, other)) {
    if (!part.added && !part.removed) {
      if (open) out.push(open);
      open = null;
      at += part.count ?? part.value.length;
      continue;
    }
    open ??= { start: at, end: at, lines: [] };
    if (part.removed) {
      at += part.count ?? part.value.length;
      open.end = at;
    } else open.lines.push(...part.value);
  }
  if (open) out.push(open);
  return out;
}

const sameEdit = (a: Edit, b: Edit) => a.start === b.start && a.end === b.end && a.lines.join("") === b.lines.join("");

/** Two changes that can't both be kept: they replace some of the same lines, or both add
 *  different lines at the same place, or one adds lines inside what the other replaces. */
function clash(a: Edit, b: Edit): boolean {
  if (sameEdit(a, b)) return false;
  const aPoint = a.start === a.end;
  const bPoint = b.start === b.end;
  if (aPoint && bPoint) return a.start === b.start;
  if (aPoint) return a.start > b.start && a.start < b.end;
  if (bPoint) return b.start > a.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/** A page's or artboard's HTML, merged by lines as diff3 does: what each side changed is kept, and
 *  only changes to the same lines of `base` are a clash. Changes to neighbouring lines (two people
 *  on consecutive paragraphs) both stay. */
export function reapplyText(base: string, mine: string, theirs: string): string | null {
  if (mine === base) return theirs;
  if (theirs === base) return mine;
  if (theirs === mine) return theirs;
  const b = linesOf(base);
  const mineEdits = editsOf(b, linesOf(mine));
  const theirEdits = editsOf(b, linesOf(theirs));
  for (const m of mineEdits) for (const t of theirEdits) if (clash(m, t)) return null;
  const all = [...theirEdits, ...mineEdits.filter((m) => !theirEdits.some((t) => sameEdit(m, t)))];
  // At the same place, an insertion goes before a replacement that starts there; theirs first.
  all.sort((x, y) => x.start - y.start || (x.end - x.start) - (y.end - y.start));
  const out: string[] = [];
  let at = 0;
  for (const e of all) {
    out.push(...b.slice(at, e.start), ...e.lines);
    at = Math.max(at, e.end);
  }
  out.push(...b.slice(at));
  return out.join("");
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isObj = (v: unknown): v is Record<string, Json> => !!v && typeof v === "object" && !Array.isArray(v);
const keyed = (v: unknown): v is { id: string }[] => Array.isArray(v) && v.length > 0 && v.every((x) => isObj(x) && typeof x.id === "string");

const CONFLICT = Symbol("conflict");

function merge(base: Json | undefined, mine: Json | undefined, theirs: Json | undefined): Json | undefined | typeof CONFLICT {
  if (same(mine, base)) return theirs;
  if (same(theirs, base)) return mine;
  if (same(mine, theirs)) return mine;
  if (isObj(base) && isObj(mine) && isObj(theirs)) {
    const out: Record<string, Json> = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const v = merge(base[k], mine[k], theirs[k]);
      if (v === CONFLICT) return CONFLICT;
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  // Pages, items and comments carry ids: each one merges on its own, so two people working on
  // different artboards or notes of the same page never clash.
  const b = base ?? [];
  if ((keyed(mine) || keyed(theirs)) && Array.isArray(mine) && Array.isArray(theirs) && Array.isArray(b) && [mine, theirs, b].every((l) => l.length === 0 || keyed(l))) {
    const byId = (l: Json[]) => new Map((l as { id: string }[]).map((x) => [x.id, x as unknown as Json]));
    const [mb, mm, mt] = [byId(b), byId(mine), byId(theirs)];
    const out: Json[] = [];
    // Their order wins; what only I added goes where it was among mine.
    const order = (theirs as { id: string }[]).map((x) => x.id);
    (mine as { id: string }[]).forEach((x, i) => {
      if (order.includes(x.id) || mb.has(x.id)) return;
      const prev = (mine as { id: string }[])[i - 1]?.id;
      const at = prev ? order.indexOf(prev) : -1;
      order.splice(at + 1, 0, x.id);
    });
    for (const id of order) {
      const v = merge(mb.get(id), mm.get(id), mt.get(id));
      if (v === CONFLICT) return CONFLICT;
      if (v !== undefined) out.push(v);
    }
    return out;
  }
  return CONFLICT;
}

/** A design's JSON (pages, artboards, comments): merged by key and by id. Null on a real clash
 *  (both changed the same value) or when one of the three doesn't read. */
export function reapplyJson(base: string, mine: string, theirs: string): string | null {
  let b: Json, m: Json, t: Json;
  try {
    b = base ? (JSON.parse(base) as Json) : {};
    m = JSON.parse(mine) as Json;
    t = JSON.parse(theirs) as Json;
  } catch {
    return null;
  }
  const out = merge(b, m, t);
  return out === CONFLICT || out === undefined ? null : JSON.stringify(out);
}

/** The right way to replay a part's change. Assets are pictures: they can't be merged. */
export function reapplyPart(part: string, base: string, mine: string, theirs: string): string | null {
  if (part === "design") return reapplyJson(base, mine, theirs);
  if (part.startsWith("asset:")) return mine === base ? theirs : theirs === base ? mine : null;
  return reapplyText(base, mine, theirs);
}
