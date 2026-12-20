/** Turns for the transcription service, shared by everything in the editor that uses it. The service takes 30
 *  requests a minute from an account and the dictation counts too: the editor leaves it 6. */

export const PER_MINUTE = 24;
/** At a time, of the 4 an account can have: one is always free for a dictation. */
export const AT_ONCE = 2;
const MINUTE_MS = 60_000;

/** When the last requests started, or will. */
let turns: number[] = [];

export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });

/** Waits for a turn: a few requests go at once, and from there on as many as fit in each minute. */
export async function requestTurn(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const now = Date.now();
  const oldest = turns[turns.length - PER_MINUTE];
  const at = oldest === undefined ? now : Math.max(now, oldest + MINUTE_MS);
  turns = [...turns, at].slice(-PER_MINUTE);
  if (at > now) await pause(at - now, signal);
}

/** Test hook. */
export function resetTurnsForTests(): void {
  turns = [];
}
