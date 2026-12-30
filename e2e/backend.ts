// In-memory stand-in for the Rust commands the E2E flows touch. It keeps just enough state
// (files, secrets, settings, sessions) for the UI to behave as it does against src-tauri; the
// Rust side itself is covered by its own `cargo test` suite.

// Windows-style: the test browser reports Windows, so the app builds Windows paths.
export const WORKSPACE = "C:/e2e/project";
export const HOME = "C:/e2e/home";
/** Where the folders of the sessions that start from scratch are. */
export const SCRATCH = `${HOME}/.nyxs/scratch`;

export interface E2ESeed {
  /** Absolute path → contents. */
  files: Record<string, string>;
  /** Keychain entries (`nyxs_secret_*`). */
  secrets: Record<string, string>;
  /** Makes the project a git repo on a feature branch with an open PR (see `fakeGit`). */
  repo?: FakeRepo;
  /** Claude Code is installed and signed in, and `claude` runs the fake turn below. */
  claudeCode?: boolean;
  /** Codex is installed and signed in on this computer. */
  codex?: boolean;
}

export interface FakeRepo {
  branch: string;
  prNumber: number;
  /** Local commits the remote branch doesn't have. */
  ahead: number;
  /** The remote moved: the next push is rejected until a pull. */
  remoteMoved?: boolean;
  /** What the branch changes: in its commits, and not committed yet. */
  changes?: { committed: FakeChange[]; uncommitted: FakeChange[] };
  /** This many files git doesn't track yet, `nuevos/000000.ts` and so on, of three lines each. */
  newFiles?: number;
}

export interface FakeChange {
  path: string;
  added: number;
  removed: number;
}

export interface E2EState {
  seed: E2ESeed;
  files: Map<string, string>;
  secrets: Map<string, string>;
  settings: Map<string, string>;
  /** sessionId → JSONL transcript lines. */
  transcripts: Map<string, string[]>;
  metas: Map<string, string>;
  /** What each deleted session had, and when it was deleted. */
  trash: Map<string, { lines: string[]; meta?: string; at: number }>;
  /** Session worktrees removed from Settings' cleanup. */
  removedWorktrees: Set<string>;
  /** Every command the page invoked, in order. */
  calls: { cmd: string; args: Record<string, unknown> }[];
  /** Commands with no stub (answered with null). */
  unknown: string[];
  repo: FakeRepo | null;
  /** File backups by name: the content, or null for a file that didn't exist yet. */
  backups: Map<string, string | null>;
  /** Project snapshots by id: relative path → content. */
  trees: Map<string, Map<string, string>>;
  /** The fake `claude` processes, by run id. */
  claudeRuns: Map<string, ClaudeRun>;
  /** Terminals that could open (one for a computer that sleeps can't). */
  shellsOpened?: number;
  /** Tells the app how its computer in the cloud is (see `setCloudPc`). */
  cloudPc?: (status: { state: string; detail?: string; progress?: number; kind?: string }) => Promise<void>;
}

/** The time of the last file saved, in writes. */
let savedAt = 0;

/** What `/clear` took out of each session. */
const cleared = new Map<string, string>();

type Args = Record<string, unknown>;
type Handler = (args: Args, state: E2EState) => unknown;

const KEPT = ["GITHUB_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];
const digestOf = (token: string) => `digest:${token}`;
const keptAt = ({ key, connector }: Args) => (key === "GITHUB_TOKEN" ? `mcp-oauth:${String(connector)}` : "cloud-key:claude");

const norm = (p: unknown) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

/** Lines `to` has that `from` hasn't (added) and the other way (removed), by their longest common
 *  sequence: what the backend's real diff counts, for the small files of these tests. */
function lineCounts(from: string, to: string): { added: number; removed: number } {
  const split = (t: string) => (t === "" ? [] : t.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));
  const a = split(from);
  const b = split(to);
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  return { added: b.length - lcs[0][0], removed: a.length - lcs[0][0] };
}

function dirEntries(state: E2EState, dir: string): string[] {
  const prefix = `${norm(dir)}/`;
  const names = new Set<string>();
  for (const path of state.files.keys()) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf("/");
    names.add(slash === -1 ? rest : `${rest.slice(0, slash)}/`);
  }
  return [...names].sort();
}

/** The folder of each session saved since the page loaded. */
const sessionFolders = new Map<string, string>();
let scratchFolders = 0;

const sessionRows = (s: E2EState, from: (folder: string | undefined) => boolean) =>
  [...new Set([...s.metas.keys(), ...s.transcripts.keys()])]
    .filter((id) => from(sessionFolders.get(id)))
    .map((id) => ({
      id,
      meta: s.metas.get(id) ?? "",
      modifiedAt: Date.now(),
      messageCount: s.transcripts.get(id)?.length ?? 0,
      gitBranch: null,
    }));

function isDir(state: E2EState, path: string): boolean {
  const p = norm(path);
  if (p === WORKSPACE || p.startsWith(`${SCRATCH}/`)) return true;
  if (p in (JSON.parse(localStorage.getItem("e2e:cloudStarts") ?? "{}") as object)) return true;
  for (const f of state.files.keys()) if (f.startsWith(`${p}/`)) return true;
  return false;
}

function readFile(state: E2EState, path: unknown): string {
  const content = state.files.get(norm(path));
  if (content === undefined) throw `File not found: ${String(path)}`;
  return content;
}

const ok = { stdout: "", stderr: "", code: 0, timed_out: false };
const out = (stdout: string, code = 0, stderr = "") => ({ stdout, stderr, code, timed_out: false });

/** `git diff` of the fake repo against `base`: the merge-base ("base") sees the branch's
 *  commits and the uncommitted edits, HEAD only the uncommitted ones. */
function fakeDiff(repo: FakeRepo, args: string[]) {
  const changes = repo.changes ?? { committed: [], uncommitted: [] };
  const NL = String.fromCharCode(10);
  const files = new Map<string, { added: number; removed: number }>();
  for (const c of [...(args.includes("base") ? changes.committed : []), ...changes.uncommitted]) {
    const f = files.get(c.path) ?? { added: 0, removed: 0 };
    files.set(c.path, { added: f.added + c.added, removed: f.removed + c.removed });
  }
  if (args.includes("--quiet")) return out("", changes.uncommitted.length ? 1 : 0);
  if (args.includes("--shortstat")) {
    const sum = (what: "added" | "removed") => [...files.values()].reduce((n, f) => n + f[what], 0);
    return out(files.size ? ` ${files.size} files changed, ${sum("added")} insertions(+), ${sum("removed")} deletions(-)` : "");
  }
  if (args.includes("--numstat")) return out([...files].map(([p, f]) => `${f.added}\t${f.removed}\t${p}`).join(NL));
  const patch = [...files].flatMap(([p, f]) => [
    `diff --git a/${p} b/${p}`,
    `--- a/${p}`,
    `+++ b/${p}`,
    `@@ -1,${f.removed} +1,${f.added} @@`,
    ...Array.from({ length: f.removed }, (_, i) => `-old ${i + 1}`),
    ...Array.from({ length: f.added }, (_, i) => `+new ${i + 1}`),
  ]);
  return out(patch.join(NL));
}

const newPaths = (repo: FakeRepo | undefined) => Array.from({ length: repo?.newFiles ?? 0 }, (_, i) => `nuevos/${String(i).padStart(6, "0")}.ts`);
const newText = (path: string) => `// ${path}\nconst a = 1;\nconst b = 2;\n`;

/** Just enough git for the Git bar: a clean feature branch with commits ahead of its upstream. */
function fakeGit(repo: FakeRepo, raw: string[]) {
  const args = raw.filter((a) => a !== "--no-optional-locks");
  // `-c key=value` config overrides (core.quotepath=false on diffs) don't change the fake's answer.
  while (args[0] === "-c") args.splice(0, 2);
  const line = args.join(" ");
  if (line === "rev-parse --abbrev-ref HEAD") return out(repo.branch);
  if (line === "symbolic-ref --short refs/remotes/origin/HEAD") return out("origin/main");
  if (line === "rev-parse --abbrev-ref --symbolic-full-name @{u}") return out(`origin/${repo.branch}`);
  if (args[0] === "merge-base") return out("base");
  if (args[0] === "ls-files") return out(newPaths(repo).map((p) => p + String.fromCharCode(0)).join(""));
  if (args[0] === "diff" && !args.includes("--no-index")) return fakeDiff(repo, args);
  if (line.startsWith("rev-list --count")) return out(String(repo.ahead + 1));
  if (line.startsWith("rev-list --left-right --count")) return out(`${repo.ahead} ${repo.remoteMoved ? 1 : 0}`);
  if (args[0] === "push") {
    if (repo.remoteMoved) {
      const stderr = [
        ` ! [rejected]        ${repo.branch} -> ${repo.branch} (fetch first)`,
        "error: failed to push some refs",
        "hint: Updates were rejected because the remote contains work that you do not have locally.",
      ].join(String.fromCharCode(10));
      return out("", 1, stderr);
    }
    repo.ahead = 0;
    return ok;
  }
  if (args[0] === "pull") {
    repo.remoteMoved = false;
    return ok;
  }
  return ok;
}

// ── File history and shell snapshots ─────────────────────────────────────────
// The edit tools back a file up before changing it (agent_fh_*), and a Bash command is framed by
// two snapshots of the project (agent_shadow_*): rewinding puts both back. Here a backup or a
// snapshot is a copy of the in-memory files; a snapshot's id comes from its content, so taking
// one of an unchanged project gives the same id, as a git tree would.

const inWorkspace = (p: string) => p.startsWith(`${WORKSPACE}/`);
const relPath = (p: string) => p.slice(WORKSPACE.length + 1);

function takeSnapshot(s: E2EState): string {
  const files = [...s.files].filter(([p]) => inWorkspace(p)).map(([p, c]) => [relPath(p), c] as const).sort(([a], [b]) => a.localeCompare(b));
  const key = JSON.stringify(files);
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  const id = `tree-${(hash >>> 0).toString(16)}`;
  s.trees.set(id, new Map(files));
  return id;
}

/** `echo TEXT > FILE` (or `>>`), relative to the project: enough for a command that changes a file. */
function fakeShell(s: E2EState, command: string) {
  const m = /^echo\s+(.*?)\s*(>>?)\s*(\S+)$/.exec(command.trim());
  if (!m) return ok;
  const [, text, op, file] = m;
  const path = norm(file.includes(":") || file.startsWith("/") ? file : `${WORKSPACE}/${file}`);
  const line = `${text.replace(/^["']|["']$/g, "")}\n`;
  s.files.set(path, op === ">>" ? (s.files.get(path) ?? "") + line : line);
  return ok;
}

// ── A fake `claude` process ──────────────────────────────────────────────────
// Claude Code runs as a CLI that speaks stream-json: the app starts it (claude_code_start, with
// a channel for its output), writes JSON lines to its stdin (claude_code_send) and reads JSON
// lines back. This one answers a user message with the stream a real turn sends: its session,
// text as it's written, a Write tool call it asks permission for, the tool's result, the reply
// and the result. The file is only written if the app allows the call.

export const CLAUDE_FILE = `${WORKSPACE}/claude.txt`;
const CLAUDE_SESSION = "cc-e2e-session";
type ClaudeChannel = { onmessage: (event: { kind: "stdout"; line: string } | { kind: "exit"; code: number | null }) => void };

const claudeLine = (run: ClaudeRun, msg: Record<string, unknown>) =>
  run.channel.onmessage({ kind: "stdout", line: JSON.stringify(msg) });

const streamText = (run: ClaudeRun, text: string) => {
  claudeLine(run, { type: "stream_event", event: { type: "message_start", message: { usage: { input_tokens: 1200 } } } });
  claudeLine(run, { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  claudeLine(run, { type: "stream_event", event: { type: "content_block_stop" } });
  claudeLine(run, { type: "stream_event", event: { type: "message_delta", usage: { output_tokens: 12 } } });
  claudeLine(run, { type: "stream_event", event: { type: "message_stop" } });
};

async function claudeTurn(run: ClaudeRun, s: E2EState) {
  const input = { file_path: CLAUDE_FILE, content: "hecho por claude\n" };
  claudeLine(run, { type: "system", subtype: "init", session_id: CLAUDE_SESSION });
  streamText(run, "Creo el archivo.");
  claudeLine(run, {
    type: "assistant",
    uuid: "cc-msg-1",
    session_id: CLAUDE_SESSION,
    message: { model: "claude-sonnet-5-5", content: [{ type: "text", text: "Creo el archivo." }, { type: "tool_use", id: "toolu_1", name: "Write", input }] },
  });
  const answer = await new Promise<Record<string, unknown>>((resolve) => {
    run.pending.set("cc-req-1", resolve);
    claudeLine(run, { type: "control_request", request_id: "cc-req-1", request: { subtype: "can_use_tool", tool_name: "Write", input, tool_use_id: "toolu_1" } });
  });
  // The app's answer: { behavior: "allow" | "deny", updatedInput?, toolUseID }.
  const allowed = answer.behavior === "allow";
  if (allowed) s.files.set(CLAUDE_FILE, input.content);
  claudeLine(run, {
    type: "user",
    session_id: CLAUDE_SESSION,
    message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", is_error: !allowed, content: allowed ? `File created successfully at: ${CLAUDE_FILE}` : "The user denied this action." }] },
  });
  const reply = allowed ? "Listo, archivo creado." : "De acuerdo, no lo creo.";
  streamText(run, reply);
  claudeLine(run, { type: "assistant", uuid: "cc-msg-2", session_id: CLAUDE_SESSION, message: { model: "claude-sonnet-5-5", content: [{ type: "text", text: reply }] } });
  claudeLine(run, { type: "result", subtype: "success", is_error: false, result: reply, session_id: CLAUDE_SESSION, usage: { input_tokens: 1200, output_tokens: 24 } });
}

interface ClaudeRun {
  channel: ClaudeChannel;
  /** Permission requests waiting for the app's answer, by request id. */
  pending: Map<string, (response: Record<string, unknown>) => void>;
}

type RoomRow = { id: string; readBy: string[]; agreement?: boolean };
const room: RoomRow[] = [];
type PendingRow = { id: string; status: string };
const pendingTasks: PendingRow[] = [];

/** The account's computer in the cloud as the app last heard of it (`remote-status`). It stays in the
 *  page's storage, so a reload finds it as it was: the connection is Rust's, not the page's. */
const CLOUD_PC = "e2e:cloudPc";
type CloudPcStatus = { state: string; detail?: string; progress?: number; kind?: string };
const cloudPc = (): CloudPcStatus => JSON.parse(localStorage.getItem(CLOUD_PC) ?? '{"state":"connected"}') as CloudPcStatus;
const cloudWaits: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];

/** What becomes of the computer, for a test to tell: the app hears it, and the commands for its
 *  files work or fail from then on. */
async function setCloudPc(status: CloudPcStatus): Promise<void> {
  localStorage.setItem(CLOUD_PC, JSON.stringify(status));
  for (const w of ["connected", "asleep", "error"].includes(status.state) ? cloudWaits.splice(0) : []) {
    if (status.state === "connected") w.resolve({ os: "linux", shell: "bash", home: "/home/nyxs" });
    else w.reject("Your cloud computer is asleep.");
  }
  const { emit } = await import("@tauri-apps/api/event");
  await emit("remote-status", { host: "nyxs+cloud", ...status });
}

/** A command for a file or folder there. */
const forCloud = (args: Args) => [args.path, args.cwd, args.workspace, args.root].some((p) => String(p ?? "").startsWith("cloud://"));

const handlers: Record<string, Handler> = {
  remote_cloud_status: () => (localStorage.getItem(CLOUD_PC) ? { host: "nyxs+cloud", ...cloudPc() } : null),
  remote_connect: () => {
    void setCloudPc({ state: "connecting" });
    return new Promise((resolve, reject) => cloudWaits.push({ resolve, reject }));
  },
  term_open: ({ onOutput }, s) => {
    s.shellsOpened = (s.shellsOpened ?? 0) + 1;
    const prompt = new TextEncoder().encode("\x1b[32mnyxs@nyxs-cloud\x1b[0m:\x1b[34m~/projects/app\x1b[0m$ ");
    setTimeout(() => (onOutput as { onmessage: (m: unknown) => void }).onmessage(prompt.buffer), 50);
    return "term_1";
  },
  // Account, keychain and settings.
  nyxs_secret_get: ({ account }, s) => s.secrets.get(String(account)) ?? null,
  nyxs_secret_get_many: ({ accounts }, s) => (accounts as unknown[]).map((a) => s.secrets.get(String(a)) ?? null),
  nyxs_secret_set: ({ account, secret }, s) => void s.secrets.set(String(account), String(secret)),
  nyxs_secret_delete: ({ account }, s) => void s.secrets.delete(String(account)),
  nyxs_read_settings: ({ source, workspace }, s) => s.settings.get(`${source}:${workspace ?? ""}`) ?? "",
  nyxs_write_settings: ({ source, workspace, json }, s) =>
    void s.settings.set(`${source}:${workspace ?? ""}`, String(json)),
  nyxs_headless_args: () => null,
  apps_to_choose: () => false,
  other_app_added: () => true,
  nyxs_set_account: () => null,
  nyxs_adopt_account_data: () => null,
  agent_allow_ui_path: () => null,
  "plugin:path|resolve_directory": () => HOME,
  device_info: () => ({ os: "e2e", arch: "x64", hostname: "e2e", version: "0.0.0" }),
  keep_awake_get: () => false,
  worktree_supported: () => false,
  // The worktrees sessions name are measured as a fixed size each; a removed one is gone.
  session_worktrees_measure: ({ paths }, s) =>
    (paths as string[]).map((path) => ({
      path,
      exists: !s.removedWorktrees.has(path),
      bytes: 3 * 1024 ** 3,
      uncommitted: path.endsWith("-dirty") ? 2 : 0,
    })),
  session_worktree_remove: ({ path }, s) => void s.removedWorktrees.add(String(path)),
  agent_shell_info: () => "bash",
  default_browser_name: () => null,
  // No projects or artifacts saved: the stores read an empty list, not a warning.
  nyxs_project_hubs_list: () => ({ hubs: [], setAside: [] }),
  nyxs_artifacts_list: () => [],
  nyxs_artifact_folders_read: () => "[]",
  // One just made: its first version, and a design with nothing on it yet.
  nyxs_artifact_write: () => 1,
  nyxs_artifact_design_read: () => "",

  // The sessions in the cloud: this PC's copies, and the folder's remote (a test leaves what it has
  // in `e2e:cloudStart`, and why a push fails in `e2e:pushFails`).
  cloud_copies_list: () => Object.keys(localStorage).filter((k) => k.startsWith("e2e:copy:")).map((k) => k.slice(9)),
  cloud_copies_read: ({ name }) => localStorage.getItem(`e2e:copy:${String(name)}`) ?? "",
  cloud_copies_write: ({ name, text }) => localStorage.setItem(`e2e:copy:${String(name)}`, String(text)),
  cloud_copies_remove: ({ name }) => localStorage.removeItem(`e2e:copy:${String(name)}`),
  // `e2e:cloudStarts` has the ones of other folders, by their path.
  cloud_repo_start: ({ workspace }) => {
    const others = JSON.parse(localStorage.getItem("e2e:cloudStarts") ?? "{}") as Record<string, unknown>;
    return others[norm(workspace)] ?? JSON.parse(localStorage.getItem("e2e:cloudStart") ?? "null");
  },
  cloud_repo_has_branch: () => true,
  // The files with keys in the commits that aren't pushed.
  cloud_repo_unsent_secrets: () => JSON.parse(localStorage.getItem("e2e:unsentKeys") ?? "[]"),
  cloud_repo_carry: async () => {
    const why = localStorage.getItem("e2e:pushFails");
    await new Promise((r) => setTimeout(r, why ? 50 : 1200));
    if (why) throw why;
  },
  cloud_repo_uncarry: () => null,
  // The branch a session comes back in, at the commit its computer said.
  cloud_repo_bring: ({ branch, sha }) => {
    localStorage.setItem("e2e:broughtSha", String(sha));
    return { branch, base: `origin/${String(branch)}` };
  },
  cloud_repo_unbring: () => null,
  cloud_repo_clone: ({ parent }) => `${String(parent)}/app`,
  session_worktree_create: ({ id }) => `C:/e2e/worktrees/${String(id)}`,
  "plugin:dialog|open": () => localStorage.getItem("e2e:pickedFolder"),

  // Chats and per-project sessions.
  nyxs_load_chat_index: () => JSON.stringify({ version: 2, activeId: null, chats: [] }),
  nyxs_load_chats: () => "",
  nyxs_load_chat: () => "",
  nyxs_save_chat_index: () => null,
  // Taken as sent, whole or only its end (the mocks leave out the headers that say which).
  nyxs_save_chat: () => ({ stamp: { len: 1, mtime: ++savedAt }, needsWhole: false }),
  nyxs_session_append: ({ sessionId, workspace, line }, s) => {
    const id = String(sessionId);
    sessionFolders.set(id, norm(String(workspace)));
    s.transcripts.set(id, [...(s.transcripts.get(id) ?? []), String(line)]);
  },
  nyxs_session_write_transcript: ({ sessionId, content }, s) => {
    s.transcripts.set(String(sessionId), String(content).split("\n").filter(Boolean));
    return { stamp: { len: String(content).length, mtime: ++savedAt }, changedElsewhere: false };
  },
  nyxs_session_write_tail: ({ sessionId, keep, tail }, s) => {
    const id = String(sessionId);
    const lines = (s.transcripts.get(id) ?? []).slice(0, Number(keep)).concat(String(tail).split("\n").filter(Boolean));
    s.transcripts.set(id, lines);
    return { stamp: { len: lines.length, mtime: ++savedAt }, changedElsewhere: false, needsWhole: false };
  },
  nyxs_session_write_meta: ({ sessionId, workspace, json, expected }, s) => {
    const id = String(sessionId);
    sessionFolders.set(id, norm(String(workspace)));
    if (expected !== undefined && expected !== (s.metas.get(id) ?? "")) return false;
    s.metas.set(id, String(json));
    return true;
  },
  nyxs_session_read_cleared: ({ sessionId }) => cleared.get(String(sessionId)) ?? "",
  nyxs_session_write_cleared: ({ sessionId, json }) => void cleared.set(String(sessionId), String(json)),
  // The scheduled tasks' clock: nothing is due.
  routines_take: () => ({ run: [], missed: [] }),
  routines_started: () => null,
  routines_answer: () => [],
  routines_save: () => null,
  reminders_watch: () => null,
  reminder_claim: () => true,
  // The tasks agents proposed (src-tauri/src/pending_tasks.rs).
  pending_tasks_list: () => pendingTasks,
  pending_tasks_add: ({ task }) => void pendingTasks.unshift(task as PendingRow),
  pending_tasks_set_status: ({ id, status }) => {
    for (const t of pendingTasks) if (t.id === id) t.status = String(status);
    return true;
  },
  // The project's room (src-tauri/src/room.rs).
  room_list: () => room,
  room_add: ({ message }) => void room.push(message as RoomRow),
  room_mark_read: ({ ids, session }) => {
    for (const m of room) if ((ids as string[]).includes(m.id) && !m.readBy.includes(String(session))) m.readBy.push(String(session));
  },
  room_set_agreement: ({ id, on }) => {
    for (const m of room) if (m.id === id) m.agreement = on === true;
  },
  nyxs_session_read: ({ sessionId }, s) => ({
    transcript: (s.transcripts.get(String(sessionId)) ?? []).join("\n"),
    meta: s.metas.get(String(sessionId)) ?? "",
  }),
  nyxs_session_read_meta: ({ sessionId }, s) => ({
    transcript: "",
    meta: s.metas.get(String(sessionId)) ?? "",
  }),
  nyxs_session_delete: ({ sessionId }, s) => {
    const id = String(sessionId);
    const lines = s.transcripts.get(id);
    if (lines) s.trash.set(id, { lines, meta: s.metas.get(id), at: Date.now() });
    s.transcripts.delete(id);
    s.metas.delete(id);
  },
  nyxs_session_restore: ({ sessionId }, s) => {
    const id = String(sessionId);
    const kept = s.trash.get(id);
    if (!kept) return false;
    s.trash.delete(id);
    s.transcripts.set(id, kept.lines);
    if (kept.meta) s.metas.set(id, kept.meta);
    return true;
  },
  nyxs_session_moved: ({ sessionId }, s) => void s.trash.delete(String(sessionId)),
  nyxs_list_deleted_sessions: ({ workspace }, s) =>
    [...s.trash]
      .map(([id, kept]) => ({ id, ...kept, folder: sessionFolders.get(id) ?? norm(WORKSPACE) }))
      .filter(({ folder }) => (workspace ? folder === norm(workspace) : folder.startsWith(SCRATCH)))
      .map(({ id, lines, meta, at, folder }) => ({
        id, workspace: folder, meta: meta ?? "", modifiedAt: at, messageCount: lines.length, gitBranch: null, deletedAt: at, goneAt: at + 7 * 86_400_000,
      })),
  nyxs_list_sessions: ({ workspace }, s) => sessionRows(s, (folder) => norm(folder ?? WORKSPACE) === norm(workspace ?? WORKSPACE)),
  nyxs_scratch_new: () => `${SCRATCH}/scratch-2026-12-19-${String(++scratchFolders).padStart(6, "0")}`,
  nyxs_list_scratch_sessions: (_a, s) =>
    [...new Set(sessionFolders.values())]
      .filter((f) => f.startsWith(SCRATCH))
      .map((workspace) => ({ workspace, sessions: sessionRows(s, (folder) => folder === workspace) })),
  nyxs_search_sessions: () => [],

  // Files.
  path_is_dir: ({ path }, s) => isDir(s, String(path)),
  agent_path_exists: ({ path }, s) => s.files.has(norm(path)) || isDir(s, String(path)),
  agent_list_dir: ({ path }, s) => dirEntries(s, String(path)),
  agent_list_files: (_a, s) => [...s.files.keys()].filter((p) => p.startsWith(`${WORKSPACE}/`)),
  agent_glob: () => [],
  agent_grep: () => "",
  agent_search_note: () => null,
  agent_file_mtime: ({ path }, s) => (s.files.has(norm(path)) ? 1 : null),
  agent_file_stamps: ({ paths }, s) =>
    (paths as string[]).map((p) => {
      const text = s.files.get(norm(p));
      return text === undefined ? null : { mtime: 1, size: text.length };
    }),
  agent_read_text: ({ path, withEncoding }, s) => {
    const text = s.files.get(norm(path)) ?? null;
    return withEncoding && text !== null ? { text, encoding: null } : text;
  },
  // A seeded text file (an ASCII STL, say) as the 3D view's bytes.
  agent_read_model: ({ path }, s) => new TextEncoder().encode(readFile(s, path)).buffer,
  agent_path_kinds: ({ paths }, s) =>
    (paths as string[]).map((path) => (s.files.has(norm(path)) ? "file" : isDir(s, path) ? "dir" : "none")),
  git_remote_urls: ({ folders }) => {
    const others = JSON.parse(localStorage.getItem("e2e:cloudStarts") ?? "{}") as Record<string, { url: string }>;
    return (folders as string[]).map((f) => others[norm(f)]?.url ?? localStorage.getItem("e2e:origin"));
  },
  nyxs_read_texts: ({ paths }, s) => (paths as string[]).map((path) => s.files.get(norm(path)) ?? ""),
  nyxs_read_text: ({ path }, s) => s.files.get(norm(path)) ?? "",
  nyxs_markdown_files: ({ dirs }, s) =>
    (dirs as string[]).map((dir) =>
      dirEntries(s, dir)
        .filter((name) => name.toLowerCase().endsWith(".md"))
        .map((name) => ({ name, text: s.files.get(`${norm(dir)}/${name}`) ?? "" })),
    ),
  agent_folder_instructions: ({ dirs }, s) =>
    (dirs as string[]).map((dir) => {
      const name = ["NYXS.md", "AGENTS.md", "CLAUDE.md"].find((n) => s.files.get(`${norm(dir)}/${n}`)?.trim());
      return name ? { name, text: s.files.get(`${norm(dir)}/${name}`) } : null;
    }),
  agent_read_file_range: ({ path, offset, limit, knownMtime }, s) => {
    if (knownMtime === 1 && s.files.has(norm(path))) return { text: "", startLine: 0, endLine: 0, totalLines: 0, mtime: 1, unchanged: true };
    const lines = readFile(s, path).split("\n");
    const start = Number(offset ?? 0);
    const end = Math.min(lines.length, start + Number(limit ?? 2000));
    const text = lines
      .slice(start, end)
      .map((l, i) => `${String(start + i + 1).padStart(6)}\t${l}`)
      .join("\n");
    return { text, startLine: start + 1, endLine: end, totalLines: lines.length, mtime: 1 };
  },
  agent_write_file: ({ path, content }, s) => {
    s.files.set(norm(path), String(content));
    return { output: `OK: wrote ${String(content).length} bytes to ${String(path)}`, mtime: 1 };
  },
  agent_edit_file: ({ path, oldString, newString, replaceAll }, s) => {
    const before = readFile(s, path);
    const old = String(oldString);
    if (!before.includes(old)) throw `old_string not found in ${String(path)}`;
    const after = replaceAll ? before.split(old).join(String(newString)) : before.replace(old, String(newString));
    s.files.set(norm(path), after);
    return { output: `OK: edited ${String(path)}`, mtime: 1 };
  },
  agent_read_memory: ({ workspace }, s) => s.files.get(`${norm(String(workspace))}/NYXS.md`) ?? "",
  agent_read_claude_memory: () => "",
  agent_list_skills: () => [],

  // History, git and processes: nothing to snapshot or run.
  agent_shadow_snapshot: (_a, s) => takeSnapshot(s),
  agent_shadow_changed: ({ from, to }, s) => {
    const a = s.trees.get(String(from)) ?? new Map<string, string>();
    const b = s.trees.get(String(to)) ?? new Map<string, string>();
    return [...new Set([...a.keys(), ...b.keys()])].filter((f) => a.get(f) !== b.get(f)).sort();
  },
  agent_shadow_compare: ({ files }, s) =>
    (files as { tree: string; file: string }[]).map(({ tree, file }) => {
      const now = s.files.get(`${WORKSPACE}/${file}`);
      const then = s.trees.get(tree)?.get(file);
      return now === then ? { kind: "same" } : { kind: "differs", ...lineCounts(now ?? "", then ?? "") };
    }),
  agent_shadow_restore: ({ tree, files }, s) => {
    const saved = s.trees.get(String(tree));
    if (!saved) return 0;
    for (const f of files as string[]) {
      const content = saved.get(f);
      if (content === undefined) s.files.delete(`${WORKSPACE}/${f}`);
      else s.files.set(`${WORKSPACE}/${f}`, content);
    }
    return (files as string[]).length;
  },
  agent_fh_backup: ({ sessionId, path, version }, s) => {
    const content = s.files.get(norm(path));
    if (content === undefined) return { backupFileName: null };
    const name = `${String(sessionId)}@v${String(version)}@${norm(path).split("/").pop()}`;
    s.backups.set(name, content);
    return { backupFileName: name };
  },
  agent_fh_snapshot: ({ sessionId, files }, s) =>
    (files as { path: string; backupFileName: string | null; nextVersion: number }[]).map(({ path, backupFileName, nextVersion }) => {
      const content = s.files.get(norm(path));
      if (backupFileName !== null && content === s.backups.get(backupFileName)) return { kind: "kept" };
      if (content === undefined) return { kind: "saved", backupFileName: null };
      const name = `${String(sessionId)}@v${nextVersion}@${norm(path).split("/").pop()}`;
      s.backups.set(name, content);
      return { kind: "saved", backupFileName: name };
    }),
  agent_fh_origin_changed: ({ path, backupFileName }, s) => {
    const now = s.files.get(norm(path));
    return backupFileName === null ? now !== undefined : now !== s.backups.get(String(backupFileName));
  },
  // The lines each file would gain and lose going back to its backup (null: it deletes the file).
  agent_fh_rewind_counts: ({ files }, s) =>
    (files as { path: string; backupFileName: string | null }[]).map(({ path, backupFileName }) => {
      const back = backupFileName === null ? "" : s.backups.get(String(backupFileName));
      return back === undefined ? null : lineCounts(s.files.get(norm(path)) ?? "", back ?? "");
    }),
  agent_fh_restore: ({ path, backupFileName }, s) => {
    const before = s.files.get(norm(path));
    if (backupFileName === null) s.files.delete(norm(path));
    else s.files.set(norm(path), s.backups.get(String(backupFileName)) ?? "");
    return before !== s.files.get(norm(path));
  },
  agent_git: ({ args }, s) =>
    (args as string[]).join(" ") === "rev-parse HEAD" && localStorage.getItem("e2e:broughtSha")
      ? { ...ok, stdout: localStorage.getItem("e2e:broughtSha")! }
      : s.repo ? fakeGit(s.repo, (args as string[]) ?? []) : { ...ok, code: 128, stderr: "fatal: not a git repository" },
  agent_git_list: ({ args }, s) => ({ text: s.repo ? fakeGit(s.repo, (args as string[]) ?? []).stdout : "", cut: false }),
  agent_new_lines: (_a, s) => ({ files: s.repo?.newFiles ?? 0, lines: (s.repo?.newFiles ?? 0) * 3, more: false }),
  agent_new_files: ({ paths, texts }) => ({
    files: (paths as string[]).map((p, i) => ({ lines: 3, binary: false, long: false, stamp: "1", ...(i < (texts as number) ? { text: newText(p) } : {}) })),
    more: false,
  }),
  agent_new_file_text: ({ path }) => newText(String(path)),
  // "Ask git": the fake repository has no files to tell its refs from.
  git_refs_stamp: () => null,
  // There is only this Nyxs.
  session_turn_hold: () => true,
  session_turn_release: () => null,
  session_turns_forget: () => null,
  agent_git_patch: ({ args }, s) => (s.repo ? fakeGit(s.repo, (args as string[]) ?? []).stdout : ""),
  agent_exec: ({ program, args }, s) => {
    const a = (args as string[]) ?? [];
    if (s.repo && program === "gh" && a[0] === "pr" && (a[1] === "view" || a[1] === "list")) {
      const pr = {
        state: "OPEN", isDraft: false, number: s.repo.prNumber, url: `https://github.com/acme/app/pull/${s.repo.prNumber}`,
        baseRefName: "main", headRefName: s.repo.branch, headRepositoryOwner: { login: "acme" },
        statusCheckRollup: [], headRefOid: "head",
      };
      // The Git bar looks a branch's PR up with `pr list --head`, Recents too.
      return out(JSON.stringify(a[1] === "list" ? [pr] : pr));
    }
    return ok;
  },
  agent_command_permit: ({ how }) => ({ answer: (how as { mode?: string }).mode === "ask" ? "ask" : "granted" }),
  agent_run: ({ command }, s) => fakeShell(s, String(command ?? "")),
  agent_bg_list: () => [],
  rag_pass_start: () => ({ pass: 1, total: 0 }),
  lsp_dispose_workspace: () => null,
  fs_watch_start: () => null,
  fs_watch_stop: () => null,
  claude_code_status: (_a, s) =>
    s.seed.claudeCode ? { installed: true, version: "2.1.400", loggedIn: true, path: "C:/e2e/bin/claude.exe", auth: { email: "yolanda@example.com" } } : { installed: false },
  claude_code_start: ({ request, onEvent }, s) => {
    const runId = String((request as Record<string, unknown>).runId);
    s.claudeRuns.set(runId, { channel: onEvent as ClaudeChannel, pending: new Map() });
    return null;
  },
  claude_code_send: ({ runId, line }, s) => {
    const run = s.claudeRuns.get(String(runId));
    if (!run) throw "Claude Code is not running";
    const msg = JSON.parse(String(line)) as Record<string, unknown>;
    if (msg.type === "user") void claudeTurn(run, s);
    else if (msg.type === "control_response") {
      const response = (msg.response ?? {}) as Record<string, unknown>;
      run.pending.get(String(response.request_id))?.((response.response ?? {}) as Record<string, unknown>);
      run.pending.delete(String(response.request_id));
    } else if (msg.type === "control_request") {
      // initialize, interrupt…: accepted.
      queueMicrotask(() => claudeLine(run, { type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } }));
    }
    return null;
  },
  claude_code_close_input: ({ runId }, s) => {
    const run = s.claudeRuns.get(String(runId));
    s.claudeRuns.delete(String(runId));
    queueMicrotask(() => run?.channel.onmessage({ kind: "exit", code: 0 }));
    return null;
  },
  claude_code_kill: ({ runId }, s) => {
    s.claudeRuns.get(String(runId))?.channel.onmessage({ kind: "exit", code: null });
    s.claudeRuns.delete(String(runId));
    return true;
  },
  agent_cli_status: ({ cli }, s) =>
    cli === "codex" && s.seed.codex
      ? { installed: true, path: null, version: "0.179.0", loggedIn: true, account: { email: "yolanda@example.com", name: null, plan: "Plus" } }
      : { installed: false },
  // Codex's own sign-in in the cloud computer (codex_cloud.rs): the browser takes a moment.
  codex_cloud_status: (_a, s) => s.secrets.has("e2e:codexCloud"),
  codex_cloud_login_start: () => ({ signedIn: false, url: "https://auth.openai.com/oauth/authorize?e2e" }),
  codex_cloud_login_wait: async (_a, s) => {
    await new Promise((r) => setTimeout(r, 2500));
    s.secrets.set("e2e:codexCloud", "in");
    return { ok: true, cancelled: false, detail: "" };
  },
  codex_cloud_login_cancel: () => null,
  codex_cloud_logout: (_a, s) => void s.secrets.delete("e2e:codexCloud"),
  // This computer in the account's cloud (cloud_device.rs): what the fake server "seals" is only
  // encoded (src/lib/cloud/__tests__/fakeAccount.ts).
  device_name: () => "PC-E2E",
  cloud_device_key: () => "pub:e2e",
  cloud_device_renew_key: () => "pub:e2e-2",
  cloud_device_open: ({ sealed }) => {
    const { plain } = JSON.parse(decodeURIComponent(escape(atob(String(sealed))))) as { plain: string };
    if (!plain.startsWith("{")) return plain;
    const all = JSON.parse(plain) as { items: { key: string; value?: string; digest?: string }[] };
    for (const i of all.items) if (KEPT.includes(i.key)) Object.assign(i, { digest: digestOf(i.value ?? ""), value: undefined });
    return JSON.stringify(all);
  },
  // The tokens Rust keeps (cloud_keys.rs): GitHub's in its connector, Claude Code's on its own.
  cloud_key_here: (args, s) => {
    const token = s.secrets.get(keptAt(args));
    return { digest: token ? digestOf(token) : null, renews: false };
  },
  cloud_key_send: async (args, s) => {
    const token = s.secrets.get(keptAt(args)) ?? "";
    const { pass, ...change } = args.change as { pass: string | null };
    const res = await fetch("https://api.nyxs.dev/api/cloud/secrets", {
      method: "PUT",
      headers: pass ? { "X-Nyxs-Device": pass } : {},
      body: JSON.stringify({ items: [{ key: args.key, value: token, ...change }] }),
    });
    return { status: res.status, date: null, body: await res.text(), digest: digestOf(token) };
  },
  cloud_key_keep_claude: ({ token }, s) => void s.secrets.set("cloud-key:claude", String(token)),
  cloud_key_forget_claude: (_a, s) => void s.secrets.delete("cloud-key:claude"),
  connector_signed_in: ({ id }, s) => s.secrets.has(`mcp-oauth:${String(id)}`),
  connector_forget: ({ id }, s) => void s.secrets.delete(`mcp-oauth:${String(id)}`),
  connector_github: () => ({ data: { login: "octocat" }, next: false }),
  claude_code_setup_token: async (_a, s) => {
    if (!s.seed.claudeCode) return { outcome: "notInstalled" };
    await new Promise((r) => setTimeout(r, 2500));
    s.secrets.set("cloud-key:claude", "sk-ant-oat01-e2e");
    return { outcome: "connected" };
  },
  claude_code_runs: () => [],
};

export function createBackend(seed: Partial<E2ESeed>) {
  const fullSeed: E2ESeed = { files: seed.files ?? {}, secrets: seed.secrets ?? {}, repo: seed.repo, claudeCode: seed.claudeCode, codex: seed.codex };
  const state: E2EState = {
    seed: fullSeed,
    files: new Map(Object.entries(fullSeed.files).map(([p, c]) => [norm(p), c])),
    secrets: new Map(Object.entries(fullSeed.secrets)),
    settings: new Map(),
    transcripts: new Map(),
    metas: new Map(),
    trash: new Map(),
    calls: [],
    unknown: [],
    repo: fullSeed.repo ? { ...fullSeed.repo } : null,
    backups: new Map(),
    trees: new Map(),
    claudeRuns: new Map(),
    removedWorktrees: new Set(),
  };

  function handle(cmd: string, args: Args): unknown {
    state.calls.push({ cmd, args });
    const h = handlers[cmd];
    if (forCloud(args) && cloudPc().state !== "connected") return Promise.reject("Couldn't check it on the Nyxs Cloud: Your cloud computer is asleep.");
    if (h) return h(args, state);
    if (!cmd.startsWith("plugin:") && !state.unknown.includes(cmd)) state.unknown.push(cmd);
    return null;
  }

  state.cloudPc = setCloudPc;
  return { state, handle };
}
