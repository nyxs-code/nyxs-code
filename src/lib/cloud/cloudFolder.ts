import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import type { PermissionMode } from "@/lib/configSchema";
import type { EffortLevel } from "@/lib/effort";
import { getTranslations } from "@/lib/i18n";
import { startInCloud, type CloudSendEnv, type CloudSendFailure } from "./cloudSend";
import { failureText } from "./cloudTexts";

// A folder of the account's computer in the cloud (`cloud://…`) only has sessions that run there. Run
// from this PC, one would stop when Nyxs closes, and the computer would fall asleep under it.

/** A session the app starts by itself in such a folder: a scheduled task's, another session's. */
export interface FolderSession {
  title?: string;
  message: string;
  model: string;
  effort?: EffortLevel;
  permissionMode?: PermissionMode;
}

const payloadOf = ({ message, model }: FolderSession): SendPayload => ({ message, files: [], pastedContent: [], model, isThinkingEnabled: false });

const envOf = (env: CloudSendEnv, { title, model, effort, permissionMode }: FolderSession): CloudSendEnv => ({
  ...env,
  effectiveModel: model,
  title,
  ...(effort ? { effort } : {}),
  ...(permissionMode ? { permissionMode } : {}),
});

/** It never falls back to this PC: what the cloud doesn't take is told. */
const NOT_STARTED: CloudSendFailure = { kind: "refused", code: "not_started" };

/** Starts it on screen, as if the user had written it. `scheduled`: for a task's, gets its id before
 *  anything else happens with it; one that can't start leaves nothing in the chat box. */
export async function openFolderSession(ask: FolderSession, workspace: string, env: CloudSendEnv, scheduled?: (id: string) => void): Promise<void> {
  const newId = () => {
    const id = env.newId();
    scheduled?.(id);
    return id;
  };
  if (!(await startInCloud(payloadOf(ask), undefined, workspace, { ...envOf(env, ask), newId, ...(scheduled ? { refill: () => {} } : {}) }))) env.failed(NOT_STARTED);
}

/** Starts it without leaving the session on screen. `refused`: why it couldn't, for the agent that
 *  asked for it. */
export async function startFolderSession(ask: FolderSession, workspace: string, env: CloudSendEnv): Promise<{ id: string } | { refused: string }> {
  const out: { id?: string; failure?: CloudSendFailure } = {};
  const started = await startInCloud(payloadOf(ask), undefined, workspace, {
    ...envOf(env, ask),
    open: (id) => void (out.id = id),
    close: () => {},
    refill: () => {},
    failed: (why) => void (out.failure = why),
  });
  if (started && out.id && !out.failure) return { id: out.id };
  const { title, message, detail } = failureText(out.failure ?? NOT_STARTED, getTranslations("en-US").cloudSessions);
  return { refused: [title, message, detail].filter(Boolean).join(" ") };
}
