import { PROVIDERS, type ProviderId } from "@/lib/models";
import type { Settings } from "@/lib/settings";

// Which of the user's providers can run in the Nyxs cloud, under which credential name, and the
// settings a cloud thread gets (docs/proyectos-nube-spec.md, "PUT /secrets").

/** The cloud name of a provider's API key: `<ID>_API_KEY`, the env var the turn gets it in, which
 *  the worker reads as Nyxs's keychain entry (`headless.rs` `secret_env_names`) and most vendors'
 *  own tools read too. */
export const providerCloudKey = (id: ProviderId): string => `${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;

/** What an agent CLI signs in with in the cloud. Claude Code: a long-lived token from `claude
 *  setup-token`, which Nyxs gets on connecting it. Codex: the OpenAI API key. Its ChatGPT sign-in
 *  renews itself, so a copy in the cloud would sign this computer out: the cloud computer has one of
 *  its own (`codexCloud.ts`), which isn't a credential that is sent. */
export const CLI_CLOUD_KEYS = {
  "claude-code": "CLAUDE_CODE_OAUTH_TOKEN",
  "codex-cli": "OPENAI_API_KEY",
} as const satisfies Partial<Record<ProviderId, string>>;
/** The token the worker clones, pushes and opens pull requests with. */
export const GITHUB_CLOUD_KEY = "GITHUB_TOKEN";

export type CloudSupport =
  | { ok: true; key: string }
  | { ok: false; reason: "local" | "cli" };

const LOCAL_IPV4 = /^(127|10|0|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;
const LOCAL_IPV6 = /^\[(::1?\]|f[cd]|fe[89ab])/i;
const LOCAL_NAME = /(^|\.)(localhost|local|lan|home|internal|intranet|home\.arpa)$/i;

/** Whether an address is of this computer or its network, where the cloud doesn't reach. */
export function isLocalAddress(address: string): boolean {
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `http://${address}`).hostname;
  } catch {
    return false;
  }
  if (host.startsWith("[")) return LOCAL_IPV6.test(host);
  if (/^[\d.]+$/.test(host)) return LOCAL_IPV4.test(host);
  // A name with no dot only means something in the network it's used in.
  return LOCAL_NAME.test(host) || !host.includes(".");
}

/** Whether a provider can work in the cloud, and the credential it needs there. A provider on
 *  this computer or its network (Ollama, LM Studio, a local base URL) can't: the cloud container
 *  can't reach it. Nor can the Nyxs model, which takes the user's own session. Agent CLIs other than Claude Code and Codex aren't in the worker image yet. */
export function cloudSupport(id: ProviderId, settings?: Settings): CloudSupport {
  const info = PROVIDERS[id];
  const baseUrl = settings?.[id]?.baseUrl ?? info.defaultBaseUrl ?? "";
  if (id === "nyxs" || info.local || (baseUrl && isLocalAddress(baseUrl))) return { ok: false, reason: "local" };
  if (id in CLI_CLOUD_KEYS) return { ok: true, key: CLI_CLOUD_KEYS[id as keyof typeof CLI_CLOUD_KEYS] };
  if (info.kind === "agent-cli" || info.kind === "claude-code") return { ok: false, reason: "cli" };
  return { ok: true, key: providerCloudKey(id) };
}

const sameAddress = (a: string, b: string) => a.trim().replace(/\/+$/, "") === b.trim().replace(/\/+$/, "");

/** Whether a provider's key means the same on the account's other computers. Not the custom
 *  provider's, nor the key of one whose address was changed here: it belongs to a server the others
 *  don't know, and they would send it to the wrong one. */
export function canShareKey(id: ProviderId, settings: Settings): boolean {
  const info = PROVIDERS[id];
  if (id === "custom" || id in CLI_CLOUD_KEYS || !cloudSupport(id, settings).ok) return false;
  // Their own clients always go to the provider, whatever address is written here (modelClient.ts).
  if (info.kind === "openai" || info.kind === "google") return true;
  const address = settings[id]?.baseUrl?.trim();
  return !address || (!!info.defaultBaseUrl && sameAddress(address, info.defaultBaseUrl));
}

let providersByKey: Map<string, ProviderId> | null = null;

/** The provider whose API key goes by this name in the cloud. */
export function providerOfCloudKey(key: string): ProviderId | undefined {
  // Made when first asked: settings.ts brings this module in while models.ts may still be loading.
  providersByKey ??= new Map(
    (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => cloudSupport(id).ok && !(id in CLI_CLOUD_KEYS)).map((id) => [providerCloudKey(id), id]),
  );
  return providersByKey.get(key);
}

/** The provider API keys on this computer that can go to the cloud, for the providers the user
 *  chose to sync. The Claude Code token and the GitHub token aren't here: the user pastes them. */
export function providerKeysForCloud(settings: Settings, chosen: Iterable<ProviderId>): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const id of chosen) {
    const value = settings[id]?.apiKey?.trim();
    const support = cloudSupport(id, settings);
    if (!value || !support.ok || support.key !== providerCloudKey(id)) continue;
    out.push({ key: support.key, value });
  }
  return out;
}

/** The user's provider settings without any key and without the providers the cloud can't
 *  reach: base URLs, models, enabled models and context windows. */
export function sanitizedCloudSettings(settings: Settings): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const id of Object.keys(settings) as ProviderId[]) {
    if (!PROVIDERS[id] || !cloudSupport(id, settings).ok) continue;
    const { apiKey: _key, ...rest } = settings[id];
    out[id] = rest;
  }
  return { providers: out };
}
