// The Nyxs server runs a few requests at once per account and keeps the rest in a line of its own,
// in order of arrival. It can't hold one for long without an answer, so past a while it says
// `429 nyxs_busy` and keeps its place for a moment: the request goes straight back. Only when that
// line is full too does a request wait here, in this app's own: being out of room is never an error.

const BUSY_CODE = "nyxs_busy";
/** Between two tries of the first in line, when the server doesn't say. Another window or computer
 *  of the account may hold the room, so there is nothing to wait on but the server. */
const RETRY_MS = 5_000;
const MAX_RETRY_MS = 30_000;
/** A request of this app that ended just before may take the server a moment to notice. */
const FREED_RETRY_MS = 1_000;
/** With room the answer begins at once, and one the server's line has no place for is turned down
 *  as fast. One still unanswered after this has its place there, and the next needn't wait for it. */
const IN_LINE_MS = 2_000;

interface Place {
  held: boolean;
  leave: () => void;
}

const abortReason = (signal: AbortSignal): unknown => signal.reason ?? new DOMException("The operation was aborted.", "AbortError");

/** One request at a time is at the head of the line, trying; the others wait for its place. */
let headTaken = false;
const line: (() => void)[] = [];
/** Requests of this app that have ended, and what to tell when one more does. */
let freedCount = 0;
let onFreed: (() => void) | null = null;

function takeHead(): Place {
  headTaken = true;
  const place: Place = {
    held: true,
    leave: () => {
      if (!place.held) return;
      place.held = false;
      const next = line.shift();
      if (next) next();
      else headTaken = false;
    },
  };
  return place;
}

/** Waits for the head of the line. `first` goes before the others: it had already got there. */
function reachHead(signal: AbortSignal | undefined, first = false): Promise<Place> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  if (!headTaken) return Promise.resolve(takeHead());
  return new Promise((resolve, reject) => {
    const turn = () => {
      signal?.removeEventListener("abort", giveUp);
      resolve(takeHead());
    };
    const giveUp = () => {
      const i = line.indexOf(turn);
      if (i >= 0) line.splice(i, 1);
      reject(abortReason(signal!));
    };
    if (first) line.unshift(turn);
    else line.push(turn);
    signal?.addEventListener("abort", giveUp, { once: true });
  });
}

function freed(): void {
  freedCount++;
  onFreed?.();
}

/** Until `ms` pass or, with `orFreed`, a request of this app ends. */
function pause(ms: number, signal: AbortSignal | undefined, orFreed: boolean): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const end = (settle: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (onFreed === go) onFreed = null;
      settle();
    };
    const go = () => end(resolve);
    const stop = () => end(() => reject(abortReason(signal!)));
    const timer = setTimeout(go, ms);
    if (orFreed) onFreed = go;
    signal?.addEventListener("abort", stop, { once: true });
  });
}

async function outOfRoom(res: Response): Promise<boolean> {
  if (res.status !== 429) return false;
  const body = (await res.clone().json().catch(() => null)) as { error?: { code?: unknown } } | null;
  return body?.error?.code === BUSY_CODE;
}

function retryAfter(res: Response): number {
  const seconds = Number(res.headers.get("retry-after"));
  return seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_MS) : RETRY_MS;
}

/** The response, telling the line once its body has ended or been dropped: its room is free. */
function tellingWhenDone(res: Response): Response {
  if (!res.body) {
    freed();
    return res;
  }
  const reader = res.body.getReader();
  let told = false;
  const done = () => {
    if (told) return;
    told = true;
    freed();
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        const next = await reader.read();
        if (next.done) {
          done();
          out.close();
        } else out.enqueue(next.value);
      } catch (err) {
        done();
        out.error(err);
      }
    },
    cancel(reason) {
      done();
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** `base`, waiting for room on the server instead of failing. Only the request's own signal ends
 *  the wait. `onWaiting` is told when some request made through here starts to wait, and when none
 *  does any more. */
export function withNyxsQueue(base: typeof fetch, onWaiting?: (waiting: boolean) => void): typeof fetch {
  let waiting = 0;
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const signal = init?.signal ?? undefined;
    let place: Place | undefined;
    let marked = false;
    let seen = freedCount;
    const mark = (on: boolean) => {
      if (marked === on) return;
      marked = on;
      waiting += on ? 1 : -1;
      if (waiting === (on ? 1 : 0)) onWaiting?.(on);
    };
    try {
      // With others in line, going straight to the server could take the room they wait for.
      if (headTaken) {
        mark(true);
        place = await reachHead(signal);
      }
      for (;;) {
        let inLine = false;
        const unanswered = setTimeout(() => {
          inLine = true;
          place?.leave();
          mark(true);
        }, IN_LINE_MS);
        let res: Response;
        try {
          res = await base(input, init);
        } finally {
          clearTimeout(unanswered);
        }
        if (!(await outOfRoom(res))) return tellingWhenDone(res);
        mark(true);
        // Its place there is kept for less than the others of this app could take to let it by.
        if (inLine) {
          await pause(retryAfter(res), signal, false);
          continue;
        }
        if (!place?.held) {
          const queued = headTaken;
          place = await reachHead(signal, !!place);
          // The one before just got in: there may be room for this one too.
          if (queued) continue;
        }
        // One ended since the last try and there's still no room: the server may not know yet.
        const wait = freedCount === seen ? retryAfter(res) : FREED_RETRY_MS;
        seen = freedCount;
        await pause(wait, signal, true);
      }
    } finally {
      place?.leave();
      mark(false);
    }
  }) as typeof fetch;
}
