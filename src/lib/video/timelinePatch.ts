/**
 * What changed between two documents, small enough to keep one per undo step. Edits replace only the
 * objects they touch, so what is the same object on both sides is the same and isn't looked into.
 * Lists whose items have an `id` (compositions, tracks, clips, assets, markers) are told item by item.
 */

/** `v`: another value. `o`: an object's keys that changed, and `d` the ones that went. `a`: a list's
 *  order, when it's another, with `i` its items that changed and `n` the new ones. */
export type Patch = { v: unknown } | { o: Record<string, Patch>; d?: string[] } | { a?: string[]; i: Record<string, Patch>; n?: Record<string, unknown> };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** The items of a list by id, or null when they can't be told apart. */
function byId(list: unknown[]): Map<string, Obj> | null {
  const out = new Map<string, Obj>();
  for (const item of list) {
    if (!isObj(item) || typeof item.id !== "string" || out.has(item.id)) return null;
    out.set(item.id, item);
  }
  return out;
}

/** The patch that turns `from` into `to`, or null when they say the same. */
export function diff(from: unknown, to: unknown): Patch | null {
  if (from === to) return null;
  if (Array.isArray(from) && Array.isArray(to)) {
    const a = byId(from);
    const b = byId(to);
    // An empty list has no ids to go by, and nothing to save either.
    if (!a || !b || a.size === 0 || b.size === 0) return sameList(from, to) ? null : { v: to };
    const i: Record<string, Patch> = {};
    const n: Record<string, unknown> = {};
    for (const [id, item] of b) {
      const was = a.get(id);
      if (!was) n[id] = item;
      else {
        const p = diff(was, item);
        if (p) i[id] = p;
      }
    }
    const before = [...a.keys()];
    const after = [...b.keys()];
    const moved = before.length !== after.length || before.some((id, at) => id !== after[at]);
    if (!moved && Object.keys(i).length === 0) return null;
    return { ...(moved ? { a: after } : {}), i, ...(Object.keys(n).length ? { n } : {}) };
  }
  if (isObj(from) && isObj(to)) {
    const o: Record<string, Patch> = {};
    const d: string[] = [];
    // A key left undefined isn't written to the file: it counts as not there.
    for (const key of Object.keys(to)) {
      if (to[key] === undefined) continue;
      const p = from[key] === undefined ? { v: to[key] } : diff(from[key], to[key]);
      if (p) o[key] = p;
    }
    for (const key of Object.keys(from)) if (from[key] !== undefined && to[key] === undefined) d.push(key);
    if (!d.length && !Object.keys(o).length) return null;
    return d.length ? { o, d } : { o };
  }
  return { v: to };
}

function sameList(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((x, i) => diff(x, b[i]) === null);
}

/** `from` with a patch made from it. What didn't change stays the same object. Throws when the patch
 *  isn't for this document. */
export function applyPatch(from: unknown, patch: Patch): unknown {
  if ("v" in patch) return patch.v;
  if ("o" in patch) {
    if (!isObj(from)) throw new Error("The step isn't for this document.");
    const out: Obj = { ...from };
    for (const key of patch.d ?? []) delete out[key];
    for (const [key, p] of Object.entries(patch.o)) out[key] = applyPatch(from[key], p);
    return out;
  }
  const was = Array.isArray(from) ? byId(from) : null;
  if (!was) throw new Error("The step isn't for this document.");
  const order = patch.a ?? [...was.keys()];
  if (Object.keys(patch.i).some((id) => !order.includes(id))) throw new Error("The step isn't for this document.");
  return order.map((id) => {
    const item = patch.n?.[id] ?? was.get(id);
    if (item === undefined) throw new Error("The step isn't for this document.");
    const p = patch.i[id];
    return p ? applyPatch(item, p) : item;
  });
}
