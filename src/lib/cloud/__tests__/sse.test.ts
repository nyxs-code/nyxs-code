import { describe, expect, it } from "vitest";
import { createSseParser, readSse, type SseFrame } from "@/lib/cloud/sse";

const TEXT = 'event: presence\ndata: {"devices":[]}\n\n: \n\nid: 3\nevent: event\ndata: {"t":"ñ 🙂"}\n\ndata: a\ndata: b\n\n';
const FRAMES: SseFrame[] = [
  { event: "presence", data: '{"devices":[]}' },
  { event: "event", data: '{"t":"ñ 🙂"}' },
  { event: "message", data: "a\nb" },
];

const bodyOf = (pieces: Uint8Array[], end = true) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(p);
      if (end) c.close();
    },
  });

describe("server-sent events", () => {
  it.each([TEXT, TEXT.replaceAll("\n", "\r\n")])("reads the same frames wherever they are cut", async (text) => {
    const bytes = new TextEncoder().encode(text);
    for (const size of [1, 2, 7, bytes.length]) {
      const got: SseFrame[] = [];
      const pieces = Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.slice(i * size, (i + 1) * size));
      await readSse(bodyOf(pieces), (frames) => got.push(...frames), new AbortController().signal, 1000);
      expect(got).toEqual(FRAMES);
    }
  });

  it("keeps a frame that isn't whole for later", () => {
    const parse = createSseParser();
    expect(parse("event: a\nda")).toEqual([]);
    expect(parse("ta: 1\n")).toEqual([]);
    expect(parse("\n")).toEqual([{ event: "a", data: "1" }]);
  });

  it("gives up on a connection that went quiet, and stops when told", async () => {
    await expect(readSse(bodyOf([], false), () => {}, new AbortController().signal, 5)).rejects.toThrow("quiet");
    const stop = new AbortController();
    const reading = readSse(bodyOf([], false), () => {}, stop.signal, 10_000);
    stop.abort();
    await expect(reading).rejects.toThrow("aborted");
  });
});
