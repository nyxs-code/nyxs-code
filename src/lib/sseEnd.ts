/** How long a reply that gave its finish reason may stay quiet before it counts as ended: the
 *  usage and `[DONE]` that follow it come at once, but some servers send neither. */
const QUIET_AFTER_FINISH_MS = 10_000;
/** How long a server gets to close the connection by itself, which can then be used again. */
const CLOSE_GRACE_MS = 2_000;

const DONE_LINE = /^data:\s*\[DONE\]\s*$/;
// Inside a reply's text its quotes come escaped, so this only matches the field itself.
const FINISH_REASON = /"finish_reason"\s*:\s*"[^"]+"/;

/** Reads what's left of a stream nobody needs any more, and drops it if it doesn't end soon. */
export function letGo(reader: ReadableStreamDefaultReader<unknown>, drop: () => void, graceMs = CLOSE_GRACE_MS): void {
  const timer = setTimeout(drop, graceMs);
  void (async () => {
    try {
      while (!(await reader.read()).done);
    } catch {
      // It broke after its end: nothing was lost.
    } finally {
      clearTimeout(timer);
    }
  })();
}

/**
 * `base`, with each chat completion's stream ending where the reply does. The AI SDK skips
 * `[DONE]` and waits for the server to close the connection; with one that leaves it open, a reply
 * already whole stayed on "Working…" until the stall limit, which then took it for a dropped
 * connection and asked the model to go on with it.
 */
export function withStreamEnd(base: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const res = await base(input, init);
    if (!res.ok || !res.body) return res;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    // The line still being received: a chunk can end anywhere.
    let line = "";
    let finishing = false;
    let done = false;
    const scan = (bytes: Uint8Array) => {
      const lines = (line + decoder.decode(bytes, { stream: true })).split(/\r?\n/);
      line = lines.pop() ?? "";
      for (const l of lines) {
        if (DONE_LINE.test(l)) done = true;
        else if (!finishing && l.startsWith("data:") && FINISH_REASON.test(l)) finishing = true;
      }
      if (DONE_LINE.test(line)) done = true;
    };
    const body = new ReadableStream<Uint8Array>({
      async pull(out) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const read = reader.read();
          const next = finishing
            ? await Promise.race([read, new Promise<"quiet">((r) => (timer = setTimeout(() => r("quiet"), QUIET_AFTER_FINISH_MS)))])
            : await read;
          if (next === "quiet") {
            out.close();
            read.catch(() => undefined);
            reader.cancel().catch(() => undefined);
            return;
          }
          if (next.done) {
            out.close();
            return;
          }
          scan(next.value);
          out.enqueue(next.value);
          if (!done) return;
          out.close();
          letGo(reader, () => void reader.cancel().catch(() => undefined));
        } catch (err) {
          out.error(err);
        } finally {
          clearTimeout(timer);
        }
      },
      cancel: (reason) => reader.cancel(reason),
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  }) as typeof fetch;
}
