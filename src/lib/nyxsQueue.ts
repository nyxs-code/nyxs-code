// The Nyxs server runs a few requests at once per account and turns the rest down with
// `429 nyxs_busy`. Every chat and sub-agent of the app shares that room, so a request without any
// waits here, in order of arrival, until one gets in: being out of room is never an error.

const BUSY_CODE = "nyxs_busy";
/** Between two tries of the first in line, when the server doesn't say. Another window or computer
 *  of the account may hold the room, so there is nothing to wait on but the server. */
const RETRY_MS = 5_000;
const MAX_RETRY_MS = 30_000;
/** A request of this app that ended just before may take the server a moment to notice. */
const FREED_RETRY_MS = 1_000;
/** The server turns a request down within seconds. One still unanswered after this is in, and the
 *  next in line needn't wait for its answer. */
const ADMITTED_MS = 10_000;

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

/** Until `ms` pass or a request of this app ends. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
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
    onFreed = go;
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
        const admitted = place && setTimeout(() => {
          place?.leave();
          mark(false);
        }, ADMITTED_MS);
        let res: Response;
        try {
          res = await base(input, init);
        } finally {
          clearTimeout(admitted);
        }
        if (!(await outOfRoom(res))) return tellingWhenDone(res);
        mark(true);
        if (!place?.held) {
          const queued = headTaken;
          place = await reachHead(signal, !!place);
          // The one before just got in: there may be room for this one too.
          if (queued) continue;
        }
        // One ended since the last try and there's still no room: the server may not know yet.
        const wait = freedCount === seen ? retryAfter(res) : FREED_RETRY_MS;
        seen = freedCount;
        await pause(wait, signal);
      }
    } finally {
      place?.leave();
      mark(false);
    }
  }) as typeof fetch;
}
