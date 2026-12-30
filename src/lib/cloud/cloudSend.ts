import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import { releasePreviews } from "@/lib/attachmentPreviews";
import { claudeCodeCompactWindow } from "@/lib/claudeCodeCompactWindow";
import type { CommandDef } from "@/lib/commands";
import { matchCommand, resolveCommandContent } from "@/lib/commands";
import type { PermissionMode } from "@/lib/configSchema";
import type { EffortLevel } from "@/lib/effort";
import { withPasted } from "@/lib/fileAttachments";
import { isSessionEnded } from "@/lib/auth";
import { getLanguage } from "@/lib/i18n";
import { runGit } from "@/lib/gitErrors";
import { invoke } from "@/lib/ipc";
import { getModel, type ModelInfo, type ProviderId } from "@/lib/models";
import { withElementShots, withPickedElements } from "@/lib/pickedElement";
import { isCloudPath, parseRemote } from "@/lib/remote";
import type { Settings } from "@/lib/settings";
import { chosenFolder } from "@/lib/scratch";
import { getPerSourceSnapshot } from "@/lib/settingsRuntime";
import { BUILTIN_COMMANDS, parseBuiltinCommand, withLanguageNote } from "@/lib/slashCommand";
import { clampTitle } from "@/lib/titles";
import { cloudSessions, isCloudSession } from "./cloudAccount";
import { CloudError } from "./cloudApi";
import { cloudSupport, sanitizedCloudSettings } from "./cloudCredentials";
import { cloudFileOf, type StartRepos } from "./cloudSessions";
import { cloudHasGithub } from "./keySync";
import { isGithub, repoIsPublic } from "./repoAccess";
import type { CloudFile, CloudMessage, CloudModel, CloudRepo } from "./cloudSessionsApi";
import { isCarrying, nextAddedStarts, nextCloudStart, nextInCloud, setCarrying, type CloudStart } from "./cloudPlace";

// What the chat box sends, when it is for a session in the cloud: a new one, or the one on screen.
// The message goes as the user wrote it: the computer there has the same Nyxs, which expands its
// commands, and reads its attachments as this one would.

/** The server's limits for a message's files. */
const MAX_FILES = 10;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** And for a session's settings, with room to spare. */
const MAX_SETTINGS = 200 * 1024;

/** The `/` commands that are the app's own, and don't need the conversation to be here. */
const APP_COMMANDS = new Set(["help", "shortcuts", "new", "model", "settings", "doctor", "diff", "terminal", "files", "preview"]);
export const isCloudCommand = (name: string) => APP_COMMANDS.has(name) || !BUILTIN_COMMANDS.some((c) => c.name === name);

/** The repository is private, and the cloud has no way into the user's GitHub. */
export const lacksGithub = async (url: string): Promise<boolean> => isGithub(url) && cloudHasGithub() === false && (await repoIsPublic(url)) === false;

/** Why a message didn't go. */
export type CloudSendFailure =
  | { kind: "refused"; code: string; limit?: number }
  | { kind: "carry"; message: string; url: string }
  | { kind: "command"; name: string }
  | { kind: "model"; provider: ProviderId };

export interface CloudSendEnv {
  settings: Settings;
  effectiveModel: string;
  permissionMode: PermissionMode;
  effort: EffortLevel;
  fileCommands: CommandDef[];
  /** An id no other session has. */
  newId: () => string;
  /** Shows the session, which is just being made. */
  open: (id: string) => void;
  /** It wasn't made after all. */
  close: (id: string) => void;
  /** The message goes back to the box it was written in: a session's, or the new session's. */
  refill: (payload: SendPayload, chatId: string | null) => void;
  failed: (why: CloudSendFailure) => void;
  /** Asks whether the user's commits can take these files, which may hold keys, to the repository. */
  allowKeys: (files: string[], url: string) => Promise<boolean>;
  /** For a session that comes with its name. The others take it from their message. */
  title?: string;
}

const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

function modelOf(id: string, env: CloudSendEnv): CloudModel | null {
  const model = getModel(id, env.settings) ?? getModel(env.effectiveModel, env.settings);
  return model ? { id: model.id, provider: model.provider } : null;
}

/** Commands of the user's own folder, which the computer there doesn't have, go already expanded;
 *  the project's are in its repository. */
function ownCommand(text: string, commands: CommandDef[]): string | null {
  const matched = matchCommand(text, commands);
  return matched && matched.cmd.source !== "project" ? withLanguageNote(resolveCommandContent(matched.cmd, matched.args)) : null;
}

/** The message as the server takes it. Throws a `CloudError` for what it would refuse. */
export async function cloudMessage(payload: SendPayload, shown: string | undefined, env: CloudSendEnv): Promise<CloudMessage | null> {
  const typed = (shown?.startsWith("/") ? shown : payload.message).trim();
  const pasted = payload.pastedContent.map((p) => p.content);
  const elements = payload.elements ?? [];
  const text = withPickedElements(withPasted(ownCommand(typed, env.fileCommands) ?? typed, pasted), elements).trim();
  const shots = withElementShots(undefined, elements) ?? [];
  const files: CloudFile[] = shots.map((s) => ({ id: uid(), name: s.name ?? "element.png", type: s.mediaType, data: s.dataUrl.slice(s.dataUrl.indexOf(",") + 1) }));
  const size = payload.files.reduce((sum, f) => sum + f.file.size, 0) + files.reduce((sum, f) => sum + (f.data.length * 3) / 4, 0);
  if (payload.files.length + files.length > MAX_FILES || size > MAX_FILE_BYTES) throw new CloudError("Too many files.", 400, "files_too_large");
  for (const f of payload.files) files.push(await cloudFileOf(f.file, uid()));
  if (!text && !files.length) return null;
  const model = modelOf(payload.model, env);
  const compactWindow = claudeCodeCompactWindow(getPerSourceSnapshot().user);
  return {
    id: uid(),
    text,
    ...(files.length ? { files } : {}),
    ...(model ? { model } : {}),
    effort: env.effort,
    mode: env.permissionMode === "plan" ? "plan" : "auto",
    ...(compactWindow === null ? {} : { compactWindow }),
  };
}

/** A provider's models there: the ones the user picks from. A list of hundreds would not fit. */
function slimProvider(config: Record<string, unknown>, wanted: string): Record<string, unknown> {
  const { models, enabled } = config as { models?: ModelInfo[]; enabled?: string[] };
  if (!models) return config;
  const keep = new Set([...(enabled ?? []), wanted]);
  return { ...config, models: models.filter((m) => keep.has(m.id)) };
}

/** What a session is made with: the user's providers without keys, and the settings that change how
 *  its turns go. Nothing else of their settings leaves this PC: they can hold anything. */
export async function cloudSessionSettings(env: Pick<CloudSendEnv, "settings" | "permissionMode">, model: CloudModel | null, workspace: string | null): Promise<Record<string, unknown>> {
  const { providers } = sanitizedCloudSettings(env.settings) as { providers: Record<string, Record<string, unknown>> };
  const slim = Object.fromEntries(Object.entries(providers).map(([id, config]) => [id, slimProvider(config, model?.id ?? "")]));
  const user = getPerSourceSnapshot().user ?? {};
  const { deny, ask } = user.permissions ?? {};
  const compactWindow = claudeCodeCompactWindow(user);
  // The user's own name, not the one a computer has: that one may be asleep.
  const [name, email] = await Promise.all(
    ["user.name", "user.email"].map((key) =>
      runGit(workspace && !isCloudPath(workspace) ? workspace : "", ["config", "--get", key], 5000).then(
        (r) => (r.code === 0 ? r.stdout.trim() : ""),
        () => "",
      ),
    ),
  );
  const out = {
    providers: slim,
    nyxs: {
      ...(deny || ask ? { permissions: { ...(deny ? { deny } : {}), ...(ask ? { ask } : {}) } } : {}),
      ...(user.outputStyle ? { outputStyle: user.outputStyle } : {}),
      ...(compactWindow === null ? {} : { claudeCodeCompactWindow: compactWindow }),
    },
    permissionMode: env.permissionMode === "plan" ? "plan" : "auto",
    language: getLanguage(),
    ...(model ? { model: model.id } : {}),
    ...(name || email ? { git: { name, email } } : {}),
  };
  if (JSON.stringify(out).length <= MAX_SETTINGS || !model) return out;
  return { ...out, providers: { [model.provider]: slim[model.provider] ?? {} } };
}

/** `nyxs/wip-<topic>-<id>`: where the user's changes go. */
export function wipBranch(title: string, id: string): string {
  const topic = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return `nyxs/wip-${topic || "session"}-${id}`;
}

/** The branch the session starts from, with the user's changes pushed to it when they asked. */
async function startRepo(workspace: string | null, start: CloudStart, carry: { branch: string; allowed: string[] } | null, title: string): Promise<CloudRepo> {
  const { url } = start;
  // One this PC doesn't have: from its default branch.
  if (!workspace) return { url };
  if (carry) {
    try {
      await invoke("cloud_repo_carry", { workspace, ...carry, message: `WIP: ${title}` });
    } catch (e) {
      throw new CarryError(e instanceof Error ? e.message : String(e), url);
    }
    return { url, branch: carry.branch };
  }
  return repoThere(workspace, start);
}

/** A repository of the session that is about to start. */
interface Starting {
  /** This PC's folder of it. */
  workspace: string | null;
  start: CloudStart;
  /** Its changes go along, in `branch` once it has a name. */
  carry: boolean;
  allowed: string[];
  branch?: string;
}

/** Where each one starts, the one the session works in (`main`) first. If one can't go, the branches
 *  that did are taken back. */
async function startRepos(main: Starting | null, more: Starting[], title: string): Promise<StartRepos> {
  const gone: Starting[] = [];
  const repos: CloudRepo[] = [];
  try {
    for (const one of main ? [main, ...more] : more) {
      repos.push(await startRepo(one.workspace, one.start, one.branch ? { branch: one.branch, allowed: one.allowed } : null, title));
      gone.push(one);
    }
  } catch (e) {
    uncarry(gone);
    throw e;
  }
  const others = main ? repos.slice(1) : repos;
  return { ...(main ? { repo: repos[0] } : {}), ...(others.length ? { repos: others } : {}) };
}

function uncarry(repos: Starting[]): void {
  for (const { workspace, branch } of repos) if (branch) void invoke("cloud_repo_uncarry", { workspace, branch }).catch(() => undefined);
}

/** The files that may hold keys in the commits of the folder that aren't pushed: taking its changes
 *  along would push them. */
export const unsentKeys = (workspace: string) => invoke<string[]>("cloud_repo_unsent_secrets", { workspace });

/** The repository with the branch, unless it isn't there any more: one merged and deleted since the
 *  last fetch. */
export async function repoThere(workspace: string, { url, branch }: Pick<CloudStart, "url" | "branch">): Promise<CloudRepo> {
  const there = branch && (await invoke<boolean>("cloud_repo_has_branch", { workspace, branch }).catch(() => true));
  return { url, ...(there ? { branch } : {}) };
}

class CarryError extends Error {
  readonly url: string;
  constructor(message: string, url: string) {
    super(message);
    this.url = url;
  }
}

function failureOf(e: unknown): CloudSendFailure {
  if (e instanceof CarryError) return { kind: "carry", message: e.message, url: e.url };
  if (e instanceof CloudError) return { kind: "refused", code: e.code ?? String(e.status), limit: e.limit };
  return { kind: "refused", code: e instanceof Error ? e.message : String(e) };
}

/** Takes a message for the session in the cloud `chatId`. False when it is a local one. */
export async function sendToCloudSession(payload: SendPayload, shown: string | undefined, chatId: string | null, env: CloudSendEnv): Promise<boolean> {
  if (!isCloudSession(chatId)) return false;
  const command = shown ? null : parseBuiltinCommand(payload.message.trim());
  if (command) {
    if (isCloudCommand(command.name)) return false;
    env.failed({ kind: "command", name: command.name });
    env.refill(payload, chatId);
    return true;
  }
  try {
    const message = await cloudMessage(payload, shown, env);
    if (!message) return true;
    const sent = cloudSessions().send(chatId!, message);
    releasePreviews(payload.files);
    await sent;
  } catch (e) {
    env.failed(failureOf(e));
    // One that was deleted, or never made, has no box to go back to.
    env.refill(payload, cloudSessions().exists(chatId!) ? chatId : null);
  }
  return true;
}

/** Whether a `/` command without a session can't be where new ones work, and says so: a goal starts
 *  one, and in a folder of the cloud's computer none of the ones that need a conversation here can
 *  do anything. The others are the app's, and open what they open anywhere. */
export async function refusedInCloud(command: string, workspace: string | null, env: CloudSendEnv): Promise<boolean> {
  const refused = isCloudPath(workspace) ? !isCloudCommand(command) : command === "goal" && nextInCloud(workspace, cloudSessions().getList().access === "yes");
  if (refused) env.failed({ kind: "command", name: command });
  return refused;
}

/** Starts a session in the cloud with the message, when that is where new ones work. False when it
 *  isn't, which for a folder of the cloud's computer is never: there it starts, or it says why not. */
export async function startInCloud(payload: SendPayload, shown: string | undefined, open: string | null, env: CloudSendEnv): Promise<boolean> {
  const sessions = cloudSessions();
  const workspace = chosenFolder(open);
  const folder = isCloudPath(workspace) ? (parseRemote(workspace!)?.path ?? "/") : null;
  if (!folder && !nextInCloud(workspace, sessions.getList().access === "yes")) return false;
  const start = folder ? undefined : await nextCloudStart(workspace);
  const refuse = (why: CloudSendFailure) => {
    env.failed(why);
    env.refill(payload, null);
    return true;
  };
  // The chat box said the cloud: it never ends up working here instead.
  if (start === null) return refuse({ kind: "refused", code: "no_remote" });
  if (folder && isSessionEnded()) return refuse({ kind: "refused", code: "not_signed_in" });
  if (folder && sessions.getList().access === "no") return refuse({ kind: "refused", code: "cloud_disabled" });
  const model = modelOf(payload.model, env);
  const provider = model?.provider as ProviderId | undefined;
  if (provider && !cloudSupport(provider, env.settings).ok) return refuse({ kind: "model", provider });
  const starting = (at: string | null, from: CloudStart): Starting => ({ workspace: at, start: from, carry: !!at && isCarrying(at) && from.unsent > 0, allowed: [] });
  const main = start ? starting(workspace, start) : null;
  const more = (await nextAddedStarts(start?.url)).map((r) => starting(r.workspace, r.start));
  const all = main ? [main, ...more] : more;
  for (const { start: from } of all) if (await lacksGithub(from.url)) return refuse({ kind: "refused", code: "github_private" });
  const carried = all.filter((r) => r.carry);
  for (const one of carried) {
    try {
      one.allowed = await unsentKeys(one.workspace!);
    } catch (e) {
      return refuse({ kind: "carry", message: e instanceof Error ? e.message : String(e), url: one.start.url });
    }
    if (one.allowed.length && !(await env.allowKeys(one.allowed, one.start.url))) {
      env.refill(payload, null);
      return true;
    }
  }
  const id = env.newId();
  try {
    const message = await cloudMessage(payload, shown, env);
    if (!message) return true;
    const title = clampTitle(env.title?.trim() || payload.message.trim() || payload.files[0]?.file.name || "", 35) || "Nyxs";
    for (const one of carried) one.branch = wipBranch(title, uid().slice(0, 8));
    const settings = await cloudSessionSettings(env, model, workspace);
    const repos = more.map((r) => ({ url: r.start.url }));
    const head = { id, title, settings: folder ? { ...settings, folder } : settings, ...(main ? { repo: { url: main.start.url } } : {}), ...(repos.length ? { repos } : {}) };
    const branches = more.flatMap(({ workspace: at, branch }) => (at && branch ? [{ workspace: at, branch }] : []));
    const from = { workspace: workspace ?? "", ...(main?.branch ? { branch: main.branch } : {}), ...(branches.length ? { more: branches } : {}) };
    const made = all.length ? sessions.create(head, message, () => startRepos(main, more, title), from) : sessions.create(head, message);
    releasePreviews(payload.files);
    env.open(id);
    // For this session, not for the next one the user writes meanwhile.
    for (const one of carried) setCarrying(one.workspace!, false);
    await made;
  } catch (e) {
    const why = failureOf(e);
    // Nothing is left half done: the branches were only for this session.
    if (why.kind !== "carry") uncarry(carried);
    for (const one of carried) setCarrying(one.workspace!, true);
    env.close(id);
    env.failed(why);
    env.refill(payload, null);
  }
  return true;
}
