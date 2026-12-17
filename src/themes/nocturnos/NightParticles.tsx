import { memo, type CSSProperties } from "react";
import { ShadowParticles } from "../ShadowParticles";
import css from "./particles.css?inline";

// Stable positions and phases keep the particles moving through streamed updates.
const banks = [0, 1].map((side) =>
  Array.from({ length: 24 }, (_, index) => {
    const n = index + side * 24;
    return {
      left: `${3 + (n * 37.17) % 91}%`,
      top: `${4 + (n * 61.8) % 95}%`,
      width: `${1.4 + (n * 1.37) % 2.5}px`,
      animationDelay: `-${1 + n * 2.43}s`,
      animationDuration: `${6 + (n * 3.41) % 7}s`,
      "--drift": `${(n * 19) % 82 - 41}px`,
    } as CSSProperties;
  }),
);

export type NightKind = "eclipse" | "shrine" | "cherry";

/** The night themes' sparks, stars, gold dust or petals; `kind` picks their shape. */
export const NightParticles = memo(function NightParticles({ kind }: { kind: NightKind }) {
  return (
    <ShadowParticles className="night-particles" kind={kind} css={css}>
      {banks.map((bank, side) => (
        <div key={side} className="bank">{bank.map((style, index) => <i key={index} style={style} />)}</div>
      ))}
    </ShadowParticles>
  );
});

export const EclipseParticles = () => <NightParticles kind="eclipse" />;
export const ShrineParticles = () => <NightParticles kind="shrine" />;
export const CherryParticles = () => <NightParticles kind="cherry" />;
