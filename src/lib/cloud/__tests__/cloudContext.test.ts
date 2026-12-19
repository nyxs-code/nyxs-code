import { describe, expect, it } from "vitest";
import { contextNow, shownContext } from "@/lib/cloud/cloudContext";
import type { SessionContext } from "@/lib/cloud/sessionEvents";

const context: SessionContext = {
  model: "claude-code:opus",
  tokens: 30_000,
  compactWindow: null,
  details: {
    categories: [
      { id: "system-tools", name: "System tools", tokens: 20_000, kind: "used" },
      { id: "messages", name: "Messages", tokens: 10_000, kind: "used" },
      { id: "autocompact-buffer", name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
    ],
    totalTokens: 30_000,
    maxTokens: 1_000_000,
    compactSource: "model-default",
  },
};
const messages = (c: ReturnType<typeof contextNow>) => c.categories.find((x) => x.id === "messages")?.tokens;

describe("the measurement brought to now", () => {
  it("what came after is conversation", () => {
    const now = contextNow(context, 45_000);
    expect([now.totalTokens, messages(now), now.categories[0].tokens]).toEqual([45_000, 25_000, 20_000]);
    expect(contextNow(context, 30_000)).toBe(context.details);
    // No count yet: it isn't an empty conversation.
    expect(contextNow(context, 0)).toBe(context.details);
  });

  it("compacted, the conversation is never less than nothing", () => {
    expect(messages(contextNow(context, 24_000))).toBe(4_000);
    const less = contextNow(context, 5_000);
    expect([less.totalTokens, messages(less)]).toEqual([20_000, 0]);
  });

  it("a first message has its own slice", () => {
    const empty = { ...context, tokens: 20_000, details: { ...context.details, categories: context.details.categories.slice(0, 1), totalTokens: 20_000 } };
    expect(messages(contextNow(empty, 21_000))).toBe(1_000);
  });
});

describe("what the panel shows", () => {
  const view = { context, contextTokens: 30_000 };
  it("only of the model in the box", () => {
    expect(shownContext(view, "claude-code:opus", null)).toBe(context.details);
    expect(shownContext(view, "claude-code:haiku", null)).toBeNull();
    expect(shownContext(undefined, "claude-code:opus", null)).toBeNull();
  });

  it("says that another size to compact at comes with the next message, where there is one to choose", () => {
    expect(shownContext(view, "claude-code:opus", 400_000)?.windowChanged).toBe(true);
    const { compactSource: _none, ...details } = context.details;
    expect(shownContext({ ...view, context: { ...context, details } }, "claude-code:opus", 400_000)?.windowChanged).toBeUndefined();
  });
});
