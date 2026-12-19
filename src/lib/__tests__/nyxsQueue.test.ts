import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withNyxsQueue } from "@/lib/nyxsQueue";

/** A server with room for `room` requests at once, as the Nyxs one: the rest get 429 at once. */
function server(room: number) {
  let running = 0;
  const started: string[] = [];
  const ends = new Map<string, () => void>();
  const state = { tries: 0, started, set room(n: number) { room = n; }, end: (name: string) => ends.get(name)!() };
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    state.tries++;
    const name = String(init?.body);
    if (running >= room) return busy();
    running++;
    started.push(name);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(name));
        ends.set(name, () => { running--; c.close(); });
      },
      cancel() { running--; },
    });
    return new Response(body);
  }) as typeof globalThis.fetch;
  return { state, fetch };
}
const busy = (code = "nyxs_busy") => Response.json({ error: { code, message: "Too many" } }, { status: 429, headers: { "retry-after": "5" } });
const ask = (f: typeof fetch, name: string, signal?: AbortSignal) => f("https://nyxs.test/chat", { method: "POST", body: name, signal });
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("the line for the Nyxs model", () => {
  it("holds what doesn't fit and lets it in, in order, as the others end", async () => {
    const { state, fetch } = server(2);
    const f = withNyxsQueue(fetch);
    const replies = ["a", "b", "c", "d"].map((n) => ask(f, n).then((r) => r.text()));
    await tick();
    expect(state.started).toEqual(["a", "b"]);
    state.end("a");
    await tick();
    expect(state.started).toEqual(["a", "b", "c"]);
    state.end("b");
    await tick();
    expect(state.started).toEqual(["a", "b", "c", "d"]);
    state.end("c");
    state.end("d");
    expect(await Promise.all(replies)).toEqual(["a", "b", "c", "d"]);
  });

  it("waits as long as it takes for room held elsewhere, with one request trying at a time", async () => {
    const { state, fetch } = server(0);
    const onWaiting = vi.fn();
    const f = withNyxsQueue(fetch, onWaiting);
    const a = ask(f, "a");
    const b = ask(f, "b");
    await tick(10 * 60_000);
    expect(state.tries).toBeLessThanOrEqual(2 + 10 * 12);
    expect(onWaiting.mock.calls).toEqual([[true]]);
    state.room = 2;
    await tick(5_000);
    expect(state.started).toEqual(["a", "b"]);
    expect((await a).ok && (await b).ok).toBe(true);
    expect(onWaiting.mock.calls).toEqual([[true], [false]]);
    state.end("a");
    state.end("b");
  });

  it("tries again soon when the server hasn't noticed yet that one ended", async () => {
    const { state, fetch } = server(1);
    const f = withNyxsQueue(fetch);
    const a = await ask(f, "a");
    const b = ask(f, "b");
    await tick();
    state.room = 0;
    state.end("a");
    await a.text();
    await tick();
    state.room = 1;
    await tick(1_000);
    expect(state.started).toEqual(["a", "b"]);
    await b;
    state.end("b");
  });

  it("leaves the line when it's stopped, and the next one goes on", async () => {
    const { state, fetch } = server(0);
    const onWaiting = vi.fn();
    const f = withNyxsQueue(fetch, onWaiting);
    const stops = [new AbortController(), new AbortController()];
    const stopped = stops.map((s, i) => ask(f, `stopped${i}`, s.signal).catch((e: Error) => e.name));
    const last = ask(f, "last");
    await tick();
    stops.forEach((s) => s.abort());
    expect(await Promise.all(stopped)).toEqual(["AbortError", "AbortError"]);
    state.room = 1;
    await tick(5_000);
    expect(state.started).toEqual(["last"]);
    await last;
    expect(onWaiting).toHaveBeenLastCalledWith(false);
    state.end("last");
  });

  it("doesn't hold the line for a request that got in and takes long to answer", async () => {
    let answer = (_: Response) => {};
    let full = true;
    const slow = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (full) return busy();
      return init?.body === "slow" ? new Promise<Response>((r) => { answer = r; }) : new Response("ok");
    });
    const f = withNyxsQueue(slow as unknown as typeof fetch);
    const first = ask(f, "slow");
    const second = ask(f, "quick");
    await tick();
    full = false;
    await tick(15_000);
    expect(await (await second).text()).toBe("ok");
    answer(new Response("late"));
    expect(await (await first).text()).toBe("late");
  });

  it("leaves any other answer as it is", async () => {
    const f = withNyxsQueue((async () => busy("rate_limited")) as unknown as typeof fetch);
    const res = await ask(f, "a");
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("frees the line when the connection fails", async () => {
    let n = 0;
    const f = withNyxsQueue((async () => {
      n++;
      if (n === 1) return busy();
      if (n === 2) throw new TypeError("fetch failed");
      return new Response("ok");
    }) as unknown as typeof fetch);
    const failed = ask(f, "a").catch((e: Error) => e.message);
    await tick(5_000);
    expect(await failed).toBe("fetch failed");
    expect(await (await ask(f, "b")).text()).toBe("ok");
  });
});
