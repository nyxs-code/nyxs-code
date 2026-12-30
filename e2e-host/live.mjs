// A real `nyxs --host` in the real image of the cloud computers: this plays the server's side of its
// channel, and models.mjs the models, so it spends nobody's keys. It checks what the unit tests can't:
// that the built app runs without a window, real git, the real Claude Code and Codex, the memory it
// takes, that no key ends up in a file or the log, and a crash and a `docker stop` halfway.
//
//   node e2e-host/live.mjs <the app built for Linux> [test…]     needs Docker and nyxs-cloud-pc:latest
//
// The app: `cargo build --release --features tauri/custom-protocol` on Linux, after `npm run build`.
// About a minute and a half. What it makes is named nyxs-host-live and removed at the end.
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IMAGE = "nyxs-host-live";
const NAME = `nyxs-host-live-${process.pid}`;
const [binary, ...only] = process.argv.slice(2);
if (!binary) throw new Error("Which build? node e2e-host/live.mjs <the app built for Linux>");
const docker = (...a) => execFileSync("docker", a, { encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const sh = (script) => docker("exec", NAME, "sh", "-c", script);
const KEYS = { CUSTOM_API_KEY: "sk-custom-LIVESECRET-1", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-LIVESECRET-2", GITHUB_TOKEN: "ghp_LIVESECRET3", OPENAI_API_KEY: "sk-openai-LIVESECRET4" };
const settings = {
  providers: {
    custom: { baseUrl: "http://127.0.0.1:9901/v1", models: [{ id: "custom:fake", apiModel: "fake", name: "Fake", description: "", provider: "custom", contextWindow: 200000 }], enabled: ["custom:fake"] },
    "claude-code": { enabled: ["claude-code:claude-haiku-4-5"] },
  },
  nyxs: { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9902", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_TOOL_SEARCH: "false" } },
  language: "en",
};

const events = {};
const raw = [];
const taken = [];
const deltas = [];
/** The host's files, by `session/id`. */
const files = {};
let busy = null;
let stderr = "";
let host = null;

function start() {
  const child = spawn("docker", ["exec", "-i", NAME, "host"], { stdio: ["pipe", "pipe", "pipe"] });
  host = child;
  child.stdin.on("error", () => {});
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) hear(buf.slice(0, i));
  });
  child.stderr.on("data", (d) => (stderr += d));
  child.on("exit", (c) => (child.code = c));
  say({ type: "hello", protocol: 1, account: 7, acked: Object.fromEntries(Object.entries(events).map(([s, l]) => [s, l.length])) });
  return child;
}
const say = (m) => host.stdin.write(`${JSON.stringify(m)}\n`);
function hear(line) {
  raw.push(line);
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    console.log("NOT JSON:", line.slice(0, 200));
    return;
  }
  if (m.type === "secrets") say({ type: "secrets", req: m.req, items: Object.entries(KEYS).map(([key, value]) => ({ key, value })) });
  if (m.type === "event") {
    const list = (events[m.session] ??= []);
    if (m.n === list.length + 1) list.push({ at: Date.now(), kind: m.kind, data: m.data });
    else if (m.n > list.length + 1) console.log("GAP", m.session, list.length, m.n);
    say({ type: "ack", session: m.session, n: list.length });
  }
  if (m.type === "file") {
    const key = `${m.session}/${m.id}`;
    const data = Buffer.from(m.data, "base64");
    const had = files[key]?.data ?? Buffer.alloc(0);
    if (m.offset <= had.length) files[key] = { name: m.name, mime: m.mime, size: m.size, data: Buffer.concat([had.subarray(0, m.offset), data]) };
  }
  if (m.type === "delta") deltas.push({ at: Date.now(), session: m.session, data: m.data });
  if (m.type === "taken") taken.push(m.id);
  if (m.type === "busy") busy = m.turns;
}
const status = (s) => events[s]?.filter((e) => e.kind === "status").at(-1)?.data;
/** Folds just enough to look at the messages. */
function messages(s) {
  const list = [];
  for (const { kind, data } of events[s] ?? []) {
    if (kind === "message") {
      const i = list.findIndex((m) => m.id === data.message.id);
      if (i >= 0) list[i] = structuredClone(data.message);
      else list.push(structuredClone(data.message));
    }
    if (kind === "remove") for (const id of data.ids) list.splice(list.findIndex((m) => m.id === id), 1);
    if (kind === "patch") {
      const m = list.find((x) => x.id === data.id);
      Object.assign(m, data.set);
      if (data.text) m.content = m.content.slice(0, data.text.at) + data.text.add;
      if (data.tools) m.toolData = { ...m.toolData, ...data.tools };
    }
  }
  return list;
}
async function until(what, done, ms = 60_000) {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`${what}: not in ${ms / 1000} s\n${stderr.slice(-3000)}\n${JSON.stringify(Object.fromEntries(Object.entries(events).map(([s, l]) => [s, l.slice(-4)]))).slice(-2500)}`);
    await sleep(50);
  }
}
const ended = (s) => () => ["done", "failed", "stopped"].includes(status(s)?.status) && busy === 0;
let count = 0;
const message = (session, text, model, more = {}) => {
  const id = `m${++count}`;
  message.last = id;
  say({ type: "message", session, id, device: "Work", text, model, files: [], start: { title: text.slice(0, 30), settings }, ...more });
  return id;
};
const memory = () => {
  // Real memory: shared pages counted once, over every process of the host.
  const out = sh(`t=0; for p in $(ls /proc | grep -E '^[0-9]+$'); do n=$(tr '\\0' ' ' < /proc/$p/cmdline 2>/dev/null | cut -c1-70); k=$(awk '/^Pss:/{s+=$2} END{print s+0}' /proc/$p/smaps_rollup 2>/dev/null); [ "\${k:-0}" -gt 2000 ] && echo "$k $n"; done | sort -rn`);
  const rows = out.split("\n").filter((l) => /^\d+ /.test(l) && !/models\.mjs|\bsh -c\b|awk/.test(l));
  return { total: Math.round(rows.reduce((n, l) => n + Number(l.split(" ")[0]), 0) / 1024), rows: rows.slice(0, 9) };
};

const lastSeen = () => JSON.parse(sh("node -e \"fetch('http://127.0.0.1:9903/last').then(r=>r.text()).then(console.log)\""));

const tests = {
  async start() {
    const t = Date.now();
    start();
    await until("ready", () => raw.some((l) => l.includes('"ready"')));
    console.log(`  ready in ${Date.now() - t} ms`);
    await sleep(8000);
    const m = memory();
    console.log(`  memory at rest: ${m.total} MB\n    ${m.rows.join("\n    ")}`);
  },
  async api() {
    const t = Date.now();
    message("s1", "say something", "custom:fake");
    await until("the turn", ended("s1"));
    console.log(`  first turn in ${Date.now() - t} ms:`, JSON.stringify(messages("s1").map((m) => m.content)), status("s1"));
    assert.equal(status("s1").status, "done");
    assert.match(messages("s1")[1].content, /All done here/);
  },
  async repo() {
    sh("mkdir -p /tmp/r && cd /tmp/r && git init -q -b main remote && cd remote && git config user.email a@b && git config user.name a && echo 1 > a && git add a && git commit -qm one");
    message("repo1", "WRITE the file", "custom:fake", { start: { title: "Write", settings, repo: { url: "file:///tmp/r/remote", branch: "main" }, branch: "nyxs/write-1" } });
    await until("the turn", ended("repo1"));
    const [, reply] = messages("repo1");
    console.log("  ", JSON.stringify(Object.values(reply.toolData ?? {})).slice(0, 300), status("repo1"), JSON.stringify(reply.content));
    const set = events.repo1.filter((e) => e.kind === "chat").map((e) => e.data.set).find((s) => s?.worktree);
    console.log("  worktree:", JSON.stringify(set.worktree));
    assert.equal(sh(`cat ${set.worktree.path}/hello.txt`), "hello from the cloud");
    assert.equal(sh(`git -C ${set.worktree.path} rev-parse --abbrev-ref HEAD`), "nyxs/write-1");
    assert.equal(sh("git -C ~/projects/remote status --porcelain"), "", "the main copy is untouched");
  },
  async repos() {
    // Two repositories, a third one added in the middle and one that isn't there; and all of them home.
    sh(`rm -rf /tmp/m && mkdir -p /tmp/m && cd /tmp/m && for r in app api web; do git init -q --bare -b main $r.git && git clone -q $r.git w-$r 2>/dev/null && (cd w-$r && git config user.email a@b && git config user.name a && echo $r > name && git add name && git commit -qm one && git push -q origin main); done`);
    const url = (name) => ({ url: `file:///tmp/m/${name}.git` });
    const origin = (...repos) => ({ title: "Several", settings, repo: url("app"), repos: repos.map(url), branch: "nyxs/several-1" });
    const shown = () => events.m1.filter((e) => e.kind === "chat").map((e) => e.data.set?.repos).filter(Boolean).at(-1) ?? [];
    message("m1", "WRITE the file", "custom:fake", { start: origin("api") });
    await until("the turn", ended("m1"));
    assert.deepEqual(shown().map((r) => [r.url, r.branch]), [[url("api").url, "nyxs/several-1"]]);
    assert.equal(sh(`cat ${shown()[0].path}/name; git -C ${shown()[0].path} rev-parse --abbrev-ref HEAD`), "api\nnyxs/several-1");
    assert.ok(JSON.stringify(lastSeen().openai.messages).includes(shown()[0].path), "the agent knows its folder");

    message("m1", "say something", "custom:fake", { start: origin("api", "web", "none") });
    await until("the second", () => taken.includes(message.last) && ended("m1")());
    console.log("  ", JSON.stringify(shown()));
    assert.deepEqual(shown().map((r) => r.url), [url("api").url, url("web").url]);
    assert.equal(status("m1").status, "done");
    assert.match(JSON.stringify(lastSeen().openai.messages), /none\.git: Couldn't clone/, "and which one it couldn't have");

    sh(`echo mine > ${shown()[0].path}/mine`);
    say({ type: "handoff", session: "m1", id: "mo1", device: "Home" });
    await until("the handoff", () => taken.includes("mo1"), 30_000);
    const told = events.m1.filter((e) => e.kind === "handoff").at(-1).data;
    console.log("  ", JSON.stringify(told));
    assert.deepEqual(told.repos.map((r) => r.url), [url("api").url, url("web").url]);
    for (const [name, r] of [["app", told], ["api", told.repos[0]], ["web", told.repos[1]]]) assert.equal(sh(`git -C /tmp/m/${name}.git rev-parse ${r.branch}`), r.sha);
    assert.equal(sh(`git -C /tmp/m/api.git show ${told.repos[0].branch}:mine`), "mine");
    const trees = shown().map((r) => r.path);
    say({ type: "delete", session: "m1", id: "md1" });
    await until("deleted", () => taken.includes("md1"), 30_000);
    assert.equal(sh(`ls -d ${trees.join(" ")} 2>/dev/null || true`), "", "its worktrees go with it");
  },
  async images() {
    message("i1", "PICTURE please", "custom:fake");
    await until("the turn", ended("i1"));
    const { cloudFiles } = messages("i1")[1];
    console.log("  ", JSON.stringify(cloudFiles));
    const sent = (ref) => files[`i1/${cloudFiles[ref].fid}`];
    assert.deepEqual([...sent("small.png").data.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.equal(sent("small.png").data.length, cloudFiles["small.png"].size);
    assert.equal(cloudFiles["big.png"].mime, "image/jpeg");
    assert.ok(sent("big.png").data.length <= 10 * 1024 * 1024 && sent("big.png").data.length > 1e6);
    assert.equal(sent("big.png").data.length, cloudFiles["big.png"].size);
    assert.deepEqual(cloudFiles["none.png"], { missing: "gone" });
    await sleep(500);
    assert.equal(sh("find ~/.nyxs/cloud-host/files -type f | wc -l"), "0", "the copies are gone");
    const { messages: got, tools } = lastSeen().openai;
    assert.match(JSON.stringify(got), /cloud computer/, "the agent knows where it is");
    console.log("  tools:", tools.join(" "));
    for (const none of ["CreateSession", "SendToSession", "ProposeTask", "RoomPost", "ShowPane", "Preview", "Computer", "CreateArtifact", "RetrieveContext", "Music"]) assert.ok(!tools.includes(none), `${none} isn't offered`);
  },
  async carry() {
    // A conversation from the user's PC, with the branch its changes went up in.
    sh(`rm -rf /tmp/h && mkdir -p /tmp/h && cd /tmp/h && git init -q --bare -b main app.git && git clone -q app.git w 2>/dev/null && cd w && git config user.email a@b && git config user.name a && echo 1 > a && git add a && git commit -qm one && git push -q origin main && git checkout -q -b nyxs/wip-1 && echo mine > wip && git add wip && git commit -qm wip && git push -q origin nyxs/wip-1`);
    const history = JSON.stringify({ v: 1, from: "C:\\dev\\app", images: {}, chat: { title: "Local", model: "custom:fake", messages: [
      { id: "p1", role: "user", content: "Fix it" },
      { id: "p2", role: "assistant", content: "Fixed.", responseMessages: [{ role: "assistant", content: [{ type: "text", text: "Fixed, THE-WHOLE-CONTEXT." }], providerOptions: { claudeCode: { sessionId: "gone" } } }] },
    ] } });
    const origin = { title: "Login", settings, repo: { url: "file:///tmp/h/app.git", branch: "nyxs/wip-1" }, branch: "nyxs/login-1" };
    const data = Buffer.from(history);
    say({ type: "file", session: "h1", message: "import:h1", id: "history", name: "history.json", mime: "application/json", size: data.length, offset: 0, data: data.toString("base64") });
    say({ type: "import", session: "h1", id: "import:h1", device: "Home", files: [{ id: "history", name: "history.json", type: "application/json", size: data.length }], start: origin });
    await until("the import", () => taken.includes("import:h1") && busy === 0);
    assert.deepEqual([events.h1[0].kind, messages("h1").map((m) => m.id)], ["message", ["p1", "p2"]]);
    const set = events.h1.filter((e) => e.kind === "chat").map((e) => e.data.set).find((s) => s?.worktree);
    assert.equal(sh(`cat ${set.worktree.path}/wip`), "mine", "its folder is there before the first turn");
    message("h1", "WRITE the file", "custom:fake", { start: origin });
    await until("its first turn", () => taken.includes(message.last) && ended("h1")());
    const got = JSON.stringify(lastSeen().openai.messages);
    assert.ok(got.includes("THE-WHOLE-CONTEXT") && got.includes("another computer"));

    // And back, with a file that has a key, and the process killed while it pushes.
    sh(`echo KEY=1 > ${set.worktree.path}/.env; printf '#!/bin/sh\\n[ -n "$GITHUB_TOKEN" ] || exit 1\\ntouch /tmp/h/pushing; sleep 3\\n' > /tmp/h/app.git/hooks/pre-receive; chmod +x /tmp/h/app.git/hooks/pre-receive`);
    const ask = (id) => say({ type: "handoff", session: "h1", id, device: "Home" });
    const told = () => events.h1.filter((e) => e.kind === "handoff").map((e) => e.data);
    ask("o1");
    await until("the push", () => sh("ls /tmp/h/pushing 2>/dev/null || true") !== "", 20_000);
    sh("pkill -9 -f '[n]yxs --host'");
    await until("gone", () => host.code !== undefined, 10_000);
    assert.deepEqual(told(), []);
    await sleep(4000); // the push may have got there, with nobody to hear it
    start();
    ask("o1");
    await until("the handoff", () => taken.includes("o1"), 30_000);
    const [done] = told();
    console.log("  ", JSON.stringify(done));
    const there = (what) => sh(`git -C /tmp/h/app.git ${what}`);
    assert.equal(there("rev-parse nyxs/login-1"), done.sha);
    assert.equal(there("show nyxs/login-1:hello.txt"), "hello from the cloud");
    assert.equal(there("rev-list --count nyxs/wip-1..nyxs/login-1"), "1", "one commit, however many tries");
    assert.ok(!there("ls-tree -r --name-only nyxs/login-1").includes(".env"));
    assert.equal(done.left, 1);
    assert.match(files[`h1/${done.history}`].data.toString(), /THE-WHOLE-CONTEXT/);
    assert.equal(told().length, 1);

    // It didn't go through there: the session goes on, and someone else writes in its branch.
    message("h1", "say something", "custom:fake", { start: origin });
    await until("the next turn", () => taken.includes(message.last) && ended("h1")());
    sh(`rm /tmp/h/app.git/hooks/pre-receive; cd /tmp/h/w && git fetch -q && git checkout -q -B theirs origin/nyxs/login-1 && echo 2 > theirs && git add theirs && git commit -qm theirs && git push -q origin theirs:nyxs/login-1; echo more > ${set.worktree.path}/more`);
    ask("o2");
    await until("refused", () => taken.includes("o2"), 30_000);
    sh("mv /tmp/h/app.git /tmp/h/away.git");
    ask("o3");
    await until("no remote", () => taken.includes("o3"), 30_000);
    console.log("  ", JSON.stringify(told().slice(1)));
    assert.deepEqual(told().slice(1).map((h) => [h.id, h.error]), [["o2", "rejected"], ["o3", "offline"]]);
    assert.equal(sh(`cat ${set.worktree.path}/more`), "more");
  },
  async folder() {
    // A project of the user's that is in the computer, with work that isn't committed and a token in
    // its remote's address.
    sh(`rm -rf /tmp/f ~/projects/mine && git init -q --bare -b main /tmp/f/app.git && mkdir -p ~/projects/mine && cd ~/projects/mine && git init -q -b main && git config user.email a@b && git config user.name a && echo 1 > a && git add a && git commit -qm one && git remote add origin file:///tmp/f/app.git && git push -q origin main && echo 2 > a && echo new > new.txt && echo KEY=1 > .env`);
    const before = sh("cd ~/projects/mine && git status --porcelain && sha1sum .git/index");
    const origin = { title: "Mine", settings: { ...settings, folder: "/home/nyxs/projects/mine" } };
    message("f1", "WRITE the file", "custom:fake", { start: origin });
    await until("the turn", ended("f1"));
    const { worktree } = events.f1.filter((e) => e.kind === "chat").map((e) => e.data.set).find((s) => s?.worktree);
    console.log("  ", JSON.stringify(worktree));
    assert.deepEqual([worktree.remote, worktree.brought], ["file:///tmp/f/app.git", 3]);
    assert.equal(sh(`cd ${worktree.path} && cat a new.txt .env hello.txt`), "2\nnew\nKEY=1\nhello from the cloud");
    assert.equal(sh("cd ~/projects/mine && git status --porcelain && sha1sum .git/index"), before, "the folder is as it was");

    // The agent committed a key: nothing goes until the user says so.
    sh(`cd ${worktree.path} && echo KEY > prod.pem && git add prod.pem && git commit -qm keys`);
    // And left another where git doesn't look.
    sh(`echo secret/ >> ~/projects/mine/.git/info/exclude && mkdir ${worktree.path}/secret && echo KEY > ${worktree.path}/secret/own.key`);
    const told = () => events.f1.filter((e) => e.kind === "handoff").at(-1)?.data;
    say({ type: "handoff", session: "f1", id: "fo1", device: "Home" });
    await until("the question", () => taken.includes("fo1"), 30_000);
    assert.deepEqual(told(), { id: "fo1", error: "secrets_committed", files: ["prod.pem"], total: 1 });
    assert.equal(sh("git -C /tmp/f/app.git branch --list 'nyxs/*'"), "");
    say({ type: "handoff", session: "f1", id: "fo2", device: "Home", allowSecrets: true });
    await until("the handoff", () => taken.includes("fo2"), 30_000);
    assert.equal(told().left, 2, "what nobody committed stays: .env and the ignored one");
    assert.equal(sh(`git -C /tmp/f/app.git rev-parse ${told().branch}`), told().sha);
    assert.deepEqual(sh(`git -C /tmp/f/app.git ls-tree -r --name-only ${told().branch}`).split("\n"), ["a", "hello.txt", "new.txt", "prod.pem"]);
    sh(`rm ${worktree.path}/.env`);
    say({ type: "delete", session: "f1", id: "fd1" });
    await until("deleted", () => taken.includes("fd1"), 30_000);
    assert.equal(sh(`cat ${worktree.path}/secret/own.key`), "KEY", "the only copy isn't deleted with the session");
  },
  async keys() {
    message("k1", "ENV please", "custom:fake");
    await until("the turn", ended("k1"));
    const out = Object.values(messages("k1")[1].toolData)[0].output;
    assert.match(out, /GITHUB_TOKEN=\[redacted\]/);
    assert.ok(!out.includes("CLAUDE_CODE_OAUTH_TOKEN"), "a command gets GitHub's token and no other");
    const said = raw.join("\n");
    assert.ok(!said.includes("LIVESECRET"), "in a message");
    assert.ok(!stderr.includes("LIVESECRET"), "in the log");
    const files = sh("grep -rl LIVESECRET /home/nyxs /tmp /run/nyxs 2>/dev/null || true");
    assert.equal(files, "", "in a file");
    assert.ok(sh("node -e \"fetch('http://127.0.0.1:9903').then(r=>r.text()).then(console.log)\"").includes(`Bearer ${KEYS.CUSTOM_API_KEY}`), "the model got it");
  },
  async claude() {
    const t = Date.now();
    message("c1", "say something", "claude-code:claude-haiku-4-5");
    await until("the turn", ended("c1"), 90_000);
    console.log(`  in ${Date.now() - t} ms:`, JSON.stringify(messages("c1").map((m) => m.content)).slice(0, 300), status("c1"));
    assert.equal(status("c1").status, "done");
    const { tools, system, messages: got } = lastSeen().anthropic;
    assert.match(JSON.stringify([system, got]), /cloud computer/, "Claude Code knows where it is");
    assert.ok(!tools.some((t) => /create_session|room_post|create_artifact/.test(t)), tools.join(" "));
    message("c1", "WRITE the file", "claude-code:claude-haiku-4-5");
    await sleep(500);
    await until("the second", ended("c1"), 90_000);
    console.log("  ", JSON.stringify(messages("c1").at(-1).toolData ?? {}).slice(0, 400));
    assert.ok(Object.values(messages("c1").at(-1).toolData ?? {}).some((x) => x.name === "Write" && x.diff?.length));
  },
  async browser() {
    // Claude Code reaches it as an MCP server, and the picture it takes gets to the user.
    message("n1", "BROWSE the shop", "claude-code:claude-haiku-4-5");
    await until("the turn", ended("n1"), 90_000);
    const { messages: got } = lastSeen().anthropic;
    const said = JSON.stringify(got);
    assert.match(said, /Loaded http:\/\/localhost:8130\//, said.slice(-1500));
    assert.match(said, /Hello Ana/);
    assert.match(said, /"media_type":"image\/jpeg"/, "it never saw the page");
    const [[ref, file]] = Object.entries(messages("n1").at(-1).cloudFiles);
    console.log("  ", ref, JSON.stringify(file));
    assert.equal(files[`n1/${file.fid}`].data.length, file.size);
  },
  async codex() {
    sh("mkdir -p ~/.codex && printf '[model_providers.nyxs]\\nbase_url = \"http://127.0.0.1:9904/v1\"\\n' > ~/.codex/config.toml");
    message("x1", "say something", "codex-cli:gpt-5.3-codex");
    await until("the turn", ended("x1"), 60_000);
    console.log("  ", JSON.stringify(messages("x1").map((m) => m.content)).slice(0, 400), status("x1"));
    assert.equal(status("x1").status, "done");
    assert.match(JSON.stringify(lastSeen().responses), /cloud computer/, "Codex knows where it is");
    message("x1", "WRITE the file", "codex-cli:gpt-5.3-codex");
    await sleep(800);
    await until("the second", ended("x1"), 60_000);
    console.log("  ", JSON.stringify(messages("x1").at(-1)).slice(0, 700));
    assert.equal(sh("cat ~/projects/say-something*/hello.txt | head -1"), "hello from the cloud");
    assert.equal(sh("grep -rl LIVESECRET /home/nyxs /tmp 2>/dev/null || true"), "", "in a file");
    assert.ok(!raw.join().includes("LIVESECRET"));
  },
  async stream() {
    deltas.length = 0;
    message("l1", "LONG text", "custom:fake");
    await until("the turn", ended("l1"));
    const mine = deltas.filter((d) => d.session === "l1");
    const gaps = mine.slice(1).map((d, i) => d.at - mine[i].at).sort((a, b) => a - b);
    console.log(`  ${mine.length} deltas, ${events.l1.length} events; between deltas: median ${gaps[gaps.length >> 1]} ms, p95 ${gaps[Math.floor(gaps.length * 0.95)]} ms, most ${gaps.at(-1)} ms`);
  },
  async two() {
    for (const s of ["w1", "w2", "w3"]) message(s, "SLEEP a minute", s === "w2" ? "claude-code:claude-haiku-4-5" : "custom:fake");
    await until("two at work", () => busy === 2 && Object.keys(messages("w1")[1]?.toolData ?? {}).length > 0 && Object.keys(messages("w2")[1]?.toolData ?? {}).length > 0, 60_000);
    assert.equal(status("w3")?.status ?? "queued", "queued");
    assert.ok(!taken.includes(message.last), "the third isn't taken yet");
    const m = memory();
    console.log(`  memory with two turns (one of Claude Code): ${m.total} MB\n    ${m.rows.join("\n    ")}`);
    say({ type: "stop", session: "w1", id: "x1" });
    await until("stopped", () => status("w1")?.status === "stopped", 15_000);
    await until("the third", () => status("w3")?.status === "working", 15_000);
    assert.equal(sh("pgrep -fc '[t]ime.sleep' || true") >= 1, true);
  },
  async crash() {
    const before = events.w3.length;
    sh("pkill -9 -f '[n]yxs --host'; sleep 0.5; pkill -9 -f '[t]ime.sleep' || true");
    await until("gone", () => host.code !== undefined, 10_000);
    start();
    await until("told", () => status("w3")?.status === "stopped" && status("w2")?.status === "stopped", 30_000);
    console.log(`  after a crash: ${events.w3.length - before} events more,`, JSON.stringify(status("w3")), JSON.stringify(messages("w3").at(-1)).slice(0, 300));
    assert.ok(messages("w3").at(-1).cutOff);
    message("w3", "say something", "custom:fake");
    await sleep(300);
    await until("it goes on", ended("w3"));
    assert.equal(status("w3").status, "done");
  },
  async sleep() {
    message("z1", "SLEEP a minute", "custom:fake");
    await until("at work", () => Object.keys(messages("z1")[1]?.toolData ?? {}).length > 0);
    const t = Date.now();
    sh("pkill -TERM -f '[n]yxs --host'");
    await until("left", () => host.code !== undefined, 12_000);
    console.log(`  left in ${Date.now() - t} ms with ${host.code},`, JSON.stringify(status("z1")));
    assert.equal(host.code, 0);
    assert.deepEqual(status("z1"), { status: "stopped", detail: "computer_stopped" });
  },
};

const context = mkdtempSync(path.join(os.tmpdir(), "nyxs-host-live-"));
cpSync(path.dirname(fileURLToPath(import.meta.url)), context, { recursive: true });
copyFileSync(binary, path.join(context, "nyxs"));
docker("build", "-q", "-t", IMAGE, context);
rmSync(context, { recursive: true, force: true });
docker("run", "-d", "--rm", "--init", "--name", NAME, "--memory", "4g", "--cpus", "2", "--pids-limit", "512", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--entrypoint", "sleep", IMAGE, "infinity");
docker("exec", "-d", NAME, "node", "/opt/models.mjs");
let failed = 0;
try {
  for (const [name, test] of Object.entries(tests)) {
    if (only.length && name !== "start" && !only.includes(name)) continue;
    console.log(`▶ ${name}`);
    try {
      await test();
      console.log("  ok");
    } catch (err) {
      failed++;
      console.log(`  FAILED ${err.message.slice(0, 6000)}`);
      if (name === "start") break;
    }
  }
  if (process.env.SHOW_LOG) console.log(stderr.slice(-4000));
} finally {
  docker("rm", "-f", NAME);
  docker("rmi", IMAGE);
}
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
