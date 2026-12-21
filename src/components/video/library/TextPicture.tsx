import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { boxLook, countdownText, countText, fxLayer, gradientFill, TEXT_FX, type TextFx } from "@/lib/video/textLook";
import { textTemplateClip, type TextTemplate } from "@/lib/video/textPresets";
import { cutText, goesByParts, partProgress, partStyle, prepareText } from "@/lib/video/textParts";
import { applyEasing, type TextAnimation, type TextClip } from "@/lib/video/timelineSchema";
// The two template fonts the app doesn't ship (Inter it does), local: the CSP keeps Google Fonts out.
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/playfair-display/latin-700.css";

/** The first eight cards as approved, drawn by hand on the 99-px-wide picture. */
const LOOKS: Partial<Record<TextTemplate, { box: string; text: CSSProperties }>> = {
  "big-title": { box: "left-1/2 top-1/2", text: { font: "900 16px 'Inter Variable', sans-serif", color: "#fff", letterSpacing: "-0.5px", textShadow: "0 2px 8px rgba(0,0,0,.5)" } },
  "lower-third": { box: "left-[6%] bottom-[14%]", text: { font: "600 8px 'Inter Variable', sans-serif", color: "#fff", background: "rgba(0,0,0,.6)", padding: "3px 5px", borderRadius: 3 } },
  typewriter: { box: "left-1/2 top-1/2", text: { font: "500 10px 'JetBrains Mono', monospace", color: "#fff" } },
  "word-by-word": { box: "left-1/2 top-1/2", text: { font: "800 11px 'Inter Variable', sans-serif", color: "#FFD60A", WebkitTextStroke: "0.6px #000" } },
  quote: { box: "left-1/2 top-1/2", text: { font: "700 11px 'Playfair Display', serif", color: "#fff" } },
  tag: { box: "left-[7%] top-[12%]", text: { font: "700 7.5px 'Inter Variable', sans-serif", color: "#fff", background: "#2a78d6", padding: "2px 5px", borderRadius: 3, letterSpacing: "1px" } },
  "big-number": { box: "left-1/2 top-1/2", text: { font: "900 20px 'Inter Variable', sans-serif", color: "#22c55e", letterSpacing: "-0.5px" } },
  "call-to-action": { box: "left-1/2 bottom-[14%]", text: { font: "700 10px 'Inter Variable', sans-serif", color: "#fff", background: "#ff0033", padding: "3px 8px", borderRadius: 3 } },
};

/** The newer cards: the template's own style, at this share of its size on a short side of 1080. */
const CARD_SCALE = 0.14;
const PLACES: Record<string, string> = {
  center: "left-1/2 top-1/2",
  "lower-left": "left-[6%] bottom-[14%]",
  "top-left": "left-[7%] top-[12%]",
  "lower-center": "left-1/2 bottom-[14%]",
  "lower-middle": "left-1/2 top-[68%]",
};

function placeOf(clip: TextClip): string {
  const tr = clip.transform!;
  if (tr.anchor === "top-left") return tr.y === Math.round(1920 * 0.12) ? "top-left" : "lower-left";
  const y = typeof tr.y === "number" ? tr.y / 1920 : 0.5;
  return y > 0.8 ? "lower-center" : y > 0.6 ? "lower-middle" : "center";
}

/** The look of a newer card from its clip's style, scaled down. */
function derivedLook(clip: TextClip): { box: string; text: CSSProperties } {
  const s = clip.style;
  const px = (v: number) => `${(v * CARD_SCALE).toFixed(2)}px`;
  const text: CSSProperties = {
    // The app bundles Inter as "Inter Variable": plain "Inter" fell back to a serif face.
    fontFamily: s.fontFamily === "Inter" ? "'Inter Variable', sans-serif" : `'${s.fontFamily}', 'Inter Variable', sans-serif`,
    fontWeight: s.fontWeight,
    fontSize: px(s.fontSize),
    color: s.color,
    textAlign: s.align,
    lineHeight: s.lineHeight,
    ...(s.letterSpacing ? { letterSpacing: px(s.letterSpacing) } : {}),
    ...(s.shadow ? { textShadow: s.shadow.includes("em") ? s.shadow : "0 2px 8px rgba(0,0,0,.5)" } : {}),
    ...(s.stroke ? { WebkitTextStroke: `0.6px ${s.stroke}`, paintOrder: "stroke fill" } : {}),
    ...(s.background ? { background: s.background, padding: s.padding ? px(s.padding) : undefined, borderRadius: s.radius ? 3 : undefined } : {}),
  };
  return { box: PLACES[placeOf(clip)], text };
}

const K = 99 / 1080;
const FPS = 30;
const LOOP_TAIL = 20;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** The sample by letters, words or lines, as engine/textPartsView.tsx moves them. */
function partsAt(text: string, a: TextAnimation, frame: number): ReactNode {
  const lines = a.unit === "line" ? text.split("\n") : null;
  const pieces = lines ? [] : cutText(text, a.unit);
  const count = lines ? lines.length : pieces.reduce((n, p) => n + (p.gap ? 0 : p.letters.length || 1), 0);
  const prepared = prepareText(a, count, false, 1);
  let i = 0;
  const part = (body: string, key: string | number, display: "block" | "inline-block") => {
    const seat = lines ? 0 : i - (count - 1) / 2;
    const css = partStyle(prepared, partProgress(prepared, i++, frame), seat);
    return (
      <span key={key} style={{ display, whiteSpace: "pre", ...css }}>
        {body}
      </span>
    );
  };
  if (lines) return lines.map((line, k) => part(line, k, "block"));
  return pieces.map((p, k) => (p.gap ? p.text : p.letters.length ? <span key={k}>{p.letters.map((l, n) => part(l, n, "inline-block"))}</span> : part(p.text, k, "inline-block")));
}

/** The sample at `frame` of the clip, as engine/text.tsx animates it (textLook.ts for the newer effects). */
function sampleAt(clip: TextClip, frame: number, centred: boolean): { style: CSSProperties; body: ReactNode; under: CSSProperties | null; over: CSSProperties | null; tail: CSSProperties | null; box: CSSProperties } {
  const inA = clip.animation!.in!;
  const outA = clip.animation!.out!;
  const inP = clamp01(frame / inA.durationInFrames);
  const outP = clamp01((frame - (clip.durationInFrames - outA.durationInFrames)) / outA.durationInFrames);
  const block = (kind: string, p: number, entering: boolean) => {
    const e = entering ? applyEasing("ease-out", p) : 1 - applyEasing("ease-in", 1 - p);
    const away = 1 - e;
    const sign = entering ? 1 : -1;
    switch (kind) {
      case "fade":
        return { opacity: e, transform: "", filter: "" };
      case "scale":
        return { opacity: e, transform: `scale(${0.6 + 0.4 * e})`, filter: "" };
      case "slide-up":
        return { opacity: e, transform: `translateY(${sign * away * 60 * K}px)`, filter: "" };
      case "slide-down":
        return { opacity: e, transform: `translateY(${-sign * away * 60 * K}px)`, filter: "" };
      case "slide-right":
        return { opacity: e, transform: `translateX(${-sign * away * 80 * K}px)`, filter: "" };
      case "slide-left":
        return { opacity: e, transform: `translateX(${sign * away * 80 * K}px)`, filter: "" };
      case "blur":
        return { opacity: e, transform: "", filter: `blur(${away * 24 * K}px)` };
      default:
        return { opacity: 1, transform: "", filter: "" };
    }
  };
  const byParts = goesByParts(inA);
  const a = byParts ? { opacity: 1, transform: "", filter: "" } : block(inA.kind, inP, true);
  const b = block(outA.kind, 1 - outP, false);
  const fx = TEXT_FX.includes(inA.kind as TextFx) ? (inA.kind as TextFx) : null;
  const fxShown = fx ? applyEasing("ease-out", inP) * (outA.kind === fx ? 1 - applyEasing("ease-in", outP) : 1) : 1;
  const text = fx === "count" ? countText(clip.text, fxShown) : fx === "countdown" ? countdownText(clip.text, inP) : clip.text;
  let body: ReactNode = byParts ? partsAt(text, inA, frame) : text;
  if (inA.kind === "typewriter" || outA.kind === "typewriter") {
    const chars = Array.from(text);
    let shown = chars.length;
    if (inA.kind === "typewriter") shown = Math.min(shown, Math.floor(chars.length * inP));
    if (outA.kind === "typewriter") shown = Math.min(shown, Math.ceil(chars.length * (1 - outP)));
    body = (
      <>
        {chars.slice(0, shown).join("")}
        <span style={{ visibility: "hidden" }}>{chars.slice(shown).join("")}</span>
      </>
    );
  } else if (inA.kind === "words") {
    const parts = text.split(/(\s+)/);
    const count = parts.filter((p) => p.trim() !== "").length;
    let wi = 0;
    body = parts.map((part, i) => {
      if (part.trim() === "") return part;
      const idx = wi++;
      const s = applyEasing("ease-out", clamp01((inP - (count > 1 ? (idx / (count - 1)) * 0.6 : 0)) / 0.4));
      return (
        <span key={i} style={{ display: "inline-block", whiteSpace: "pre", opacity: s, transform: `translateY(${(1 - s) * 0.4}em)` }}>
          {part}
        </span>
      );
    });
  }
  if (clip.style.gradient) body = <span style={gradientFill(clip.style.gradient) as CSSProperties}>{body}</span>;
  const layer = fx ? fxLayer(fx, fxShown, { text: clip.style.color, marker: clip.style.background }) : null;
  const shape = boxLook(clip.style.box, clip.style.background);
  const rotate = typeof clip.transform?.rotation === "number" && clip.transform.rotation ? ` rotate(${clip.transform.rotation}deg)` : "";
  const transforms = [centred ? "translate(-50%, -50%)" : "", a.transform, b.transform].filter(Boolean).join(" ") + rotate;
  return {
    style: { opacity: (inA.kind === "typewriter" || inA.kind === "words" || fx ? 1 : a.opacity) * b.opacity, transform: transforms, filter: [a.filter, b.filter].filter(Boolean).join(" ") },
    body,
    under: layer?.behind ? (layer.css as CSSProperties) : null,
    over: layer && !layer.behind ? (layer.css as CSSProperties) : null,
    tail: shape.tail as CSSProperties | null,
    box: { ...(shape.box as CSSProperties), ...(fx === "highlight" ? { background: "transparent" } : {}) },
  };
}

/** The look's font size, or less where the sample would be wider than the card: in a narrow panel, or in a
 *  language that needs more letters. Measured once in ems, so a panel being resized costs no script. */
function useFittingSize(look: CSSProperties, sample: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [ems, setEms] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el?.offsetWidth) setEms(el.offsetWidth / parseFloat(getComputedStyle(el).fontSize));
  }, [sample]);
  const own = look.fontSize ?? /[\d.]+px/.exec(String(look.font))?.[0];
  return { ref, fontSize: ems ? `min(${own}, ${(92 / ems).toFixed(2)}cqw)` : own };
}

/** A title template with its sample: whole at rest, or with `halfway` in the middle of coming in, and played from
 *  the start while `playing`. `animation` is another way in for it. The looks are drawn for a card about 100 px
 *  wide: `scale` enlarges them on a bigger one. */
export function TextPicture({ template, sample, playing, scale = 1, animation, halfway, className }: { template: TextTemplate; sample: string; playing: boolean; scale?: number; animation?: TextAnimation; halfway?: boolean; className?: string }) {
  const [tick, setTick] = useState(0);
  const made = textTemplateClip(template, { width: 1080, height: 1920, fps: FPS }, { text: sample });
  const clip = animation ? { ...made, animation: { ...made.animation, in: animation } } : made;
  const loop = clip.durationInFrames + LOOP_TAIL;

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      setTick(Math.min(clip.durationInFrames, Math.floor(((now - start) / 1000) * FPS) % loop));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      setTick(0);
    };
  }, [playing, clip.durationInFrames, loop]);

  const look = LOOKS[template] ?? derivedLook(clip);
  const centred = look.box.includes("left-1/2");
  const { style, body, under, over, tail, box } = sampleAt(clip, playing ? tick : halfway ? Math.round(clip.animation!.in!.durationInFrames * 0.45) : clip.animation!.in!.durationInFrames + 2, centred);
  const { ref, fontSize } = useFittingSize(look.text, sample);
  return (
    <div className={cn("relative aspect-video overflow-hidden bg-[#1a1a1a]", className)}>
      <div className="absolute inset-0 bg-[linear-gradient(180deg,#3b5878_0%,#d98b5f_58%,#2c2a28_58%,#1e1d1c_100%)]" />
      <div className="absolute inset-0 bg-black/35" />
      <div className="absolute left-0 top-0 origin-top-left [container-type:inline-size]" style={{ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: scale === 1 ? undefined : `scale(${scale})` }}>
        {/* A speech bubble's look brings its own position, which stretched it over the whole card. */}
        <div ref={ref} className={cn("absolute whitespace-pre leading-[1.1]", look.box)} style={{ ...look.text, fontSize, ...box, ...style, position: "absolute" }}>
          <div style={{ position: "relative" }}>
            {under && <span style={under} />}
            <span style={{ position: "relative" }}>{body}</span>
            {over && <span style={over} />}
          </div>
          {tail && <span style={tail} />}
        </div>
      </div>
    </div>
  );
}
