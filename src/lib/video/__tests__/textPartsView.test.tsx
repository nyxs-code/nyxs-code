// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TextPartsView } from "../../../../src-tauri/resources/video-template/nyxs/engine/textPartsView";
import type { TextClip } from "../timelineSchema";

const clip = (animation: TextClip["animation"], over: Partial<TextClip> = {}): TextClip => ({
  id: "t",
  type: "text",
  from: 0,
  durationInFrames: 90,
  text: "Hi you",
  style: { fontFamily: "Inter", fontSize: 40, fontWeight: 700, color: "#fff", align: "center" },
  animation,
  ...over,
});
const lettersOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-nyxs-letter]")];
const wordsOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-nyxs-word]")];

describe("a text by parts", () => {
  const byLetter = clip({ in: { kind: "slide-up", durationInFrames: 20, unit: "letter" }, out: { kind: "fade", durationInFrames: 10, unit: "word" } });

  it("reads as the text and starts with its letters away", () => {
    const { container } = render(<TextPartsView clip={byLetter} frame={0} />);
    expect(container.textContent).toBe("Hi you");
    expect(lettersOf(container).map((l) => l.style.opacity)).toEqual(["0", "0", "0", "0", "0"]);
  });

  it("each frame changes the same elements, one letter after another, and leaves none behind", () => {
    const { container, rerender } = render(<TextPartsView clip={byLetter} frame={0} />);
    const first = lettersOf(container);
    rerender(<TextPartsView clip={byLetter} frame={9} />);
    expect(lettersOf(container)).toEqual(first);
    const seen = first.map((l) => (l.style.opacity === "" ? 1 : Number(l.style.opacity)));
    expect(seen[0]).toBeGreaterThan(seen[4]);
    rerender(<TextPartsView clip={byLetter} frame={40} />);
    for (const l of first) expect(l.style.transform + l.style.opacity + l.style.filter).toBe("");
  });

  it("leaves by words while its letters stay where they are", () => {
    const { container, rerender } = render(<TextPartsView clip={byLetter} frame={40} />);
    rerender(<TextPartsView clip={byLetter} frame={89} />);
    expect(Number(wordsOf(container)[0].style.opacity)).toBeLessThan(0.2);
    expect(lettersOf(container).every((l) => l.style.opacity === "")).toBe(true);
  });

  it("jumping straight to a frame draws the same as playing up to it", () => {
    const played = render(<TextPartsView clip={byLetter} frame={0} />);
    for (let f = 1; f <= 12; f++) played.rerender(<TextPartsView clip={byLetter} frame={f} />);
    const jumped = render(<TextPartsView clip={byLetter} frame={12} />);
    expect(played.container.innerHTML).toBe(jumped.container.innerHTML);
  });

  it("another text is cut again", () => {
    const { container, rerender } = render(<TextPartsView clip={byLetter} frame={5} />);
    rerender(<TextPartsView clip={{ ...byLetter, text: "Hola" }} frame={5} />);
    expect(container.textContent).toBe("Hola");
    expect(lettersOf(container)).toHaveLength(4);
    expect(lettersOf(container)[3].style.opacity).toBe("0");
  });
});
