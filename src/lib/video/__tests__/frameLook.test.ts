import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { coverArea, cropWindow, frameStyles, fromShape, pictureBox, shapePath, shapePx, shownBox, showsAt, toShape, type MaskLook } from "../frameLook";

const FULL_HD = { width: 1920, height: 1080 };
const VERTICAL = { width: 1080, height: 1920 };
const mask = (over: Partial<MaskLook> = {}): MaskLook => ({ shape: "circle", x: 0.5, y: 0.5, width: 0.5, height: 0.5, rotation: 0, feather: 0, radius: 0, invert: false, ...over });
const whole = { x: 0, y: 0, ...FULL_HD };

describe("where the picture is", () => {
  it("fits, covers or stretches the source in the box", () => {
    expect(pictureBox(FULL_HD, VERTICAL, "contain")).toEqual({ x: 656.25, y: 0, width: 607.5, height: 1080 });
    const cover = pictureBox(FULL_HD, VERTICAL, "cover");
    expect(cover.width).toBe(1920);
    expect(cover.y).toBeCloseTo(-(cover.height - 1080) / 2);
    expect(pictureBox(FULL_HD, VERTICAL, "fill")).toEqual(whole);
    expect(pictureBox(FULL_HD, undefined, "cover")).toEqual(whole);
  });

  it("crops shares of the picture and never all of it", () => {
    const pic = pictureBox(FULL_HD, VERTICAL, "contain");
    expect(cropWindow(FULL_HD, pic, { left: 0.5, top: 0.1, right: 0, bottom: 0 })).toEqual({ x: 960, y: 108, width: 303.75, height: 972 });
    const gone = cropWindow(FULL_HD, whole, { left: 0.8, top: 0, right: 0.8, bottom: 2 });
    expect(gone.width).toBeGreaterThan(0);
    expect(gone.height).toBeGreaterThan(0);
  });

  it("a covering picture's own hidden edges stay out of the window", () => {
    expect(cropWindow(FULL_HD, pictureBox(FULL_HD, VERTICAL, "cover"), undefined)).toEqual(whole);
  });

  it("the light copy of a file gives the same place as the file", () => {
    expect(pictureBox(FULL_HD, { width: 3840, height: 1600 }, "cover")).toEqual(pictureBox(FULL_HD, { width: 1728, height: 720 }, "cover"));
  });
});

describe("a mask's shape", () => {
  it("a circle is round whatever the picture's shape", () => {
    for (const source of [FULL_HD, VERTICAL, { width: 500, height: 500 }]) {
      const s = shapePx(pictureBox(FULL_HD, source, "contain"), mask());
      expect(s.width).toBe(s.height);
      expect(s.width).toBeCloseTo(0.5 * Math.min(pictureBox(FULL_HD, source, "contain").width, 1080));
    }
  });

  it("goes to the shape's axes and back", () => {
    const s = shapePx(whole, mask({ rotation: 33, x: 0.2, y: 0.7 }));
    const p = fromShape(s, 40, -90);
    expect(toShape(s, p).x).toBeCloseTo(40);
    expect(toShape(s, p).y).toBeCloseTo(-90);
  });

  it("draws its edge", () => {
    expect(shapePath("circle", shapePx(whole, mask()))).toBe("M690 540A270 270 0 1 1 1230 540A270 270 0 1 1 690 540Z");
    expect(shapePath("rect", shapePx(whole, mask({ shape: "rect" })))).toBe("M690 270L1230 270L1230 810L690 810Z");
    expect(shapePath("rect", shapePx(whole, mask({ shape: "rect", radius: 1 }))).match(/A270 270/g)).toHaveLength(4);
  });
});

describe("the CSS", () => {
  it("leaves a clip without crop or mask exactly where it was, in the same three elements", () => {
    const s = frameStyles(FULL_HD, whole, undefined, undefined);
    for (const el of [s.outer, s.inner, s.window]) expect(el).toEqual({ position: "absolute", left: 0, top: 0, width: "100%", height: "100%" });
  });

  it("a plain circle or rectangle is the element's own round box, turned, with the picture turned back", () => {
    const s = frameStyles(FULL_HD, whole, undefined, mask({ shape: "rect", rotation: 30, radius: 0.5 }));
    expect(s.outer).toMatchObject({ left: 690, top: 270, width: 540, height: 540, overflow: "hidden", borderRadius: "135px", transform: "rotate(30deg)" });
    expect(s.inner).toMatchObject({ left: -690, top: -270, width: 1920, height: 1080, transform: "rotate(-30deg)", transformOrigin: "960px 540px" });
  });

  it("an inverted one is a hole in the box", () => {
    expect(String(frameStyles(FULL_HD, whole, undefined, mask({ invert: true })).outer.clipPath)).toMatch(/^path\(evenodd, "M0 0H1920V1080H0ZM690 540A/);
  });

  it("soft edges ramp around the edge itself", () => {
    const s = frameStyles(FULL_HD, whole, undefined, mask({ feather: 0.2 }));
    expect(s.outer.width).toBe(540 + 108);
    expect(String(s.outer.maskImage)).toContain("#000 66.67%, transparent 100%");
    expect(String(frameStyles(FULL_HD, whole, undefined, mask({ shape: "line", feather: 0.1 })).outer.maskImage)).toBe("linear-gradient(90deg, transparent 906px, #000 1014px)");
  });

  it("an inverted soft shape reaches every corner of the box, also turned", () => {
    const s = frameStyles(FULL_HD, whole, undefined, mask({ shape: "rect", feather: 0.3, invert: true, rotation: 40, x: 0.1, y: 0.9 }));
    const c = shapePx(whole, mask({ shape: "rect", rotation: 40, x: 0.1, y: 0.9 }));
    for (const p of [{ x: 0, y: 0 }, { x: 1920, y: 0 }, { x: 0, y: 1080 }, { x: 1920, y: 1080 }]) {
      const q = toShape(c, p);
      const left = Number(s.outer.left) - c.cx;
      const top = Number(s.outer.top) - c.cy;
      expect(q.x).toBeGreaterThan(left);
      expect(q.x).toBeLessThan(left + Number(s.outer.width));
      expect(q.y).toBeGreaterThan(top);
      expect(q.y).toBeLessThan(top + Number(s.outer.height));
    }
    expect(String(s.outer.maskComposite).split(", ")).toHaveLength(String(s.outer.maskPosition).split(", ").length);
  });

  const cover = { shape: "rect" as const, mode: "blur" as const, color: "#000000", amount: 0, x: 0.5, y: 0.5, width: 0.2, height: 0.2, rotation: 0 };
  it("a blur never gets too weak to hide what it covers: it goes with the area", () => {
    expect(coverArea(FULL_HD, whole, cover).blurs).toEqual([6.05, 30.24]);
    expect(coverArea(FULL_HD, whole, { ...cover, width: 0.4, height: 0.4 }).blurs).toEqual([12.1, 60.48]);
    expect(coverArea(FULL_HD, whole, { ...cover, width: 1.5, height: 1, amount: 1 }).blurs).toEqual([23.76, 118.8]);
    expect(coverArea(FULL_HD, whole, { ...cover, mode: "color" })).toMatchObject({ blurs: [], color: "#000000" });
  });

  it("hides at least all of the area, and gives back only corners outside it", () => {
    for (const shape of ["rect", "circle"] as const) {
      for (const rotation of [0, 30, 77, 90]) {
        const a = coverArea(FULL_HD, whole, { ...cover, shape, rotation, width: 0.5, height: 0.2 });
        // An upright rectangle is its own box and has none.
        expect(a.corners === null).toBe(shape === "rect" && rotation % 90 === 0);
        const hole = a.corners?.svg.match(/Z(?:M)([^Z]+)Z"/)?.[1].split("L").map((p) => p.split(" ").map(Number));
        for (let i = 0; i < 360; i += 3) {
          const t = (i * Math.PI) / 180;
          const at = shape === "circle" ? [Math.cos(t) / 2, Math.sin(t) / 2] : [Math.max(-0.5, Math.min(0.5, Math.cos(t))), Math.max(-0.5, Math.min(0.5, Math.sin(t)))];
          const p = fromShape(a.px, at[0] * a.px.width * 0.995, at[1] * a.px.height * 0.995);
          const u = ((p.x - a.bounds.x) / a.bounds.width) * 1000;
          const v = ((p.y - a.bounds.y) / a.bounds.height) * 1000;
          expect(Math.min(u, v, 1000 - u, 1000 - v)).toBeGreaterThanOrEqual(0);
          if (!hole) continue;
          // Inside the outline the corners' picture leaves empty.
          const side = hole.map(([x, y], k) => {
            const [x2, y2] = hole[(k + 1) % hole.length];
            return (x2 - x) * (v - y) - (y2 - y) * (u - x);
          });
          expect(side.every((c) => c >= 0)).toBe(true);
        }
      }
    }
  });

  it("the same area moved or resized uses the same picture for its corners", () => {
    const a = coverArea(FULL_HD, whole, { ...cover, shape: "circle", width: 0.2, height: 0.1 });
    const b = coverArea(FULL_HD, whole, { ...cover, shape: "circle", width: 0.4, height: 0.2, x: 0.1, y: 0.7 });
    expect(b.corners?.svg).toBe(a.corners?.svg);
    expect(b.corners?.at.width).toBeCloseTo((a.corners?.at.width ?? 0) * 2, 1);
  });

  it("follows a picture that zooms slowly", () => {
    const a = coverArea(FULL_HD, whole, { ...cover, x: 0.75 }, { x: -100, y: 50, scale: 2 });
    expect(a.px).toMatchObject({ cx: 960 + 480 * 2 - 100, cy: 590, width: 432, height: 432 });
  });
});

describe("what still shows", () => {
  it("the box of what is left, for the handles", () => {
    expect(shownBox(FULL_HD, whole, undefined, mask())).toEqual({ x: 690, y: 270, width: 540, height: 540 });
    expect(shownBox(FULL_HD, whole, { left: 0.5, top: 0, right: 0, bottom: 0 }, mask())).toEqual({ x: 960, y: 270, width: 270, height: 540 });
    expect(shownBox(FULL_HD, whole, undefined, mask({ invert: true }))).toEqual(whole);
  });

  it("a click on what was cut off isn't on the clip", () => {
    const corner = { x: 700, y: 280 };
    expect(showsAt(FULL_HD, whole, undefined, mask(), corner)).toBe(false);
    expect(showsAt(FULL_HD, whole, undefined, mask({ shape: "rect" }), corner)).toBe(true);
    expect(showsAt(FULL_HD, whole, undefined, mask({ shape: "rect", radius: 1 }), corner)).toBe(false);
    expect(showsAt(FULL_HD, whole, undefined, mask({ invert: true }), corner)).toBe(true);
    expect(showsAt(FULL_HD, whole, undefined, mask({ shape: "line" }), { x: 1000, y: 5 })).toBe(true);
    expect(showsAt(FULL_HD, whole, undefined, mask({ shape: "line" }), { x: 900, y: 5 })).toBe(false);
    expect(showsAt(FULL_HD, whole, { left: 0.5, top: 0, right: 0, bottom: 0 }, undefined, { x: 900, y: 5 })).toBe(false);
  });
});

describe("the copies", () => {
  it("the runtime's is byte-identical", () => {
    expect(readFileSync(new URL("../frameLook.ts", import.meta.url)).equals(readFileSync(new URL("../../../../src-tauri/resources/video-template/nyxs/engine/frameLook.ts", import.meta.url)))).toBe(true);
  });
});
