// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CherryParticles, EclipseParticles } from "../nocturnos/NightParticles";
import { InkLeaves } from "../tinta-y-arce/InkLeaves";

afterEach(cleanup);

// The particles live in a shadow root with their own stylesheet, so each frame's style recalc of
// the animated elements doesn't match them against the whole app's CSS (ShadowParticles.tsx).
describe("theme particles", () => {
  it("draws the night themes' particles in the host's shadow root, with the theme's kind on the host", () => {
    const { container } = render(<CherryParticles />);
    const host = container.querySelector<HTMLElement>(".night-particles")!;
    expect(host.dataset.kind).toBe("cherry");
    expect(host.getAttribute("aria-hidden")).toBe("true");
    expect(host.children).toHaveLength(0);
    const shadow = host.shadowRoot!;
    expect(shadow.querySelectorAll("style")).toHaveLength(1);
    expect(shadow.querySelectorAll(".bank")).toHaveLength(2);
    expect(shadow.querySelectorAll(".bank > i")).toHaveLength(48);
  });

  it("keeps each theme's particles apart", () => {
    const { container } = render(<><EclipseParticles /><InkLeaves /></>);
    expect(container.querySelector<HTMLElement>(".night-particles")!.dataset.kind).toBe("eclipse");
    const leaves = container.querySelector<HTMLElement>(".ink-leaves")!;
    expect(leaves.shadowRoot!.querySelectorAll(".bank > i")).toHaveLength(36);
  });
});
