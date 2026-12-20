import { afterEach, beforeEach, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ answer: { base64: "", mediaType: "image/png" } }));
vi.mock("@/lib/ipc", () => ({ invoke: async () => read.answer }));
import { readPicture } from "../tools/picture";

/** The first bytes of a PNG of that color type. */
const png = (type: number) => {
  const b = Buffer.alloc(40);
  b.write("\x89PNG\r\n\x1a\n", "latin1");
  b[25] = type;
  return b.toString("base64");
};
let alpha = 255;
const drawn: string[] = [];

beforeEach(() => {
  drawn.length = 0;
  const ctx = {
    drawImage: () => drawn.push("picture"),
    getImageData: () => ({ data: Uint8ClampedArray.of(9, 9, 9, 255, 9, 9, 9, alpha) }),
    fillRect: () => drawn.push(`${ctx.globalCompositeOperation}`),
    globalCompositeOperation: "source-over",
    fillStyle: "",
  };
  vi.stubGlobal("createImageBitmap", async () => ({ width: 32, height: 16, close: () => {} }));
  vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => ctx, toDataURL: () => "data:image/png;base64,FLAT" }) });
});
afterEach(() => vi.unstubAllGlobals());

it("puts what is transparent over checks, under the picture", async () => {
  read.answer = { base64: png(6), mediaType: "image/png" };
  alpha = 0;
  expect(await readPicture("a.png")).toEqual({ data: "FLAT", mediaType: "image/png" });
  expect(drawn).toEqual(["picture", "destination-over", "destination-over"]);
});

it("gives the rest as they are", async () => {
  alpha = 255;
  for (const [base64, mediaType] of [[png(6), "image/png"], [png(2), "image/png"], ["/9j/4AAQ", "image/jpeg"]]) {
    read.answer = { base64, mediaType };
    expect(await readPicture("a")).toEqual({ data: base64, mediaType });
  }
});
