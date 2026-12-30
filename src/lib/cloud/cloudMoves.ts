import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { loadDraft, returnToDraft, saveDraft } from "@/components/ui/chat-input/storage";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import type { Chat } from "@/lib/chatStore";
import { stopDetachedAgents } from "@/lib/detachedAgents";
import { runGit } from "@/lib/gitErrors";
import { invoke } from "@/lib/ipc";
import { getModel } from "@/lib/models";
import { isRemotePath } from "@/lib/remote";
import { sessionFolders, setSessionFolders } from "@/lib/sessionFolders";
import { newScratchFolder, scratchTaken } from "@/lib/scratch";
import { chatOf, endChatAgent, type SessionActionsEnv } from "@/lib/sessionActions";
import { carryMarks, setUnread } from "@/lib/sessionMarks";
import { patchSessionMeta, saveSession, setSessionArchived } from "@/lib/sessionStorage";
import { allowWorkspaceAccess } from "@/lib/workspace";
import { createSessionWorktree, removeSessionWorktree } from "@/lib/worktree";
import { followCrossings, holdSession, isHeld } from "./away";
import { cloudSessions } from "./cloudAccount";
import { cloudCopies } from "./cloudCopies";
import { MAX_REPOS, type CloudStart } from "./cloudPlace";
import { cloudSessionSettings, lacksGithub, repoThere, unsentKeys, wipBranch, type CloudSendEnv } from "./cloudSend";
import { crossingsApi, type CloudRepo } from "./cloudSessionsApi";
import { crossingFailureText, keysQuestion, repoName } from "./cloudTexts";
import { isGithub } from "./repoAccess";
import { Crossings, type Brought, type CrossingsHere, type InRepo, type OutRepo, type ReturnedMessage } from "./crossings";
import { deviceName } from "./deviceName";
import { picturesOf, withPicturesHere } from "./historyPictures";
import { cloudSyncState } from "./keySync";
import { repoKey } from "./repoKey";
import { returnedPayload } from "./returned";
import { exportHistory } from "./sessionHistory";

// "Continue in the cloud" and "Bring to this computer", as the app does them: what is asked before,
// and what each passage (crossings.ts) does with this PC's sessions, folders and screen.

/** What the passages read and change in the app, built when it's used: one can end long after it
 *  began. */
export interface MovesEnv {
  actions: SessionActionsEnv;
  send: CloudSendEnv;
  /** Once the turn under way has wound down. */
  turnEnded: (id: string) => Promise<void> | undefined;
  /** Takes the messages that wait in a session's queue out of it. */
  takeQueued: (id: string) => SendPayload[];
  /** Opens a session, of this PC or the cloud. */
  open: (id: string, workspace?: string | null) => void;
  /** This PC's folder of a repository (its `repoKey`). */
  folderOf: (key: string) => string | undefined;
  /** Opens a folder as a project, asking whether to trust it. */
  openFolder: (path: string) => Promise<boolean>;
  /** Opens Settings on the field of the cloud's GitHub token. */
  /** For `url`, when it's a repository the cloud couldn't get into. */
  addGithubToken: (url?: string) => void;
}

/** Says that the cloud can't do it with the user's GitHub, and takes them to add a token. */
export async function offerGithubToken(
  text: { title: string; message: string; detail?: string },
  { confirm, t, addGithubToken }: Pick<SessionActionsEnv, "confirm" | "t"> & Pick<MovesEnv, "addGithubToken">,
  url?: string,
): Promise<void> {
  if (await confirm({ ...text, confirmLabel: t.cloud.addToken, cancelLabel: t.github.dismiss })) addGithubToken(url);
}

let getEnv: (() => MovesEnv) | null = null;
let engine: Crossings | null = null;
/** The ones being asked about. */
const asking = new Set<string>();
/** The files with keys that the user lets go in each branch for the cloud. */
const letGo = new Map<string, string[]>();

const env = (): MovesEnv => {
  if (!getEnv) throw new Error("The app isn't ready.");
  return getEnv();
};
const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A name of this PC that stays: the account's, or one of its own until it has it. */
function deviceId(): string {
  const known = cloudSyncState().device?.id;
  if (known) return known;
  const KEY = "nyxs.cloud.thisPc.v1";
  const own = localStorage.getItem(KEY) ?? uid();
  localStorage.setItem(KEY, own);
  return own;
}

// --- what a passage does here -----------------------------------------------------------------------

/** What was written and not sent goes on to the session that takes the other's place. */
function moveDraft(from: string, to: string): void {
  const draft = loadDraft(from);
  if (!draft) return;
  returnToDraft(to, { ...draft, model: "", isThinkingEnabled: false });
  saveDraft(from, { message: "", files: [], pastedContent: [], elements: [] });
}

async function place({ workspace, url, session, branch, sha }: Parameters<CrossingsHere["place"]>[0]): Promise<{ path: string; branch: string }> {
  const brought = await invoke<{ branch: string; base: string }>("cloud_repo_bring", { workspace, url, branch, sha });
  const tree = await createSessionWorktree(workspace, session, brought.branch, brought.base);
  const head = await runGit(tree.path, ["rev-parse", "HEAD"]);
  if (head.stdout.trim() !== sha) throw new Error(`The branch ${brought.branch} isn't at ${sha}.`);
  // So that a push from here goes to the same branch.
  await runGit(tree.path, ["branch", `--set-upstream-to=${brought.base}`]).catch(() => undefined);
  await allowWorkspaceAccess(tree.path);
  return tree;
}

async function moved({ local, home, session, row, already }: Parameters<CrossingsHere["moved"]>[0]): Promise<void> {
  if (row) cloudSessions().adopt(row);
  const { actions } = env();
  const was = actions.liveChats().find((c) => c.id === local)?.cloudLink ?? actions.sessions.find((s) => s.id === local)?.cloudLink;
  const cloudLink = { ...was, to: session };
  await patchSessionMeta(home, local, { cloudLink });
  await setSessionArchived(home, local, true, Date.now());
  actions.setChats((prev) => prev.map((c) => (c.id === local ? { ...c, cloudLink } : c)));
  carryMarks(local, session);
  moveDraft(local, session);
  actions.refreshSessions();
  const now = env();
  if (now.actions.activeId === local && cloudSessions().exists(session)) now.open(session);
  if (!already) return;
  const t = now.actions.t.cloudSessions;
  void now.actions.confirm({ title: t.alreadyThere, message: t.alreadyThereDesc, confirmLabel: now.actions.t.app.ok });
}

/** A message the cloud's computer hadn't read, for the box: nobody sends it but the user. */
async function payloadOf({ text, files }: ReturnedMessage, file: Brought["file"]): Promise<SendPayload> {
  const attached = await Promise.all((files ?? []).map(async (f) => ({ ...f, blob: await file(f.id).catch(() => null) })));
  return returnedPayload(text, attached.flatMap(({ blob, ...f }) => (blob ? [{ ...f, blob }] : [])));
}

/** A file that doesn't come is missing; the session doesn't wait for it. */
const FILE_MS = 60_000;
const inTime = (file: Brought["file"]): Brought["file"] => (id) =>
  Promise.race([file(id), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("it took too long")), FILE_MS))]);

async function arrived({ chat, images, from, messages, left, file: read }: Brought): Promise<void> {
  const file = inTime(read);
  const own: Chat = { ...chat, messages: await withPicturesHere(chat.messages, images, file), cloudLink: { from } };
  const returned = await Promise.all(messages.map((m) => payloadOf(m, file)));
  await saveSession(own.workspace ?? null, own, Date.now());
  if (own.repos?.length) setSessionFolders(own.id, own.repos.map((r) => r.path));
  // Saved: from here on nothing waits, so nothing can fail and be done twice.
  const { actions, open } = env();
  actions.hydrated.add(own.id);
  actions.setChats((prev) => [own, ...prev.filter((c) => c.id !== own.id)]);
  carryMarks(from, own.id);
  moveDraft(from, own.id);
  for (const payload of returned.reverse()) returnToDraft(own.id, payload);
  cloudSessions().archive(from, true);
  actions.refreshSessions();
  if (actions.activeId === from) open(own.id, own.workspace);
  else setUnread(own.id, true);
  if (!left) return;
  const t = actions.t.cloudSessions;
  void actions.confirm({ title: t.leftTitle, message: left === 1 ? t.leftOne : t.leftMany.replace("{n}", String(left)), confirmLabel: actions.t.app.ok });
}

const here: CrossingsHere = {
  device: deviceName,
  deviceId,
  carry: (workspace, branch, title) => invoke("cloud_repo_carry", { workspace, branch, message: `WIP: ${title}`, allowed: letGo.get(branch) ?? [] }),
  uncarry: (workspace, branch) => invoke("cloud_repo_uncarry", { workspace, branch }),
  clone: (url, parent) => invoke<string>("cloud_repo_clone", { url, parent }),
  place,
  unplace: async ({ workspace, worktree, sha }) => {
    await removeSessionWorktree(workspace, worktree.path, true);
    await invoke("cloud_repo_unbring", { workspace, branch: worktree.branch, sha });
  },
  moved,
  arrived,
  failed: (why, passage) => {
    const { actions, addGithubToken } = env();
    const text = crossingFailureText(why, actions.t.cloudSessions);
    if (why.code === "denied" && isGithub(why.url ?? "")) {
      void offerGithubToken(text, { ...actions, addGithubToken }, why.url);
      return;
    }
    if (why.code !== "secrets" || passage.kind !== "in") {
      void actions.confirm({ ...text, confirmLabel: actions.t.app.ok });
      return;
    }
    // Their keys would go to the remote: only if the user says so.
    const { session, title, repo, workspace, more } = passage;
    void actions.confirm({ ...text, confirmLabel: actions.t.cloudSessions.bringAnyway, cancelLabel: actions.t.modals.cancel, focusCancel: true }).then((ok) => {
      const after = cloudSessions().getList().rows.find((r) => r.id === session)?.lastSeq ?? passage.after;
      if (ok) void engine?.back({ id: uid(), session, title, repo, workspace, ...(more ? { more } : {}), after, local: env().send.newId(), allowSecrets: true });
    });
  },
};

/** Nobody can say yet which sessions are on their way: a turn asked for waits for `startMoves`. */
export function holdTurns(): void {
  if (!engine) followCrossings(null, new Promise(() => {}));
}

/** Takes up what was left halfway, once the app has its sessions. */
export function startMoves(read: () => MovesEnv): void {
  getEnv = read;
  if (engine) return;
  engine = new Crossings({ api: crossingsApi, copies: cloudCopies, here });
  const ready = engine.start();
  ready.catch((e: unknown) => console.warn("[cloud] the sessions on their way couldn't be read", e));
  followCrossings(engine, ready);
}

/** For tests: as if the page had just loaded. */
export function resetMoves(): void {
  engine?.stop();
  engine = null;
  getEnv = null;
  followCrossings(null, null);
}

export const cancelMove = (id: string): void => engine?.cancel(id);
export const openMoved = (id: string): void => env().open(id);

// --- what is asked first ------------------------------------------------------------------------------

/** The reply as it ends: what is being written reaches the chat a moment after the turn is over. */
async function settled(id: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const { actions } = env();
    const last = actions.liveChats().find((c) => c.id === id)?.messages.at(-1);
    if (!last?.streaming && !actions.streaming(id)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

const startOf = (workspace: string) => invoke<CloudStart | null>("cloud_repo_start", { workspace });

/** The files with keys in the commits that taking the changes along would push, once the user lets
 *  them go. Null when they don't. `seen`: the ones they were asked about before. */
async function keysToGo(folder: string, start: CloudStart, seen: string[] = []): Promise<string[] | null> {
  const files = start.unsent ? await unsentKeys(folder) : [];
  if (files.every((f) => seen.includes(f))) return files;
  const { t, confirm } = env().actions;
  return (await confirm({ ...keysQuestion(files, start.url, t.cloudSessions), cancelLabel: t.modals.cancel })) ? files : null;
}

/** The other repositories a session of this PC works with: the folders it was given that have a remote. */
async function othersOf(id: string, main: CloudStart): Promise<{ folder: string; start: CloudStart }[]> {
  const seen = new Set([repoKey(main.url)]);
  const read = await Promise.all(sessionFolders(id).map(async (folder) => ({ folder, start: await startOf(folder).catch(() => null) })));
  return read.flatMap(({ folder, start }) => {
    if (!start || seen.has(repoKey(start.url))) return [];
    seen.add(repoKey(start.url));
    return [{ folder, start }];
  }).slice(0, MAX_REPOS - 1);
}

/** Goes on with a session of this PC in the cloud. */
export async function continueInCloud(id: string): Promise<void> {
  if (asking.has(id)) return;
  asking.add(id);
  try {
    await askToContinue(id);
  } finally {
    asking.delete(id);
  }
}

async function askToContinue(id: string): Promise<void> {
  const { actions } = env();
  const t = actions.t.cloudSessions;
  const { confirm } = actions;
  const summary = actions.sessions.find((s) => s.id === id);
  const live = actions.liveChats().find((c) => c.id === id);
  const home = summary?.workspace ?? live?.workspace ?? actions.workspace;
  if (!engine || !home || isRemotePath(home) || isHeld(id) || engine.of(id) || (live ?? summary)?.cloudLink?.to) return;
  const no = async (message: string, detail?: string) => {
    await confirm({ title: t.toCloudFailed, message: `${message} ${t.stillThere}`, detail, confirmLabel: actions.t.app.ok });
  };

  const tree = live?.worktree ?? summary?.worktree;
  let folder = home;
  let start: CloudStart | null = null;
  try {
    // One that was cleaned up is made again, as when the session is opened.
    if (tree) folder = (await createSessionWorktree(home, id, tree.branch)).path;
    start = await startOf(folder);
  } catch (e) {
    return no(t.carryOther, said(e));
  }
  if (!start) return no(t.noRemote);
  const others = await othersOf(id, start);
  for (const { url } of [start, ...others.map((o) => o.start)]) {
    if (await lacksGithub(url)) return offerGithubToken({ title: t.toCloudFailed, message: `${t.githubPrivate} ${t.stillThere}` }, { ...actions, addGithubToken: env().addGithubToken }, url);
  }
  const sum = (of: "unsent" | "secrets") => [start, ...others.map((o) => o.start)].reduce((n, s) => n + s[of], 0);
  const [unsent, secrets] = [sum("unsent"), sum("secrets")];

  const count = (one: string, many: string, n: number) => (n === 1 ? one : many.replace("{n}", String(n)));
  const ok = await confirm({
    title: t.toCloudAsk,
    message: [
      t.toCloudDesc,
      unsent ? count(t.toCloudOne, t.toCloudMany, unsent).replace("{branch}", "nyxs/wip-…") : "",
      secrets ? count(t.secretsOne, t.secretsMany, secrets) : "",
      actions.streaming(id) ? t.toCloudStops : "",
    ]
      .filter(Boolean)
      .join(" "),
    confirmLabel: t.toCloud,
    cancelLabel: actions.t.modals.cancel,
  });
  if (!ok || isHeld(id) || engine.of(id)) return;
  const seen = await keysToGo(folder, start).catch((e: unknown) => no(t.carryOther, said(e)).then(() => null));
  if (!seen) return;
  const seenIn = new Map<string, string[]>();
  for (const o of others) {
    const files = await keysToGo(o.folder, o.start).catch((e: unknown) => no(t.carryOther, said(e)).then(() => null));
    if (!files) return;
    seenIn.set(o.folder, files);
  }

  const release = holdSession(id);
  try {
    endChatAgent(id, env().actions);
    stopDetachedAgents(id);
    await env().turnEnded(id);
    await settled(id);
    for (const payload of env().takeQueued(id).reverse()) returnToDraft(id, payload);
    const chat = await chatOf(id, home, env().actions);
    if (!chat) throw new Error("The session couldn't be read.");
    // Again: the turn may have left more.
    const from = (await startOf(folder)) ?? start;
    const keys = await keysToGo(folder, from, seen);
    if (!keys) return;
    const goes: { folder: string; start: CloudStart; keys: string[] }[] = [];
    for (const o of others) {
      const now = (await startOf(o.folder)) ?? o.start;
      const files = await keysToGo(o.folder, now, seenIn.get(o.folder));
      if (!files) return;
      goes.push({ folder: o.folder, start: now, keys: files });
    }
    const { send } = env();
    const title = summary?.title || chat.title || "Nyxs";
    const branch = from.unsent > 0 ? wipBranch(title, uid().slice(0, 8)) : undefined;
    if (branch) letGo.set(branch, keys);
    const model = getModel(chat.model ?? "", send.settings) ?? getModel(send.effectiveModel, send.settings);
    const settings = await cloudSessionSettings(
      { settings: send.settings, permissionMode: chat.permissionMode ?? send.permissionMode },
      model ? { id: model.id, provider: model.provider } : null,
      folder,
    );
    const repo: CloudRepo = branch ? { url: from.url } : await repoThere(folder, from);
    const more: OutRepo[] = [];
    const repos: CloudRepo[] = [];
    for (const { folder: at, start: now, keys: files } of goes) {
      const own = now.unsent > 0 ? wipBranch(title, uid().slice(0, 8)) : undefined;
      if (own) letGo.set(own, files);
      more.push({ url: now.url, workspace: at, ...(own ? { branch: own } : {}) });
      repos.push(own ? { url: now.url } : await repoThere(at, now));
    }
    const whole: Chat = { ...chat, title, workspace: home };
    const history = exportHistory(whole, await picturesOf(whole));
    await engine.out({ id: send.newId(), local: id, workspace: folder, home, session: { title, settings, repo, ...(repos.length ? { repos } : {}) }, ...(branch ? { branch } : {}), ...(more.length ? { more } : {}) }, history);
  } catch (e) {
    await no(t.refusedOther.replace("{code}", "app"), said(e));
  } finally {
    release();
  }
}

/** The address of a session's repository. One that works in a folder its computer already had says
 *  it in the conversation, which is read without waking it. */
async function repoOf(id: string, repo: CloudRepo | null): Promise<CloudRepo | null> {
  if (repo) return repo;
  const sessions = cloudSessions();
  const stop = sessions.watch(id);
  try {
    for (let i = 0; i < 50 && !sessions.getSession(id)?.ready; i++) await new Promise((r) => setTimeout(r, 100));
    const url = sessions.getSession(id)?.view.worktree?.remote;
    return url ? { url } : null;
  } finally {
    stop();
  }
}

const pickFolder = async (title: string): Promise<string | null> => {
  const picked = await openFolderDialog({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
};

/** Where the session will work here: this PC's folder of its repository, or where to clone it. */
async function placeFor(repo: CloudRepo | null): Promise<{ workspace: string; cloneIn?: string } | null> {
  const { actions, folderOf, openFolder } = env();
  const t = actions.t.cloudSessions;
  // It started from scratch there, and goes on without a folder here.
  if (!repo) {
    const workspace = await newScratchFolder();
    scratchTaken(workspace);
    return { workspace };
  }
  const key = repoKey(repo.url);
  const known = folderOf(key);
  if (known) return { workspace: known };
  const name = repoName(repo.url);
  const choice = { clone: false };
  const choose = await actions.confirm({
    title: t.whereRepo.replace("{repo}", name),
    message: t.whereRepoDesc,
    confirmLabel: t.pickFolder,
    cancelLabel: actions.t.modals.cancel,
    alternative: { label: t.cloneIt, onClick: () => (choice.clone = true) },
  });
  if (!choose && !choice.clone) return null;
  const picked = await pickFolder(choice.clone ? t.cloneIt : t.pickFolder);
  if (!picked) return null;
  if (choice.clone) return { workspace: "", cloneIn: picked };
  const start = await startOf(picked).catch(() => null);
  if (!start || repoKey(start.url) !== key) {
    await actions.confirm({ title: t.wrongFolder.replace("{repo}", name), confirmLabel: actions.t.app.ok });
    return null;
  }
  return (await openFolder(picked)) ? { workspace: picked } : null;
}

/** Brings a session of the cloud to this PC. */
export async function bringHere(id: string): Promise<void> {
  const row = cloudSessions().getList().rows.find((r) => r.id === id);
  if (!engine || !row || row.readOnly || asking.has(id) || engine.of(id)) return;
  // What comes before the question can take a moment.
  asking.add(id);
  try {
    const { actions } = env();
    const t = actions.t.cloudSessions;
    const repo = await repoOf(id, row.repo);
    const others = row.repos ?? [];
    const ok = await actions.confirm({ title: t.bringAsk, message: repo || others.length ? t.bringDesc : t.bringNoRepo, confirmLabel: t.bring, cancelLabel: actions.t.modals.cancel });
    const at = ok && (await placeFor(repo));
    if (!at) return;
    const more: InRepo[] = [];
    for (const { url } of others) {
      const there = await placeFor({ url });
      if (!there) return;
      more.push({ url, ...there });
    }
    const now = cloudSessions().getList().rows.find((r) => r.id === id) ?? row;
    // Another try is another id: one that came to nothing is over for the server.
    await engine.back({ id: uid(), session: id, title: now.title, repo, ...at, ...(more.length ? { more } : {}), after: now.lastSeq, local: env().send.newId() });
  } finally {
    asking.delete(id);
  }
}
