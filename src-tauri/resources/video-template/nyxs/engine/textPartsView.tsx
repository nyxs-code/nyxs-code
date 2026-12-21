import React, { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import type { TextAnimation, TextClip } from "./schema";
import { seedOf } from "./motionLook";
import { cutText, finestUnit, goesByParts, partProgress, partStyle, prepareText, readsRightToLeft, type PartStyle, type PreparedText, type TextPiece } from "./textParts";
import { gradientFill } from "./textLook";

const WORD = "data-nyxs-word";
const LETTER = "data-nyxs-letter";

/** The text cut into its words and letters. It never draws again while it plays. */
const Pieces = React.memo<{ pieces: TextPiece[]; whole: boolean }>(({ pieces, whole }) => (
  <>
    {pieces.map((p, i) =>
      p.gap ? (
        <React.Fragment key={i}>{p.text}</React.Fragment>
      ) : (
        <span key={i} {...{ [WORD]: "" }} style={{ display: "inline-block", whiteSpace: whole ? "inherit" : "pre" }}>
          {p.letters.length
            ? p.letters.map((l, k) => (
                <span key={k} {...{ [LETTER]: "" }} style={{ display: "inline-block", whiteSpace: "pre" }}>
                  {l}
                </span>
              ))
            : p.text}
        </span>
      ),
    )}
  </>
));

/** What moves together: its elements (the words of a line are several) and its place in the line. */
interface Part {
  els: HTMLElement[];
  seat: number;
  /** How far on its way it was last drawn: the ones that wait or have arrived aren't written again. */
  drawn?: number;
  /** Where each element turns and grows from, when it isn't its own middle. */
  origins?: string[];
}

/** One side: its parts and how they move. */
interface SideRun {
  parts: Part[];
  prepared: PreparedText;
}

const wordsIn = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>(`[${WORD}]`));
/** The letters of each word, or the word itself when it goes whole. */
const lettersIn = (words: HTMLElement[]) => words.flatMap((w) => (w.firstElementChild ? (Array.from(w.children) as HTMLElement[]) : [w]));

/** The elements by the line they were laid in. Their places come from the layout, which `transform` never moves. */
function byLine(els: HTMLElement[]): HTMLElement[][] {
  const lines: HTMLElement[][] = [];
  let top = Number.NaN;
  for (const el of els) {
    const at = el.offsetTop + el.offsetHeight / 2;
    // Letters of one line may differ by a pixel; two lines are always further apart.
    if (!lines.length || Math.abs(at - top) > el.offsetHeight / 2) {
      lines.push([]);
      top = at;
    }
    lines[lines.length - 1].push(el);
  }
  return lines;
}

function buildSide(root: HTMLElement, a: TextAnimation, leaving: boolean, seed: number): SideRun {
  const words = wordsIn(root);
  const els = a.unit === "letter" ? lettersIn(words) : words;
  let parts: Part[];
  if (a.unit === "line") {
    parts = byLine(els).map((line) => {
      // All its words turn and grow around the middle of the line.
      const last = line[line.length - 1];
      const first = line[0];
      const left = Math.min(first.offsetLeft, last.offsetLeft);
      const right = Math.max(first.offsetLeft + first.offsetWidth, last.offsetLeft + last.offsetWidth);
      return { els: line, seat: 0, origins: line.map((el) => `${(left + right) / 2 - el.offsetLeft}px 50%`) };
    });
  } else {
    parts = els.map((el) => ({ els: [el], seat: 0 }));
    if (a.from?.spacing) {
      let i = 0;
      for (const line of byLine(els)) line.forEach((_, k) => (parts[i++].seat = (k - (line.length - 1) / 2) * (readsRightToLeft(line[0].textContent ?? "") ? -1 : 1)));
    }
  }
  return { parts, prepared: prepareText(a, parts.length, leaving, seed) };
}

/** What each part is written with: used again for all of them, at every frame. */
const CSS: PartStyle = { transform: "", opacity: "", filter: "" };

function put(part: Part, css: PartStyle | null) {
  for (let i = 0; i < part.els.length; i++) {
    const style = part.els[i].style;
    style.transform = css ? css.transform : "";
    style.opacity = css ? css.opacity : "";
    style.filter = css ? css.filter : "";
    if (part.origins) style.transformOrigin = css ? part.origins[i] : "";
  }
}

/** The gradient goes on across the parts: on their parent it wouldn't paint the ones that move. */
function paintAcross(root: HTMLElement, gradient: string | undefined) {
  const css = gradientFill(gradient ?? "none");
  for (const el of lettersIn(wordsIn(root))) {
    if (!gradient) {
      for (const k of Object.keys(css)) (el.style as unknown as Record<string, string>)[k] = "";
      continue;
    }
    Object.assign(el.style, css, {
      backgroundSize: `${root.offsetWidth}px ${root.offsetHeight}px`,
      backgroundPosition: `${-el.offsetLeft}px ${-el.offsetTop}px`,
      backgroundRepeat: "no-repeat",
    });
  }
}

/**
 * A text whose animation goes by parts. React draws it once; each frame writes only on the parts that move, in
 * the same commit, so a render sees each frame whole.
 */
export const TextPartsView: React.FC<{ clip: TextClip; frame: number }> = ({ clip, frame }) => {
  const root = useRef<HTMLSpanElement>(null);
  const enter = goesByParts(clip.animation?.in) ? clip.animation?.in : undefined;
  const leave = goesByParts(clip.animation?.out) ? clip.animation?.out : undefined;
  const unit = finestUnit(enter?.unit, leave?.unit);
  const pieces = useMemo(() => cutText(clip.text, unit), [clip.text, unit]);
  const runs = useRef<{ in?: SideRun; out?: SideRun; moved: SideRun | null } | null>(null);
  const [fonts, fontsChanged] = useReducer((n: number) => n + 1, 0);

  // Its own font may come after it was laid out in another one: the lines are others then.
  useEffect(() => {
    document.fonts?.addEventListener("loadingdone", fontsChanged);
    return () => document.fonts?.removeEventListener("loadingdone", fontsChanged);
  }, []);

  // Before the frame's effect, which reads it: cut again, or laid out in another way.
  useLayoutEffect(() => {
    runs.current = null;
  }, [pieces, clip.style, clip.animation, fonts]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    if (!runs.current) {
      // Nothing moved while it's measured: what moves would be where the others count their places from.
      for (const part of Array.from(el.querySelectorAll<HTMLElement>(`[${WORD}], [${LETTER}]`))) {
        part.style.transform = part.style.opacity = part.style.filter = part.style.transformOrigin = "";
      }
      const seed = seedOf(clip.id);
      runs.current = { in: enter && buildSide(el, enter, false, seed), out: leave && buildSide(el, leave, true, seed), moved: null };
      paintAcross(el, clip.style.gradient);
    }
    const r = runs.current;
    const outAt = r.out ? frame - (clip.durationInFrames - r.out.prepared.frames) : -1;
    const side = r.out && outAt > 0 ? r.out : r.in && frame < r.in.prepared.frames ? r.in : null;
    if (r.moved && r.moved !== side) {
      for (const part of r.moved.parts) {
        put(part, null);
        part.drawn = undefined;
      }
      r.moved = null;
    }
    if (!side) return;
    const at = side === r.out ? outAt : frame;
    for (let i = 0; i < side.parts.length; i++) {
      const part = side.parts[i];
      const u = partProgress(side.prepared, i, at);
      if (u !== part.drawn) put(part, partStyle(side.prepared, u, part.seat, CSS));
      part.drawn = u;
    }
    r.moved = side;
  }, [frame, clip, enter, leave, fonts]);

  return (
    <span ref={root} dir={readsRightToLeft(clip.text) ? "rtl" : undefined} style={{ position: "relative", display: "inline-block" }}>
      <Pieces pieces={pieces} whole={unit === undefined} />
    </span>
  );
};
