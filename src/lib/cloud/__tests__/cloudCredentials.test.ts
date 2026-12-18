import { describe, expect, it } from "vitest";
import type { Settings } from "@/lib/settings";
import { PROVIDERS, type ProviderId } from "@/lib/models";
import { canShareKey, cloudSupport, isLocalAddress, providerCloudKey, providerKeysForCloud, providerOfCloudKey, sanitizedCloudSettings } from "@/lib/cloud/cloudCredentials";

const settings = {
  anthropic: { apiKey: "sk-ant-1", models: [], enabled: ["claude-sonnet"] },
  openai: { apiKey: "  ", baseUrl: "https://api.openai.com/v1" },
  ollama: { apiKey: "", baseUrl: "http://localhost:11434/v1" },
  custom: { apiKey: "k", baseUrl: "http://192.168.1.20:8000/v1" },
  "claude-code": { apiKey: "" },
  "grok-cli": { apiKey: "" },
} as unknown as Settings;

describe("cloud credentials", () => {
  it("knows what each provider needs in the cloud", () => {
    expect(cloudSupport("anthropic", settings)).toEqual({ ok: true, key: "ANTHROPIC_API_KEY" });
    expect(cloudSupport("claude-code", settings)).toEqual({ ok: true, key: "CLAUDE_CODE_OAUTH_TOKEN" });
    expect(cloudSupport("codex-cli", settings)).toEqual({ ok: true, key: "OPENAI_API_KEY" });
    expect(cloudSupport("grok-cli", settings)).toEqual({ ok: false, reason: "cli" });
  });

  it("leaves out providers the cloud can't reach", () => {
    expect(cloudSupport("ollama", settings)).toEqual({ ok: false, reason: "local" });
    expect(cloudSupport("custom", settings)).toEqual({ ok: false, reason: "local" });
  });

  it("tells the addresses of this computer and its network", () => {
    for (const a of ["http://localhost:1234/v1", "127.0.0.1:8000", "http://10.0.0.5", "http://172.20.1.1/v1", "http://169.254.1.1", "http://100.100.2.3:80", "http://[::1]:8000", "http://[fd00::1]/", "http://servidor:8000", "http://nas.local/v1", "https://llm.home.arpa"]) expect(isLocalAddress(a), a).toBe(true);
    for (const a of ["https://api.openai.com/v1", "http://172.32.0.1", "http://100.200.0.1", "https://10.example.com", "https://localhost.example.com", "http://[2606:4700::1]/", "not an address at all"]) expect(isLocalAddress(a), a).toBe(false);
  });

  it("shares a key only when it means the same on every computer", () => {
    const at = (id: ProviderId, baseUrl?: string) => canShareKey(id, { ...settings, [id]: { apiKey: "k", baseUrl } });
    expect(at("openai", "https://api.openai.com/v1")).toBe(true);
    expect(at("anthropic")).toBe(true);
    expect(at("anthropic", "https://gateway.example.com")).toBe(false);
    expect(at("groq", `${PROVIDERS.groq.defaultBaseUrl}/`)).toBe(true);
    expect(at("groq", "https://proxy.example.com/v1")).toBe(false);
    expect(at("custom", "https://llm.example.com/v1")).toBe(false);
    expect(at("ollama", "https://llm.example.com/v1")).toBe(false);
    expect(at("codex-cli")).toBe(false);
  });

  it("finds each provider by its key's name, and no two share one", () => {
    const ids = (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => providerOfCloudKey(providerCloudKey(id)) === id);
    expect(ids).toContain("openai");
    expect(new Set(ids.map(providerCloudKey)).size).toBe(ids.length);
    for (const key of ["CLAUDE_CODE_OAUTH_TOKEN", "GITHUB_TOKEN", "OLLAMA_API_KEY", "NYXS_API_KEY", "PATH"]) expect(providerOfCloudKey(key)).toBeUndefined();
  });

  it("sends only the chosen keys that exist", () => {
    expect(providerKeysForCloud(settings, ["anthropic", "openai", "custom", "claude-code"])).toEqual([
      { key: "ANTHROPIC_API_KEY", value: "sk-ant-1" },
    ]);
  });

  it("never puts a key in the thread's settings", () => {
    const out = sanitizedCloudSettings(settings) as { providers: Record<string, Record<string, unknown>> };
    expect(JSON.stringify(out)).not.toContain("sk-ant-1");
    expect(out.providers.anthropic).toEqual({ models: [], enabled: ["claude-sonnet"] });
    expect(out.providers.ollama).toBeUndefined();
  });
});
