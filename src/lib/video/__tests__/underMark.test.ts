// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { lookUnder } from "../../../../src-tauri/resources/video-template/nyxs/underMark";

const ATTR = "data-nyxs-clip-id";
const ROOT = { left: 100, top: 50, width: 960, height: 540 };

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the player's answer about what is under a mark", () => {
  it("gives the corners in pixels of the video and leaves the page as it was", () => {
    document.body.innerHTML = '<div data-nyxs-clip-id="a"><b>a</b></div><div data-nyxs-clip-id="b"></div><div data-nyxs-clip-id="a"></div>';
    const before = document.body.innerHTML;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const { left, top } = this.style;
      return { left: 200 + (left === "100%" ? 300 : 0), top: 150 + (top === "100%" ? 60 : 0) } as DOMRect;
    });
    const [a, ...rest] = lookUnder(ATTR, new Set(["a"]), new Set(), [], ROOT, { width: 1920 });
    expect(rest).toEqual([]);
    expect(a.quad).toEqual([{ x: 200, y: 200 }, { x: 800, y: 200 }, { x: 200, y: 320 }]);
    expect(document.body.innerHTML).toBe(before);
  });

  it("says where a scene has nothing, and nothing of points that are off the page", () => {
    document.body.innerHTML = '<div data-nyxs-clip-id="s"><p style="opacity:1">Hola</p><i style="opacity:1;background-image:none;background-color:transparent"></i></div>';
    const [p, i] = [document.querySelector("p")!, document.querySelector("i")!];
    document.elementsFromPoint = (x: number) => (x < 200 ? [p] : x < 500 ? [i] : []);
    const [s] = lookUnder(ATTR, new Set(["s"]), new Set(["s"]), [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 1800, y: 0 }], ROOT, { width: 1920 });
    expect(s.empty).toEqual([1]);
  });
});
