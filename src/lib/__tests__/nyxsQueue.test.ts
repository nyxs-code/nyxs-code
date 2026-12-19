import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withNyxsQueue } from "@/lib/nyxsQueue";

/** One with room for one request and a line for the rest, as the Nyxs one: each waits up to 75 s
 *  with no answer, gets 429, and finds its place if it's back within 30 s. */
function serverWithLine() {
  let running = 0;
  const line: { name: string; arrived: number; enter: () => void }[] = [];
  const kept = new Map<string, { arrived: number; until: number }>();
  const started: string[] = [];
  const ends = new Map<string, () => void>();
  const advance = () => {
    if (running || !line.length) return;
    running++;
    line.shift()!.enter();
  };
  const fetch = ((_url: unknown, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const name = String(init?.body);
      const back = kept.get(name);
      kept.delete(name);
      const arrived = back && back.until > Date.now() ? back.arrived : Date.now();
      const leave = () => {
        clearTimeout(late);
        const i = line.indexOf(me);
        if (i >= 0) line.splice(i, 1);
      };
      const me = {
        name,
        arrived,
        enter: () => {
          leave();
          started.push(name);
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              ends.set(name, () => { running--; c.close(); advance(); });
            },
          });
          resolve(new Response(body));
        },
      };
      const late = setTimeout(() => {
        leave();
        kept.set(name, { arrived, until: Date.now() + 30_000 });
        resolve(Response.json({ error: { code: "nyxs_busy", message: "Busy" } }, { status: 429, headers: { "retry-after": "1" } }));
      }, 75_000);
      init?.signal?.addEventListener("abort", () => { leave(); reject(new DOMException("Aborted", "AbortError")); });
      line.push(me);
      line.sort((a, b) => a.arrived - b.arrived);
      advance();
    })) as typeof globalThis.fetch;
  return { started, fetch, end: (name: string) => ends.get(name)!(), waiting: () => line.map((w) => w.name) };
}

/** A server with room for `room` requests at once and no line: the rest get 429 at once. */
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

  it("says it waits soon after the server takes it into its line, and until it gets in", async () => {
    const s = serverWithLine();
    const onWaiting = vi.fn();
    const f = withNyxsQueue(s.fetch, onWaiting);
    await ask(f, "a");
    const b = ask(f, "b");
    await tick(1_900);
    expect(onWaiting).not.toHaveBeenCalled();
    await tick(200);
    expect(onWaiting.mock.calls).toEqual([[true]]);
    // Told to come back, it goes on waiting as far as the chat knows.
    await tick(200_000);
    expect(onWaiting.mock.calls).toEqual([[true]]);
    s.end("a");
    await tick(1_000);
    expect((await b).ok).toBe(true);
    expect(onWaiting.mock.calls).toEqual([[true], [false]]);
  });

  it("goes straight back to the server's line, however many of the app's are in it", async () => {
    const s = serverWithLine();
    const f = withNyxsQueue(s.fetch);
    await ask(f, "first");
    const names = Array.from({ length: 12 }, (_, i) => `r${i}`);
    const all: Promise<Response>[] = [];
    for (const n of names) {
      all.push(ask(f, n));
      await tick(100);
    }
    expect(s.waiting()).toEqual(names);
    // Each was sent back twice at least, and none lost its place to another.
    await tick(170_000);
    expect(s.waiting()).toEqual(names);
    for (const n of ["first", ...names]) {
      s.end(n);
      await tick(10);
    }
    expect(s.started).toEqual(["first", ...names]);
    await Promise.all(all);
  });

  it("leaves the server's line when it's stopped, also between two tries", async () => {
    const s = serverWithLine();
    const onWaiting = vi.fn();
    const f = withNyxsQueue(s.fetch, onWaiting);
    await ask(f, "a");
    for (const ms of [5_000, 75_500]) {
      const stop = new AbortController();
      const b = ask(f, "b", stop.signal).catch((e: Error) => e.name);
      await tick(ms);
      stop.abort();
      expect(await b).toBe("AbortError");
      expect(s.waiting()).toEqual([]);
      expect(onWaiting).toHaveBeenLastCalledWith(false);
    }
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
