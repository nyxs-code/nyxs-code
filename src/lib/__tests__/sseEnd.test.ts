import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { withStreamEnd } from "@/lib/sseEnd";
import { callModel } from "@/lib/callModel";

const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const delta = (content: string) => event({ id: "r", created: 1, model: "m", choices: [{ index: 0, delta: { content }, finish_reason: null }] });
const stop = event({ id: "r", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } });

/** A server that answers with `parts` and never closes the connection, unless `close`. */
function server(parts: string[], close = false) {
  const cancelled = vi.fn();
  const answer = vi.fn(async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(encoder.encode(p));
        if (close) c.close();
      },
      cancel: cancelled,
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  });
  return { fetch: answer as unknown as typeof fetch, cancelled };
}

const ask = (fetch: typeof globalThis.fetch) => {
  const model = createOpenAICompatible({ name: "p", baseURL: "http://p.test/v1", apiKey: "k", includeUsage: true, fetch: withStreamEnd(fetch) })("m");
  return callModel({ model, messages: [{ role: "user", content: "hi" }], timeout: { chunkMs: 120_000 } });
};

async function partsOf(result: ReturnType<typeof ask>) {
  const types: string[] = [];
  for await (const p of result.fullStream) types.push(p.type);
  return types;
}

afterEach(() => vi.useRealTimers());

describe("withStreamEnd", () => {
  it("ends the reply at [DONE] when the server leaves the connection open", async () => {
    const result = ask(server([delta("Hi"), stop, "data: [DONE]\n\n"]).fetch);
    const types = await partsOf(result);
    expect(types).not.toContain("error");
    expect(types.at(-1)).toBe("finish");
    expect(await result.text).toBe("Hi");
    expect((await result.usage).outputTokens).toBe(5);
  });

  it("finds a [DONE] split between two chunks, or without its line end", async () => {
    const result = ask(server([delta("Hi"), stop, "data: [DO", "NE]"]).fetch);
    expect((await partsOf(result)).at(-1)).toBe("finish");
  });

  it("drops the connection a moment after the end if it's still open", async () => {
    vi.useFakeTimers();
    const { fetch, cancelled } = server([delta("Hi"), stop, "data: [DONE]\n\n"]);
    const read = (await withStreamEnd(fetch)("http://p.test")).text();
    await vi.advanceTimersByTimeAsync(0);
    expect(await read).toContain("[DONE]");
    expect(cancelled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("ends one that gave its finish reason and went quiet without [DONE]", async () => {
    vi.useFakeTimers();
    let ended = false;
    const read = (await withStreamEnd(server([delta("Hi"), stop]).fetch)("http://p.test")).text().then((t) => ((ended = true), t));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await read).toContain('"stop"');
  });

  it("leaves a reply that is still being written alone, also when it talks about [DONE]", async () => {
    vi.useFakeTimers();
    let ended = false;
    const quoted = delta('data: [DONE]\n"finish_reason":"stop"');
    void (await withStreamEnd(server([quoted]).fetch)("http://p.test")).text().then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ended).toBe(false);
  });

  it("passes on what the server sends and its errors as they are", async () => {
    const parts = [delta("é"), delta("ñ"), stop, "data: [DONE]\n\n"];
    expect(await (await withStreamEnd(server(parts, true).fetch)("http://p.test")).text()).toBe(parts.join(""));
    const failed = new Response("no", { status: 500 });
    expect(await withStreamEnd((async () => failed) as unknown as typeof fetch)("http://p.test")).toBe(failed);
  });
});
