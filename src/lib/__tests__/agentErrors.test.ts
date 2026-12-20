import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));

const { agentEnded, agentFailed, AgentCliAuthError, agentNoReply, isAgentCliAuthFailure, noUserMessage, signInWith } = await import("@/lib/agentCli");
const { DEEPSEEK_ACP } = await import("@/lib/deepseekCli");
const { OPENCODE_ACP } = await import("@/lib/opencodeCli");
const { getTranslations, LANGUAGES, localizedError } = await import("@/lib/i18n");
const { missingKeyMessage } = await import("@/lib/assistantTurn");
const { MissingKeyError } = await import("@/lib/modelBasics");
const { default: enUS } = await import("@/locales/en-US");

const es = getTranslations("es-ES");
const fr = getTranslations("fr-FR");
const placeholders = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();

describe("the agents' errors", () => {
  it("are said in the user's language, and in English to the agent and the logs", () => {
    const err = agentEnded("Codex CLI", 1, ["one", "boom"]);
    expect(err.message).toBe("Codex CLI ended (code 1): one\nboom");
    expect(err.text(es)).toBe("Codex CLI terminó (código 1): one\nboom");
    expect(localizedError(err)).toBe(err.message);
    expect(agentNoReply("Devin", undefined, "").text(es)).toBe("Devin terminó sin respuesta (código ?)");
    expect(agentFailed("Antigravity CLI", "ERROR: quota").text(es)).toBe("Antigravity CLI falló: ERROR: quota");
    expect(noUserMessage("Devin").text(es)).toContain("Devin");
  });

  it("say how to sign in, with what the CLI said after it", () => {
    const codex = signInWith("Codex CLI", "codex login");
    expect(codex()).toBeInstanceOf(AgentCliAuthError);
    expect(codex().name).toBe("AgentCliAuthError");
    expect(codex().text(es)).toBe("Codex CLI no tiene una sesión iniciada. Inicia sesión con «codex login».");
    expect(codex({ detail: "denied" }).text(fr)).toMatch(/codex login.*\(denied\)$/);
    expect(OPENCODE_ACP.notSignedIn().text(es)).toContain("«opencode auth login»");
    expect(DEEPSEEK_ACP.notSignedIn().text(es)).toBe("DeepSeek Harness no pudo iniciar sesión. Revisa la API key de DeepSeek en Ajustes → Proveedores → DeepSeek Harness.");
    // The chat's line for it, which opens the providers' settings.
    expect(missingKeyMessage(new MissingKeyError("Codex CLI", { detail: codex() }))).toBe(`${codex().text(enUS)} ${enUS.chatUi.fixInSettings}`);
  });

  it("aren't taken for a sign-in problem by their own words", () => {
    for (const err of [agentEnded("Codex CLI", 1, []), agentNoReply("Grok CLI", 1, ""), agentFailed("Codex CLI"), noUserMessage("Codex CLI")]) expect(isAgentCliAuthFailure(err.message), err.message).toBe(false);
  });

  it("keep every placeholder in the ten languages", () => {
    for (const { code } of LANGUAGES) {
      const texts = getTranslations(code).pluginErrors;
      for (const [key, english] of Object.entries(enUS.pluginErrors)) {
        if (key.startsWith("agent")) expect(placeholders(texts[key as keyof typeof texts]), `${code} ${key}`).toEqual(placeholders(english));
      }
    }
  });
});
