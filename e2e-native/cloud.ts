// The real app against the real Nyxs cloud on this PC (cloudStack.ts): the computer wakes when the
// user does something, sleeps with the app open and busy on its own, and loses nothing through a
// server's restart or a month in the archive. About twelve minutes, most of them waiting. Windows
// only: the native page is clicked through msedgedriver. See e2e-native/README.md.
//
//   node e2e-native/cloud.ts             build the test app, then run
//   node e2e-native/cloud.ts --no-build

import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { APP_EXE, SERVER_PORT, build } from "./build.mjs";
import { CloudStack, until } from "./cloudStack.ts";
import { nativeDriver } from "./drivers.mjs";
import { DRIVER_PORT, ENTER, Session, startDriver, type ElementRef } from "./webdriver.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WORKSPACE = "cloud://home/nyxs/projects/app";
const IDLE_MIN = 2;

/** A dev server whose page never rests, as one with hot reload. */
const DEV_SERVER = `const http = require("http"), fs = require("fs"); let hits = 0;
const page = '<!doctype html><title>Cloud page</title><button id=b style="padding:60px">Click me</button><script>new EventSource("/hmr").onmessage = (e) => { document.title = e.data; }; setInterval(() => fetch("/ping").catch(() => {}), 1000);</script>';
http.createServer((q, r) => { fs.writeFileSync("/tmp/hits", String(++hits));
  if (q.url === "/hmr") { r.writeHead(200, { "content-type": "text/event-stream" }); const t = setInterval(() => r.write("data: " + Date.now() + "\\n\\n"), 2000); q.on("close", () => clearInterval(t)); return; }
  if (q.url === "/ping") return r.end("pong");
  r.writeHead(200, { "content-type": "text/html" }); r.end(page); }).listen(5199, "127.0.0.1", () => console.log("Local: http://localhost:5199/"));`;

type Status = { t: number; state: string; detail?: string; progress?: number };

class App {
  readonly s: Session;
  constructor(s: Session) {
    this.s = s;
  }

  invoke(cmd: string, args: object = {}): Promise<unknown> {
    return this.s
      .executeAsync<{ ok?: unknown; err?: string }>(
        `const [cmd, args, done] = arguments; window.__TAURI_INTERNALS__.invoke(cmd, args).then((v) => done({ ok: v ?? null }), (e) => done({ err: typeof e === "string" ? e : JSON.stringify(e) }));`,
        cmd,
        args,
      )
      .then((r) => {
        if (r.err) throw new Error(`${cmd}: ${r.err}`);
        return r.ok;
      });
  }

  /** Writes down every `remote-status` from now on; what it has so far outlives a reload. */
  listen(): Promise<unknown> {
    return this.s.executeAsync(`const done = arguments[0]; const T = window.__TAURI_INTERNALS__;
      const id = T.transformCallback((e) => { const l = JSON.parse(localStorage.getItem("__cloud") || "[]"); const { info, ...p } = e.payload; l.push({ t: Date.now(), ...p }); localStorage.setItem("__cloud", JSON.stringify(l)); });
      T.invoke("plugin:event|listen", { event: "remote-status", target: { kind: "Any" }, handler: id }).then(() => done(true), (e) => done(String(e)));`);
  }

  async statuses(): Promise<Status[]> {
    return JSON.parse(await this.s.execute<string>(`return localStorage.getItem("__cloud") || "[]"`)) as Status[];
  }

  forget(): Promise<unknown> {
    return this.s.execute(`localStorage.removeItem("__cloud")`);
  }

  async press(name: string): Promise<void> {
    await this.s.click(
      await this.s.waitFor<ElementRef>(
        name,
        `const re = new RegExp(arguments[0]); return [...document.querySelectorAll("button,[role=tab],[role=menuitem]")].filter((b) => b.offsetParent && b.getBoundingClientRect().left > 600).find((b) => re.test(((b.getAttribute("aria-label") || "") + " " + b.textContent).trim())) || null`,
        20_000,
        name,
      ),
    );
    await sleep(800);
  }

  async type(text: string): Promise<void> {
    const box = await this.s.waitFor<ElementRef>("the terminal", `return [...document.querySelectorAll(".xterm-helper-textarea")].find((e) => e.closest(".xterm").offsetParent) || null`);
    await this.s.type(box, text);
  }

  /** Clicks in the page the tab's own webview shows. */
  async clickInPage(selector: string): Promise<void> {
    const url = `http://127.0.0.1:${DRIVER_PORT}/session/${this.s.id}`;
    const ask = async (p: string, body?: object) => ((await (await fetch(url + p, body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as { value: never }).value;
    const main = await ask("/window");
    for (const handle of (await ask("/window/handles")) as string[]) {
      await ask("/window", { handle });
      if (String(await ask("/url")).startsWith("http://localhost:")) await ask(`/element/${Object.values(await ask("/element", { using: "css selector", value: selector }))[0]}/click`, {});
    }
    await ask("/window", { handle: main });
  }
}

async function main() {
  if (process.platform !== "win32") return console.log("Windows only.");
  if (!process.argv.includes("--no-build")) build();
  if (!existsSync(APP_EXE)) throw new Error(`${APP_EXE} is missing: run without --no-build.`);
  const root = mkdtempSync(path.join(tmpdir(), "nyxs-e2e-cloud-"));
  const [dataDir, local] = [path.join(root, "data"), path.join(root, "local")];
  for (const d of [dataDir, local]) mkdirSync(d, { recursive: true });

  const cloud = new CloudStack(SERVER_PORT, IDLE_MIN);
  let driver: ChildProcess | null = null;
  let session: Session | null = null;
  const expect = (ok: unknown, what: string, got?: unknown) => {
    if (!ok) throw new Error(got === undefined ? what : `${what}: ${JSON.stringify(got)}`);
  };
  const done = (what: string) => console.log(`  ✓ ${what}`);
  const lastActivity = async () => (await cloud.machine())?.last_activity_at;
  const hits = async () => Number(await cloud.inside("cat /tmp/hits").catch(() => "-1"));

  try {
    await cloud.start();
    const user = await cloud.signIn("appuser");
    // The app's Rust side reads it; the page was built for the same address.
    process.env.NYXS_API_BASE = cloud.base;
    driver = await startDriver(dataDir, await nativeDriver());
    session = await Session.start(APP_EXE);
    const s = session;
    const app = new App(s);
    await s.waitFor("the app", "return !!window.__TAURI_INTERNALS__ && location.protocol.startsWith('http') && document.readyState === 'complete'", 60_000);
    await app.invoke("nyxs_secret_set", { account: "auth:session", secret: user.token });
    const open = async (ws: string) => {
      await s.execute(
        `const [uid, ws] = arguments; localStorage.setItem("nyxs.language.v1", "en-US"); localStorage.setItem("optimicer.providers.adopted.v1", "1");
         localStorage.setItem("optimicer.workspace.v1::" + uid, ws); localStorage.setItem("optimicer.recentWorkspaces.v1::" + uid, JSON.stringify([ws])); location.reload();`,
        user.uid,
        ws,
      );
      await sleep(6000);
      await app.listen();
    };
    await open(local);
    expect((await cloud.machine()) === null, "the app touched the cloud with a local folder open");

    await app.invoke("remote_connect", { host: "nyxs+cloud" });
    const first = (await app.statuses()).map((e) => e.state);
    expect(first[0] === "connecting" && first.includes("waking") && first.at(-1) === "connected", "the first wake's states", first);
    done(`picking the machine wakes it for the first time (${first.join(", ")})`);

    await cloud.inside(`mkdir -p ~/projects/app/.claude && cd ~/projects/app && cat > server.js <<'X'\n${DEV_SERVER}\nX
echo '{"version":"0.0.1","configurations":[{"name":"web","runtimeExecutable":"node","runtimeArgs":["server.js"],"port":5199}]}' > .claude/launch.json
echo hello > notes.txt; git init -q -b main && git config user.email a@a && git config user.name a && git add . && git commit -qm first; head -c 200M /dev/urandom > ~/random.bin`);
    await open(WORKSPACE);
    await app.press("^Show side panel");
    await app.press("^\\s*Files");
    const t = Date.now();
    await app.press("notes.txt");
    expect(Date.now() - t < 5000, "the folder took too long to read", Date.now() - t);
    await app.press("^New tab");
    await app.press("^\\s*Terminal");
    await sleep(2000);
    for (let i = 0; i < 10; i++) await app.type(`echo =abcdefghijklmnopqrstuvwxyz${i} >> /tmp/typed${ENTER}`);
    await sleep(2000);
    const typed = (await cloud.inside("cat /tmp/typed")).split("\n");
    expect(typed.length === 10 && typed.every((l, i) => l === `=abcdefghijklmnopqrstuvwxyz${i}`), "what was typed arrived changed", typed);
    await app.press("^New tab");
    await app.press("^\\s*Browser");
    await app.press("^Start web");
    await until("the page never asked for anything", async () => (await hits()) > 5, 40_000);
    done("files, a terminal and a page of its dev server work in it");

    const counting = (await app.invoke("agent_run_background", { command: "for i in $(seq 1 400); do echo n$i.; sleep 0.05; done; echo finished", cwd: WORKSPACE, origin: { app: true } })) as { id: string };
    await sleep(3000);
    const before = await hits();
    await cloud.restartServer();
    await until("the page never came back", async () => (await hits()) > before + 3, 60_000);
    const printed = await until("it never ended", async () => {
      const text = ((await app.invoke("agent_bg_output", { id: counting.id, after: 0, waitMs: 1000 })) as { output: string }).output;
      return text.includes("finished") && text;
    }, 90_000, 1000);
    const numbers = [...printed.matchAll(/n(\d+)\./g)].map((m) => Number(m[1]));
    expect(numbers.length === 400 && numbers.every((n, i) => n === i + 1), "lines were lost or repeated", numbers.length);
    done("a restart of the server loses nothing of what it ran, and the page comes back by itself");

    await app.press("^\\s*Terminal");
    await sleep(20_000);
    await app.type(`while sleep 1; do date; done${ENTER}`);
    await app.press("localhost:5199");
    await sleep(1000);
    const acted = await lastActivity();
    await sleep(65_000);
    expect((await lastActivity()) === acted, "the page alone counted as the user");
    await app.clickInPage("#b");
    const clicked = await until("a click in the page never counted", async () => {
      const at = await lastActivity();
      return at !== acted && at;
    }, 70_000, 1000);
    done("a click in the page counts, and its own requests don't");

    const [from, asked] = [Date.now(), await hits()];
    let seen = asked;
    while ((await cloud.machine())?.state === "awake" && Date.now() - from < (IDLE_MIN + 2) * 60_000) {
      expect((await lastActivity()) === clicked, "the app kept it awake by itself", await lastActivity());
      seen = Math.max(seen, await hits());
      await sleep(3000);
    }
    await cloud.is("asleep", 60_000);
    const after = (Date.now() - Date.parse(clicked)) / 1000;
    await until("the app was never told", async () => (await app.statuses()).at(-1)?.state === "asleep", 20_000);
    done(`with the window open it slept ${Math.round(after)} s after the user's last click, after ${seen - asked} requests of the page`);

    await app.forget();
    for (let i = 0; i < 75; i++) {
      const m = await cloud.machine();
      expect(m?.state === "asleep" && !m.wake_requested_at, "the app woke it by itself", m);
      // Back to the window and away, and once the whole page again.
      await s.execute(`window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange"));`);
      if (i === 10) {
        await s.execute("location.reload()");
        await sleep(5000);
        await app.listen();
      }
      await sleep(5000);
    }
    const looks = (await app.statuses()).length;
    expect(looks <= 2, "it kept asking", await app.statuses());
    done(`over six minutes asleep with the app open, reloaded meanwhile, it stayed asleep (${looks} looks)`);

    // Reloaded while it slept, the terminal has nothing to show but why, and the button.
    await app.press("^\\s*Terminal");
    const woken = Date.now();
    await app.press("^Wake up$");
    await s.waitFor("the terminal to be back", `return ![...document.querySelectorAll("[data-cloud-panel]")].some((e) => e.offsetParent)`, 60_000);
    await app.type(`echo woken-$((6*7)) > /tmp/woken${ENTER}`);
    await until("what was typed never ran", async () => (await cloud.inside("cat /tmp/woken").catch(() => "")) === "woken-42", 60_000, 300);
    done(`the panel's button wakes it, and the terminal opens by itself (${((Date.now() - woken) / 1000).toFixed(1)} s)`);
    await app.press("^\\s*Files");
    await app.press("notes.txt");

    const files = "cd ~ && sha256sum random.bin projects/app/notes.txt";
    const sums = await cloud.inside(files);
    await cloud.set("last_activity_at = NOW() - interval '45 minutes', woke_at = NOW() - interval '45 minutes'");
    await cloud.is("asleep");
    await cloud.set("slept_at = NOW() - interval '31 days'");
    await cloud.is("archived", 240_000);
    await sleep(35_000);
    expect((await cloud.machine())?.state === "archived", "the app brought it back by itself");
    await app.forget();
    await app.press("^\\s*Terminal");
    await app.type(`echo restored-$((6*7)) > /tmp/restored${ENTER}`);
    await until("what was typed never ran", async () => (await cloud.inside("cat /tmp/restored").catch(() => "")) === "restored-42", 400_000, 1000);
    const progress = (await app.statuses()).filter((e) => e.state === "restoring" && e.progress != null).map((e) => e.progress!);
    expect(progress.length > 3 && progress.every((p, i) => !i || p >= progress[i - 1]), "the progress of the restore", progress);
    expect((await cloud.inside(files)) === sums, "the files came back changed");
    done(`it comes back from the archive with its files, and the app sees how far it is (${progress[0]}% to ${progress.at(-1)}%)`);
    console.log("\n  all passed");
  } catch (e) {
    console.error(`  ✗ ${e instanceof Error ? e.message : e}`);
    console.error(await cloud.machine().catch(() => null), (await cloud.logs("runner")).slice(-2000));
    process.exitCode = 1;
  } finally {
    await session?.end();
    // Only what this run started, by handle.
    driver?.kill();
    await cloud.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

await main();
