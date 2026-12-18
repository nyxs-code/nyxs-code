// Server-sent events over a plain request: `EventSource` can't send the `Authorization` header.

export interface SseFrame {
  event: string;
  data: string;
}

/** Feeds on text as it arrives and gives the frames that are whole. */
export function createSseParser(): (text: string) => SseFrame[] {
  let rest = "";
  return (text) => {
    // A line break cut in half (`\r` now, `\n` next) stays for the next piece.
    const all = rest + text;
    const held = all.endsWith("\r") ? "\r" : "";
    const blocks = all.slice(0, all.length - held.length).replace(/\r\n?/g, "\n").split("\n\n");
    rest = blocks.pop()! + held;
    const out: SseFrame[] = [];
    for (const block of blocks) {
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue; // a comment, or nothing
        const value = line.slice(colon + 1).replace(/^ /, "");
        if (line.slice(0, colon) === "event") event = value;
        else if (line.slice(0, colon) === "data") data.push(value);
      }
      if (data.length) out.push({ event, data: data.join("\n") });
    }
    return out;
  };
}

/** Reads `body` until it ends, `signal` aborts or nothing comes for `idleMs` (a connection that
 *  died without a word: the computer slept, the network changed). `onFrames` gets the frames of
 *  each piece together, so a long catch-up is drawn once and not event by event. */
export async function readSse(body: ReadableStream<Uint8Array>, onFrames: (frames: SseFrame[]) => void, signal: AbortSignal, idleMs: number): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parse = createSseParser();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (why: Error) => void = () => {};
  const cut = new Promise<never>((_, reject) => (stop = reject));
  cut.catch(() => undefined);
  const aborted = () => stop(new Error("aborted"));
  signal.addEventListener("abort", aborted, { once: true });
  if (signal.aborted) aborted();
  try {
    for (;;) {
      clearTimeout(timer);
      timer = setTimeout(() => stop(new Error("the connection went quiet")), idleMs);
      const { done, value } = await Promise.race([reader.read(), cut]);
      if (done) return;
      const frames = parse(decoder.decode(value, { stream: true }));
      if (frames.length) onFrames(frames);
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", aborted);
    void reader.cancel().catch(() => undefined);
  }
}
