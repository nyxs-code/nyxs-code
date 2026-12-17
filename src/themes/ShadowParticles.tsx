import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** A theme's falling particles, drawn in a shadow root that holds only their own CSS.
 *
 *  Their animations run on the compositor, but every frame the page's main thread draws anything
 *  (the mascot, a reply being written) it also recalculates the style of every animated element.
 *  Matched against the whole app's stylesheet, the petals cost about a third of a core with the
 *  window idle; against their own rules alone, a third of that (2026-12-17). The host keeps the
 *  class the theme's stylesheet places and hides it by. */
export function ShadowParticles({ className, kind, css, children }: { className: string; kind?: string; css: string; children: ReactNode }) {
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  return (
    <div
      className={className}
      data-kind={kind}
      aria-hidden
      ref={(host) => {
        if (!host) return;
        const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
        if (shadow !== root) setRoot(shadow);
      }}
    >
      {root && createPortal(<><style>{css}</style>{children}</>, root)}
    </div>
  );
}
