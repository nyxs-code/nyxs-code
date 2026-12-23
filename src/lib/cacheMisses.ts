import { costFromPrice, type ModelPrice } from "./pricing";

/** Prompt cache misses: text a request sent again at full price although the previous request of
 *  the same chat had already left it in the provider's cache. Counted per model call, for the
 *  models Nyxs runs itself; the agent CLIs look after their own cache. */

/** Why the cache wasn't there. `idle`: too long since the last request. `model`: the chat changed
 *  model, and each has its own cache. `other`: the start of the prompt changed (tools,
 *  instructions, pruned results), or the provider just didn't keep it. */
export const CACHE_MISS_CAUSES = ["idle", "model", "other"] as const;
export type CacheMissCause = (typeof CACHE_MISS_CAUSES)[number];

export interface CacheMissTotals {
  count: number;
  tokens: number;
  /** What they cost over reading them from the cache, at list prices; 0 with no known price. */
  costUsd: number;
}

export type CacheMisses = Partial<Record<CacheMissCause, CacheMissTotals>>;

/** A chat's latest request, kept on its reply: the next one should find all of it cached. On the
 *  reply, a rewound or forked chat compares with the request it really goes on from. */
export interface CacheRequest {
  /** Tokens of its whole prompt. */
  prompt: number;
  /** When its answer began, which is also when it last refreshed the cache. */
  at: number;
  model: string;
  /** The model has reported cache use in this chat. Without it, a request with nothing cached
   *  says nothing: many providers have no cache, or don't tell. */
  cached: boolean;
}

export interface RequestUsage {
  model: string;
  at: number;
  /** The whole prompt, cached parts included. */
  inputTokens: number;
  readTokens: number;
  writeTokens: number;
}

export interface CacheMiss {
  cause: CacheMissCause;
  tokens: number;
  /** The request's tokens at the input price and at the cache-write one: what was missed was
   *  billed as one of the two. */
  uncachedTokens: number;
  writeTokens: number;
}

/** How long Anthropic keeps a cache nobody reads. Others keep it as long or longer. */
export const CACHE_TTL_MS = 5 * 60_000;
/** Providers cache in blocks, so a request always leaves a few tokens of the last one out. */
const NOISE_TOKENS = 1024;
/** A prompt this much smaller than the last one was compacted or cut: it's new text, not text
 *  that should have been cached. */
const SHRUNK_RATIO = 0.9;

/** The request `u` becomes for the one after it. */
export function cacheRequestOf(u: RequestUsage, prev?: CacheRequest): CacheRequest {
  return { prompt: u.inputTokens, at: u.at, model: u.model, cached: u.readTokens + u.writeTokens > 0 || (prev?.model === u.model && prev.cached) };
}

/** What `u` had to pay again for the text `prev` already sent, or null. */
export function cacheMissOf(prev: CacheRequest | undefined, u: RequestUsage): CacheMiss | null {
  if (!prev?.cached || u.inputTokens < prev.prompt * SHRUNK_RATIO) return null;
  const tokens = Math.min(prev.prompt, u.inputTokens) - u.readTokens;
  if (tokens <= NOISE_TOKENS) return null;
  return {
    cause: prev.model !== u.model ? "model" : u.at - prev.at > CACHE_TTL_MS ? "idle" : "other",
    tokens,
    uncachedTokens: Math.max(0, u.inputTokens - u.readTokens - u.writeTokens),
    writeTokens: u.writeTokens,
  };
}

/** What a miss cost over reading the same tokens from the cache. */
export function cacheMissCost(miss: CacheMiss, price: ModelPrice | null): number {
  const paidTokens = miss.uncachedTokens + miss.writeTokens;
  if (!price || paidTokens <= 0) return 0;
  const paid = costFromPrice(price, { inputTokens: paidTokens, outputTokens: 0, cacheWriteTokens: miss.writeTokens });
  const read = costFromPrice(price, { inputTokens: miss.tokens, outputTokens: 0, cacheReadTokens: miss.tokens });
  return Math.max(0, (paid / paidTokens) * miss.tokens - read);
}

/** A turn's misses by cause; undefined when it had none. */
export function totalCacheMisses(misses: CacheMiss[], price: ModelPrice | null): CacheMisses | undefined {
  return misses.reduce<CacheMisses | undefined>(
    (sum, m) => addCacheMisses(sum, { [m.cause]: { count: 1, tokens: m.tokens, costUsd: cacheMissCost(m, price) } }),
    undefined,
  );
}

export function addCacheMisses(a: CacheMisses | undefined, b: CacheMisses | undefined): CacheMisses | undefined {
  if (!a || !b) return a ?? b;
  const out: CacheMisses = { ...a };
  for (const cause of CACHE_MISS_CAUSES) {
    const x = a[cause];
    const y = b[cause];
    if (y) out[cause] = { count: (x?.count ?? 0) + y.count, tokens: (x?.tokens ?? 0) + y.tokens, costUsd: (x?.costUsd ?? 0) + y.costUsd };
  }
  return out;
}

/** The latest request of a chat, from its replies: what its next turn's first one follows. */
export function lastCacheRequest(messages: { usage?: { lastRequest?: CacheRequest } }[]): CacheRequest | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const request = messages[i].usage?.lastRequest;
    if (request) return request;
  }
  return undefined;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Saved misses as they're read back: only well-formed causes. */
export function parseCacheMisses(raw: unknown): CacheMisses | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: CacheMisses = {};
  for (const cause of CACHE_MISS_CAUSES) {
    const m = (raw as Record<string, Partial<CacheMissTotals> | undefined>)[cause];
    if (m && num(m.tokens)) out[cause] = { count: num(m.count), tokens: num(m.tokens), costUsd: num(m.costUsd) };
  }
  return Object.keys(out).length ? out : undefined;
}
