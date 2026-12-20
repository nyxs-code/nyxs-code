import { afterEach, describe, expect, it, vi } from "vitest";
import { getTranslations, LANGUAGES, LANG_KEY } from "@/lib/i18n";
import { addDevServerPrompt, applyPlanPrompt, startDevServerPrompt } from "@/lib/prompts/appActions";
import { buildSystemPromptCacheBlocks } from "@/lib/systemPrompt";

describe("the plan in the prompts", () => {
  it("sends the chat's plan with Apply plan, the chat still showing the short label", () => {
    const [message, shown] = applyPlanPrompt("1. Add the button\n2. Wire it");
    expect(message).toContain("1. Add the button\n2. Wire it");
    expect(message).not.toContain("plan.md");
    expect(shown).toBe("Apply plan");
  });

  it("points at the plan in the conversation when the chat kept none", () => {
    const [message] = applyPlanPrompt(undefined);
    expect(message).not.toContain("plan.md");
    expect(message).toMatch(/plan mode/);
  });

  it("doesn't tell the model in plan mode that its plan is saved to plan.md", () => {
    // Plan mode is a volatile section: it may go with the blocks or the reminders.
    const prompt = JSON.stringify(buildSystemPromptCacheBlocks({ workspace: "/ws", planMode: true }));
    expect(prompt).toContain("WritePlan");
    expect(prompt).not.toContain("plan.md");
  });
});

describe("the buttons that ask the agent for a dev server", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ask in the app's language, which is the one the agent answers in", () => {
    for (const { code } of LANGUAGES) {
      vi.stubGlobal("localStorage", { getItem: (k: string) => (k === LANG_KEY ? code : null) });
      const t = getTranslations(code).chatUi;
      const [add, addShown] = addDevServerPrompt();
      expect(add, code).toContain("`.claude/launch.json`");
      expect(add, code).toContain('"runtimeExecutable"');
      expect(add, code).not.toContain("{shape}");
      expect(addShown).toBe(t.addDevServerShown);
      const [start, startShown] = startDevServerPrompt();
      expect(start, code).toContain("run_in_background");
      expect(startShown).toBe(t.startDevServerShown);
    }
  });
});
