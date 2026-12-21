import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { captionNeedsWords, captionWords, type CaptionLookInput } from "@/lib/video/captionLook";
import { captionCardLook, captionCardPosition, type CaptionStyleDef } from "@/lib/video/captionStyles";
import { splitWords } from "@/lib/video/wordAlign";
// The cards draw each style in its own font. The app's security policy doesn't load Google Fonts,
// so the faces the styles use come bundled, as Inter does (the video loads them from Google).
import "@fontsource/montserrat/latin-800.css";
import "@fontsource/montserrat/latin-900.css";
import "@fontsource/poppins/latin-700.css";
import "@fontsource/poppins/latin-800.css";
import "@fontsource/poppins/latin-900.css";
import "@fontsource/anton/latin-400.css";
import "@fontsource/bebas-neue/latin-400.css";
import "@fontsource/luckiest-guy/latin-400.css";
import "@fontsource/bangers/latin-400.css";
import "@fontsource/space-mono/latin-700.css";
import "@fontsource/playfair-display/latin-600.css";

/** The scene every card draws its sample on, so the styles compare like with like. */
const SCENE = "radial-gradient(120% 90% at 18% 8%, #5a6478 0%, rgba(90,100,120,0) 55%), linear-gradient(160deg, #3a4658 0%, #7a5a45 52%, #23262c 100%)";

/** A caption style on its sample phrase, said word by word while `playing`. `className` gives its height. */
export function CaptionPicture({ def, playing, className }: { def: CaptionStyleDef; playing: boolean; className?: string }) {
  const place = captionCardPosition(def);
  return (
    <div
      className={cn("relative flex overflow-hidden px-2 text-center", place === "mid" ? "items-center justify-center" : place === "low" ? "items-end justify-center pb-[7px]" : "items-end justify-center pb-[14px]", className)}
      style={{ background: SCENE }}
    >
      <Sample def={def} hovered={playing} />
    </div>
  );
}

const easeOut = (k: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, k)), 3);
const WORD_MS = 420;

/** How a page comes on screen, as the engine's `pageEnter`. */
function enterScale(animation: CaptionStyleDef["animation"], ageMs: number): { scale: number; opacity: number } {
  if (animation === "pop") return { scale: 0.72 + 0.28 * easeOut(ageMs / 160), opacity: Math.min(1, ageMs / 80) };
  if (animation === "bounce") {
    const k = Math.min(1, ageMs / 260);
    return { scale: k < 0.55 ? 0.55 + 0.6 * easeOut(k / 0.55) : 1.15 - 0.15 * easeOut((k - 0.55) / 0.45), opacity: Math.min(1, ageMs / 70) };
  }
  if (animation === "fade") return { scale: 1, opacity: Math.min(1, ageMs / 220) };
  return { scale: 1, opacity: 1 };
}

/** The sample phrase, paged and timed like transcribed words, drawn by the same `captionWords` as the video. */
function Sample({ def, hovered }: { def: CaptionStyleDef; hovered: boolean }) {
  const sample = useTranslations().videoLibrary.captionSample;
  const phrase = useMemo(() => splitWords(sample), [sample]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!hovered) return;
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      setTick(now - start);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [hovered]);

  const per = def.maxWords ?? phrase.length;
  // Off the card the sample rests on its second word, without an effect resetting anything.
  const ms = hovered ? tick % ((phrase.length + 1) * WORD_MS) : WORD_MS * 1.5;
  const index = Math.min(phrase.length - 1, Math.floor(ms / WORD_MS));
  const first = Math.floor(index / per) * per;
  const tokens = phrase.slice(first, first + per).map((word, i) => ({
    text: i ? word : word.trimStart(),
    fromMs: (first + i) * WORD_MS,
    toMs: (first + i + 1) * WORD_MS,
  }));
  const age = hovered ? ms - first * WORD_MS : 1000;
  const enter = enterScale(def.animation, age);
  const look: CaptionLookInput = { mode: def.mode, highlightColor: def.highlight, active: def.active, dim: def.dim, reveal: def.reveal, gradient: def.gradient };
  const base = captionCardLook(def);
  const style = {
    ...base,
    opacity: enter.opacity,
    transform: [enter.scale !== 1 ? `scale(${enter.scale})` : "", base.transform ?? ""].join(" ").trim() || undefined,
  };

  if (def.animation === "typewriter") {
    return (
      <div style={style}>
        {tokens.map((token, i) => {
          const f = Math.max(0, Math.min(1, (ms - token.fromMs) / (token.toMs - token.fromMs)));
          const chars = Array.from(token.text);
          const n = Math.floor(chars.length * f);
          return (
            <span key={i} style={{ whiteSpace: "pre" }}>
              {chars.slice(0, n).join("")}
              <span style={{ visibility: "hidden" }}>{chars.slice(n).join("")}</span>
            </span>
          );
        })}
      </div>
    );
  }
  if (!captionNeedsWords(look)) return <div style={style}>{tokens.map((t) => t.text).join("")}</div>;
  return (
    <div style={style}>
      {captionWords(look, tokens, ms).map((word, i) => (
        <span key={i}>
          {word.space ? " " : null}
          <span style={word.css as React.CSSProperties}>
            {word.fill === undefined ? (
              word.text
            ) : (
              <span style={{ position: "relative", display: "inline-block" }}>
                {word.text}
                {word.fill > 0 && (
                  <span
                    aria-hidden
                    style={{ position: "absolute", left: 0, top: 0, color: word.fillColor, clipPath: `inset(-20% ${Math.round((1 - word.fill) * 1000) / 10}% -20% 0)` }}
                  >
                    {word.text}
                  </span>
                )}
              </span>
            )}
          </span>
        </span>
      ))}
    </div>
  );
}
