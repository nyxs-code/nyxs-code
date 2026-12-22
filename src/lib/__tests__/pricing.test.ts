import { describe, it, expect } from "vitest";
import { estimateCostUsd, modelPricing, hasPricing, formatUsd } from "@/lib/pricing";

describe("estimateCostUsd", () => {
  it("prices Opus 4.8 input/output per 1M", () => {
    expect(estimateCostUsd("claude-opus-4-8", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(5);
    expect(estimateCostUsd("claude-opus-4-8", { inputTokens: 0, outputTokens: 1_000_000 })).toBeCloseTo(25);
    expect(estimateCostUsd("claude-opus-4-8", { inputTokens: 500_000, outputTokens: 200_000 })).toBeCloseTo(
      5 * 0.5 + 25 * 0.2,
    );
  });

  it("prices Sonnet 4", () => {
    expect(estimateCostUsd("claude-sonnet-4-6", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(18);
  });

  it("prices each Claude version as Anthropic lists it, and a newer one as the current", () => {
    const listed: Record<string, [number, number]> = {
      "claude-opus-5-6": [4, 20],
      "claude-opus-5-5": [4, 20],
      "claude-opus-6": [4, 20],
      "claude-opus-5": [5, 25],
      "anthropic/claude-opus-4.8": [5, 25],
      "claude-opus-4-5-20251101": [5, 25],
      "claude-opus-4-1-20250805": [15, 75],
      "claude-opus-4-20250514": [15, 75],
      "claude-sonnet-5-6": [2, 10],
      "claude-sonnet-5": [2, 10],
      "claude-sonnet-4-5": [3, 15],
      "claude-3-7-sonnet-20250219": [3, 15],
      "claude-haiku-5-5": [0.1, 0.5],
      "claude-haiku-4-5-20251001": [1, 5],
      "claude-fable-5-2": [8, 40],
      "claude-fable-5-1": [10, 50],
      "claude-fable-5": [10, 50],
      "claude-3-opus-20240229": [15, 75],
    };
    for (const [id, [input, output]] of Object.entries(listed)) expect(modelPricing(id), id).toMatchObject({ input, output });
  });

  it("discounts cached-read tokens and removes them from full-price input", () => {
    const cost = estimateCostUsd("claude-opus-4-8", {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 800_000,
    });
    expect(cost).toBeCloseTo((200_000 * 5 + 800_000 * 0.5) / 1e6);
  });

  it("matches the most specific pattern first", () => {
    expect(estimateCostUsd("gpt-4o-mini", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(0.15);
    expect(estimateCostUsd("gpt-4o", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(2.5);
    expect(estimateCostUsd("gpt-4.1-nano", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(0.1);
    expect(estimateCostUsd("gpt-4.1-mini", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(0.4);
    expect(estimateCostUsd("gpt-4.1", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(2);
    expect(estimateCostUsd("gemini-2.5-flash", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(0.3);
    expect(estimateCostUsd("gemini-2.0-flash", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(0.1);
  });

  it("returns 0 for unknown models", () => {
    expect(estimateCostUsd("some-random-model", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(0);
    expect(hasPricing("some-random-model")).toBe(false);
    expect(hasPricing("claude-opus-4-8")).toBe(true);
    expect(modelPricing("claude-sonnet-4-6")).not.toBeNull();
  });
});

describe("formatUsd", () => {
  it("formats across magnitudes without scientific notation", () => {
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.0042)).toBe("$0.0042");
    expect(formatUsd(0.27)).toBe("$0.270");
    expect(formatUsd(12.5)).toBe("$12.50");
    expect(formatUsd(1340)).toBe("$1,340");
  });
});
