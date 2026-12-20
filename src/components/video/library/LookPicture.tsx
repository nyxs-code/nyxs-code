import { colorStyleCss, type ColorStyle } from "@/lib/video/colorPresets";

/** A picture under a colour style, as the engine draws it: a still of the clip, or a small
 *  landscape when there is none. */
export function LookPicture({ style, image }: { style: ColorStyle; image?: string | null }) {
  const look = colorStyleCss(style);
  return (
    <>
      {look.tints.length > 0 && (
        // The same SVG filters as the engine's TintDefs.
        <svg width="0" height="0" className="absolute" aria-hidden>
          <defs>
            {look.tints.map((f) => (
              <filter key={f.id} id={f.id} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
                <feFlood floodColor={f.color} result="tint" />
                <feBlend in="tint" in2="SourceGraphic" mode={f.blend} result="blended" />
                <feComposite in="blended" in2="SourceGraphic" operator="arithmetic" k1={0} k2={f.amount} k3={1 - f.amount} k4={0} result="mixed" />
                <feComposite in="mixed" in2="SourceAlpha" operator="in" />
              </filter>
            ))}
          </defs>
        </svg>
      )}
      {image ? (
        <img src={image} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" style={{ filter: look.filter }} />
      ) : (
        <div className="absolute inset-0 bg-[linear-gradient(180deg,#4a7fb5_0%,#f0a35e_55%,#4f7a3a_55%,#2f4a24_100%)]" style={{ filter: look.filter }}>
          <span className="absolute left-[62%] top-[26%] aspect-square w-[13%] rounded-full bg-[#ffd27a]" />
          <span className="absolute bottom-[45%] left-[10%] h-[22%] w-[28%] bg-[#3a4252] [clip-path:polygon(0_100%,50%_0,100%_100%)]" />
        </div>
      )}
      <div className="pointer-events-none absolute inset-0" style={{ background: look.vignette }} />
    </>
  );
}
