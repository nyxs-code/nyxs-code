import type { LanguageModelV3, LanguageModelV3StreamPart } from "@ai-sdk/provider";
import { letGo } from "./sseEnd";

/** The error a stalled stream ends with; its text is what `isTransientStreamError` retries. */
export function stallError(ms: number): DOMException {
  return new DOMException(`Chunk timeout of ${ms}ms exceeded`, "TimeoutError");
}

/**
 * The model, with each stream it opens failing once the provider sends nothing for `ms`.
 *
 * The SDK's own `timeout.chunkMs` can't be used: its clock also runs while the step's tools
 * execute, and its abort reaches them, so a build or test run longer than the limit ended the
 * turn ("Chunk timeout of 120000ms exceeded" after "Ran 2 commands"). Here the clock only runs
 * while a read waits on the provider: tools, hooks and a slow reader downstream don't count.
 */
export function withStallTimeout<M extends LanguageModelV3>(model: M, ms: number): M {
  const doStream: LanguageModelV3["doStream"] = async (options) => {
    const stop = new AbortController();
    const outer = options.abortSignal;
    if (outer?.aborted) stop.abort(outer.reason);
    const relay = () => stop.abort(outer?.reason);
    if (!outer?.aborted) outer?.addEventListener("abort", relay, { once: true });
    // The turn's signal outlives its steps: a turn of hundreds kept every step's stream.
    const release = () => outer?.removeEventListener("abort", relay);
    let result: Awaited<ReturnType<LanguageModelV3["doStream"]>>;
    try {
      result = await model.doStream({ ...options, abortSignal: stop.signal });
    } catch (e) {
      release();
      throw e;
    }
    const reader = result.stream.getReader();
    const stream = new ReadableStream<LanguageModelV3StreamPart>({
      async pull(out) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stalled = new Promise<"stalled">((resolve) => {
          timer = setTimeout(() => resolve("stalled"), ms);
        });
        try {
          const next = await Promise.race([reader.read(), stalled]);
          if (next === "stalled") {
            const error = stallError(ms);
            out.enqueue({ type: "error", error });
            out.close();
            // The request still open upstream is dropped, so the provider stops generating.
            release();
            stop.abort(error);
            reader.cancel(error).catch(() => {});
          } else if (next.done) {
            release();
            out.close();
          } else {
            out.enqueue(next.value);
            // Nothing comes after it, but a provider may leave the connection open: the step ends
            // here rather than failing at the limit with its reply already whole.
            if (next.value.type === "finish") {
              release();
              out.close();
              letGo(reader, () => stop.abort());
            }
          }
        } catch (err) {
          release();
          out.error(err);
        } finally {
          clearTimeout(timer);
        }
      },
      cancel(reason) {
        release();
        return reader.cancel(reason);
      },
    });
    return { ...result, stream };
  };
  // A proxy rather than a copy: providers keep state behind getters and private fields, so
  // everything else is read from, and called on, the model itself.
  return new Proxy(model, {
    get(target, prop) {
      if (prop === "doStream") return doStream;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
