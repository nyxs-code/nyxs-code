import { ShadowParticles } from "../ShadowParticles";
import css from "./embers.css?inline";
import "./luna.css";

const embers = Array.from({ length: 42 }, (_, i) => ({
  left: `${50 + ((i * 19.633) % 48)}%`,
  top: `${22 + ((i * 35.178) % 91)}%`,
  animationDelay: `-${i * 0.721}s`,
  animationDuration: `${5 + (i % 6)}s`,
}));

export default function LunaBackdrop() {
  return (
    <ShadowParticles className="luna-sky pointer-events-none fixed inset-0 -z-10 overflow-hidden" css={css}>
      {embers.map((style, i) => <i key={i} style={style} />)}
    </ShadowParticles>
  );
}
