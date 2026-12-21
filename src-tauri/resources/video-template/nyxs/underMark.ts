// What is under something the user drew over the video: where each clip really is on screen, animations and
// transitions included, and where a scene, which is as big as the frame, has nothing painted. The app does
// the rest (src/lib/video/marksUnder.ts); only this page knows how big a text came out.

export type Pt = { x: number; y: number };
export type ScreenBox = { left: number; top: number; width: number; height: number };

/** A clip's box in the composition's pixels: its top-left, top-right and bottom-left corners. */
export type ClipQuad = {
  id: string;
  quad: [Pt, Pt, Pt];
  /** The box's own size, before it is scaled or turned. */
  width: number;
  height: number;
  /** For a scene, which of the points asked about have nothing of it. */
  empty?: number[];
};

const MEDIA_TAGS = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME"]);

export function paintsSomething(el: Element): boolean {
  if (MEDIA_TAGS.has(el.tagName) || el instanceof SVGElement) return true;
  const style = getComputedStyle(el);
  if (style.visibility === "hidden" || Number(style.opacity) === 0) return false;
  if (style.backgroundImage !== "none") return true;
  if (!/rgba\(.*,\s*0\)$|transparent/.test(style.backgroundColor)) return true;
  if (parseFloat(style.borderTopWidth) > 0 || parseFloat(style.borderLeftWidth) > 0) return true;
  return Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "");
}

/** Marks a corner of a box without taking any room in it. */
function probe(left: string, top: string): HTMLElement {
  const el = document.createElement("i");
  el.style.cssText = `position:absolute;left:${left};top:${top};width:0;height:0;margin:0;padding:0;border:0;pointer-events:none`;
  return el;
}

/**
 * The clips `ids` that are drawn now, and which of `points` (composition pixels) a scene leaves empty. `attr` is
 * the attribute their boxes carry their id in. The
 * corners are read from three empty elements put in each box and taken out before anything is painted: the
 * browser answers with every transform over them applied, whoever put it there.
 */
export function lookUnder(attr: string, ids: ReadonlySet<string>, scenes: ReadonlySet<string>, points: readonly Pt[], root: ScreenBox, composition: { width: number }): ClipQuad[] {
  const k = root.width / composition.width;
  if (!(k > 0)) return [];
  const boxes = new Map<string, HTMLElement>();
  for (const el of document.querySelectorAll<HTMLElement>(`[${attr}]`)) {
    const id = el.getAttribute(attr) as string;
    // The people of a clip drawn again over a text carry its id too: the first is the clip itself.
    if (ids.has(id) && !boxes.has(id)) boxes.set(id, el);
  }
  const probes = [...boxes].map(([id, el]) => {
    const at = [probe("0", "0"), probe("100%", "0"), probe("0", "100%")];
    el.append(...at);
    return { id, el, at };
  });
  const place = (el: HTMLElement): Pt => {
    const r = el.getBoundingClientRect();
    return { x: (r.left - root.left) / k, y: (r.top - root.top) / k };
  };
  const out: ClipQuad[] = [];
  try {
    for (const { id, el, at } of probes) out.push({ id, quad: [place(at[0]), place(at[1]), place(at[2])], width: el.offsetWidth, height: el.offsetHeight });
  } finally {
    for (const { at } of probes) for (const el of at) el.remove();
  }
  const seen = out.filter((c) => scenes.has(c.id));
  if (seen.length) {
    const painted = new Map(seen.map((c) => [c.id, new Set<number>()]));
    const outside = new Set<number>();
    points.forEach((p, i) => {
      const under = document.elementsFromPoint(root.left + p.x * k, root.top + p.y * k);
      // Scrolled away in a zoomed player: nobody can say.
      if (!under.length) outside.add(i);
      for (const el of under) {
        const id = el.closest(`[${attr}]`)?.getAttribute(attr);
        const has = id ? painted.get(id) : undefined;
        if (has && !has.has(i) && paintsSomething(el)) has.add(i);
      }
    });
    for (const c of seen) c.empty = points.flatMap((_, i) => (outside.has(i) || painted.get(c.id)?.has(i) ? [] : [i]));
  }
  return out;
}
