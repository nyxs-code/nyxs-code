import { invoke } from "@/lib/ipc";
import { answerOf } from "./cloudApi";
import { CLI_CLOUD_KEYS, GITHUB_CLOUD_KEY } from "./cloudCredentials";

// The account's tokens that stay in Rust (src-tauri/src/cloud_keys.rs): the one of the GitHub
// connector and Claude Code's long-lived one. The sync works with them as with the providers' keys,
// but by their digest: their values never come here.

export const CLAUDE_CLOUD_KEY = CLI_CLOUD_KEYS["claude-code"];
export const KEPT_KEYS = [GITHUB_CLOUD_KEY, CLAUDE_CLOUD_KEY] as const;
export type KeptKey = (typeof KEPT_KEYS)[number];
export const isKept = (key: string): key is KeptKey => (KEPT_KEYS as readonly string[]).includes(key);

export interface KeptHere {
  /** Empty when this computer has none to share. */
  digest: string;
  /** It has one that renews itself, and a copy of it would stop one of the two. */
  renews: boolean;
  /** GitHub's: the connector that holds it. */
  connector?: string;
}

// The connectors aren't needed to open the app.
const github = () => import("@/lib/githubAuth");

export async function keptHere(uid: string, key: KeptKey): Promise<KeptHere> {
  const connector = key === GITHUB_CLOUD_KEY ? (await github()).githubServer()?.id : undefined;
  if (key === GITHUB_CLOUD_KEY && !connector) return { digest: "", renews: false };
  return keptIn(uid, key, connector);
}

async function keptIn(uid: string, key: KeptKey, connector?: string): Promise<KeptHere> {
  const out = await invoke<{ digest: string | null; renews: boolean }>("cloud_key_here", { account: uid, key, connector: connector ?? null });
  return { digest: out?.digest ?? "", renews: out?.renews === true, ...(connector ? { connector } : {}) };
}

/** `PUT /secrets` with this computer's token. `pass`: the one it acts with, if it has a place in the
 *  account. */
export async function sendKept<T>(uid: string, key: KeptKey, change: { changedAt: string; devices?: boolean }, pass?: string): Promise<{ answer: T; digest: string }> {
  const { connector } = await keptHere(uid, key);
  const out = await invoke<{ status: number; date: string | null; body: string; digest: string }>("cloud_key_send", {
    account: uid,
    key,
    connector: connector ?? null,
    change: { ...change, pass: pass ?? null },
  });
  return { answer: answerOf<T>(out.status, out.body, out.date), digest: out.digest };
}

/** Whether a token that arrives may be put here: not over a GitHub connector the user turned off. */
export async function canTakeKept(key: KeptKey): Promise<boolean> {
  return key !== GITHUB_CLOUD_KEY || !(await github()).githubTurnedOff();
}

/** Puts here the token another computer shared. Answers the connector that has it, if any. */
export async function takeKept(uid: string, key: KeptKey, device: string, sealed: string): Promise<string | undefined> {
  const take = async (connector: string | null) => void (await invoke("cloud_key_take", { account: uid, device, sealed, key, connector }));
  if (key === GITHUB_CLOUD_KEY) return (await github()).adoptGithub(take);
  await take(null);
  return undefined;
}

/** Deletes the token from this computer if it's still the one of `digest`. */
export async function dropKept(uid: string, key: KeptKey, digest: string, connector?: string): Promise<void> {
  if (key === GITHUB_CLOUD_KEY && !connector) return;
  if ((await keptIn(uid, key, connector)).digest !== digest) return;
  if (connector) (await github()).forgetGithub(connector);
  else await invoke("cloud_key_forget_claude", { account: uid });
}

export type ClaudeConnect = { outcome: "connected" | "cancelled" | "notInstalled" } | { outcome: "failed"; detail: string };

/** Signs in to Claude Code in the browser for a long-lived token, which stays on this computer. */
export const connectClaude = (uid: string): Promise<ClaudeConnect> => invoke<ClaudeConnect>("claude_code_setup_token", { account: uid });

export const cancelClaudeConnect = (): void => void invoke("claude_code_setup_token_cancel").catch(() => undefined);

/** Keeps on this computer a token the user pasted, as connecting does. */
export const keepClaude = (uid: string, token: string): Promise<void> => invoke("cloud_key_keep_claude", { account: uid, token });

export const forgetClaude = (uid: string): Promise<void> => invoke("cloud_key_forget_claude", { account: uid });
