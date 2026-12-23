import { describe, expect, it } from "vitest";
import {
  addCacheMisses,
  CACHE_TTL_MS,
  cacheMissCost,
  cacheMissOf,
  cacheRequestOf,
  lastCacheRequest,
  parseCacheMisses,
  totalCacheMisses,
  type CacheRequest,
  type RequestUsage,
} from "@/lib/cacheMisses";

const prev: CacheRequest = { prompt: 100_000, at: 0, model: "anthropic:opus", cached: true };
const next = (over: Partial<RequestUsage> = {}): RequestUsage => ({ model: "anthropic:opus", at: 1000, inputTokens: 102_000, readTokens: 100_000, writeTokens: 2000, ...over });
const missed = { readTokens: 0, writeTokens: 102_000 };

describe("cacheMissOf", () => {
  it("counts nothing when the last prompt was read from the cache, but for the odd block", () => {
    expect(cacheMissOf(prev, next())).toBeNull();
    expect(cacheMissOf(prev, next({ readTokens: 99_200, writeTokens: 2800 }))).toBeNull();
  });

  it("counts only the text the last request had sent, not what is new", () => {
    expect(cacheMissOf(prev, next(missed))).toMatchObject({ cause: "other", tokens: 100_000 });
    expect(cacheMissOf(prev, next({ readTokens: 20_000, writeTokens: 82_000 }))).toMatchObject({ tokens: 80_000 });
  });

  it("tells a long wait and a model change apart", () => {
    expect(cacheMissOf(prev, next({ ...missed, at: CACHE_TTL_MS + 1 }))?.cause).toBe("idle");
    expect(cacheMissOf(prev, next({ ...missed, at: CACHE_TTL_MS + 1, model: "openai:gpt" }))?.cause).toBe("model");
  });

  it("leaves out a chat's first request, a compacted one and a provider that never reports a cache", () => {
    expect(cacheMissOf(undefined, next(missed))).toBeNull();
    expect(cacheMissOf(prev, next({ inputTokens: 20_000, readTokens: 0, writeTokens: 20_000 }))).toBeNull();
    expect(cacheMissOf({ ...prev, cached: false }, next({ readTokens: 0, writeTokens: 0 }))).toBeNull();
  });

  it("counts a change to a provider without a cache once, not on every request after it", () => {
    const local = next({ model: "custom:local", readTokens: 0, writeTokens: 0 });
    expect(cacheMissOf(prev, local)?.cause).toBe("model");
    expect(cacheMissOf(cacheRequestOf(local, prev), { ...local, inputTokens: 104_000 })).toBeNull();
  });

  it("keeps knowing the model caches after a request that read nothing", () => {
    const cold = next({ readTokens: 0, writeTokens: 0 });
    expect(cacheRequestOf(cold, prev).cached).toBe(true);
  });
});

describe("the cost of a miss", () => {
  const price = { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 };

  it("is what was paid over the cache-read price, at the rate it was billed", () => {
    const miss = (uncachedTokens: number, writeTokens: number) => ({ cause: "idle" as const, tokens: 1_000_000, uncachedTokens, writeTokens });
    expect(cacheMissCost(miss(0, 1_000_000), price)).toBeCloseTo(5 - 0.4);
    expect(cacheMissCost(miss(1_000_000, 0), price)).toBeCloseTo(4 - 0.4);
    expect(cacheMissCost(miss(1_000_000, 1_000_000), price)).toBeCloseTo(4.5 - 0.4);
    expect(cacheMissCost(miss(1_000_000, 0), null)).toBe(0);
  });

  it("adds up by cause", () => {
    const miss = cacheMissOf(prev, next(missed))!;
    expect(totalCacheMisses([], price)).toBeUndefined();
    const turn = totalCacheMisses([miss, miss, { ...miss, cause: "model" }], price);
    expect(turn).toMatchObject({ other: { count: 2, tokens: 200_000 }, model: { count: 1, tokens: 100_000 } });
    expect(turn?.idle).toBeUndefined();
    expect(addCacheMisses(turn, turn)?.other?.count).toBe(4);
    expect(addCacheMisses(undefined, turn)).toBe(turn);
  });
});

describe("what is kept", () => {
  it("goes on from the latest reply that says its request", () => {
    expect(lastCacheRequest([{ usage: { lastRequest: prev } }, { usage: {} }, {}])).toBe(prev);
    expect(lastCacheRequest([{}])).toBeUndefined();
  });

  it("reads back only well-formed causes", () => {
    const idle = { count: 1, tokens: 5000, costUsd: 0.1 };
    expect(parseCacheMisses({ idle, model: { tokens: "x" }, whatever: idle })).toEqual({ idle });
    expect(parseCacheMisses("x")).toBeUndefined();
    expect(parseCacheMisses({})).toBeUndefined();
  });
});
