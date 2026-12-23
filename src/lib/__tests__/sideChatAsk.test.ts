import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SideTurn } from "@/lib/sideChat";

const fake = vi.hoisted(() => ({ claude: [] as { history: unknown[] }[], api: [] as { messages: unknown[] }[], sees: true, described: 0 }));

vi.mock("@/lib/claudeCode", () => ({ streamClaudeCode: async (o: { history: unknown[] }) => { fake.claude.push(o); } }));
vi.mock("@/lib/models", () => ({
  getModel: (id: string) => ({ id, provider: id === "claude" ? "claude-code" : "openai", apiModel: id }),
  supportsImages: () => fake.sees,
  PROVIDERS: { openai: { kind: "openai" } },
}));
vi.mock("@/lib/agentLoader", async () => {
  const { toModelMessage } = await vi.importActual<typeof import("@/lib/turnInput")>("@/lib/turnInput");
  return {
    loadAgent: async () => ({
      toModelMessage,
      describeAttachedImages: async () => { fake.described++; return new Map([["data:image/png;base64,AA", "un botón cortado"]]); },
      buildModel: () => ({}),
      callModel: (o: { messages: unknown[] }) => { fake.api.push(o); return { textStream: (async function* () { yield "ok"; })() }; },
    }),
  };
});

const { askSideQuestion, sideHistory } = await import("@/lib/sideChat");

const png = (data: string) => ({ mediaType: "image/png", dataUrl: `data:image/png;base64,${data}` });
const turns: SideTurn[] = [{ role: "user", content: "¿qué falla aquí?", images: [png("AA")] }];
const ask = (modelId: string) => askSideQuestion({ modelId, settings: {} as never, context: "[User]: hola", turns, onDelta: () => {} });

beforeEach(() => {
  fake.claude = [];
  fake.api = [];
  fake.sees = true;
  fake.described = 0;
});

describe("a side question with a screenshot", () => {
  it("reaches Claude Code with its picture", async () => {
    await ask("claude");
    expect(fake.claude[0].history).toEqual([{ role: "user", content: expect.stringContaining("¿qué falla aquí?\n[Image 1]"), images: [png("AA")] }]);
  });

  it("reaches an API model with its picture", async () => {
    await ask("gpt");
    expect(fake.api[0].messages).toEqual([
      { role: "user", content: [{ type: "text", text: expect.stringContaining("¿qué falla aquí?") }, { type: "image", image: png("AA").dataUrl, mediaType: "image/png" }] },
    ]);
    expect(fake.described).toBe(0);
  });

  it("reaches a model that can't see pictures as a description", async () => {
    fake.sees = false;
    await ask("text-only");
    expect(fake.api[0].messages).toEqual([{ role: "user", content: expect.stringContaining("un botón cortado") }]);
  });

  it("names every picture in the question it came with, and sends the text of what was attached", () => {
    const { text, images } = sideHistory([
      { role: "user", content: "", images: [png("A"), png("B")] },
      { role: "assistant", content: "Dos botones." },
      { role: "user", content: "¿y esta?", modelText: "¿y esta?\n\nlog", images: [png("C")] },
    ]);
    expect(text).toBe("[Question]: [Image 1] [Image 2]\n\n[Answer]: Dos botones.\n\n[Question]: ¿y esta?\n\nlog\n[Image 3]");
    expect(images).toEqual([png("A"), png("B"), png("C")]);
  });
});
