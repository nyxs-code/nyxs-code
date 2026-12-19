// The microphone after the user refused it once, in the real WebView2: the refusal is kept in the
// profile and WebView2 answers with it without asking. Pressing dictation must bring the question
// back. The question itself is WebView2's own window, which WebDriver can't press: here it shows as
// a permission that is "prompt" again and a microphone that waits for an answer.
// Windows only. See e2e-native/README.md.
//
//   node e2e-native/mic.ts             build the test app, then run
//   node e2e-native/mic.ts --no-build

import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { APP_EXE, SERVER_PORT, build } from "./build.mjs";
import { nativeDriver } from "./drivers.mjs";
import { FakeServer } from "./fakeServer.ts";
import { Session, sessionToken, startDriver } from "./webdriver.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const STATE = `const done = arguments[arguments.length - 1];
  navigator.permissions.query({ name: "microphone" }).then((s) => done(s.state), (e) => done(String(e)));`;

async function open(webviewData: string): Promise<Session> {
  const s = await Session.start(APP_EXE, webviewData);
  await s.waitFor("the app to load", "return !!window.__TAURI_INTERNALS__ && location.protocol.startsWith('http') && document.readyState === 'complete'", 60_000);
  await s.executeAsync<unknown>(
    `const [token, done] = arguments;
     window.__TAURI_INTERNALS__.invoke("nyxs_secret_set", { account: "auth:session", secret: token }).then(() => localStorage.setItem("nyxs.language.v1", "en-US")).then(() => done(true), (e) => done(String(e)));`,
    sessionToken(),
  );
  await s.execute("location.reload()");
  await s.waitFor("the app to load again", "return !!window.__TAURI_INTERNALS__ && document.readyState === 'complete'", 60_000);
  return s;
}

/** The app's WebView2 preferences, where a permission's answer is kept. */
function preferences(dir: string): string {
  const found = readdirSync(dir, { recursive: true, encoding: "utf8" }).find((f) => f.replaceAll("\\", "/").endsWith("EBWebView/Default/Preferences"));
  if (!found) throw new Error(`No WebView2 preferences in ${dir}`);
  return path.join(dir, found);
}

async function main() {
  if (process.platform !== "win32") return console.log("Windows only.");
  if (!process.argv.includes("--no-build")) build();
  if (!existsSync(APP_EXE)) throw new Error(`${APP_EXE} is missing: run without --no-build.`);
  const root = mkdtempSync(path.join(tmpdir(), "nyxs-e2e-mic-"));
  const dataDir = path.join(root, "data");
  const webviewData = path.join(root, "profile");
  mkdirSync(dataDir, { recursive: true });

  const server = new FakeServer();
  let driver: ChildProcess | null = null;
  let session: Session | null = null;
  try {
    await server.start(SERVER_PORT);
    driver = await startDriver(dataDir, await nativeDriver());
    session = await open(webviewData);
    const origin = await session.execute<string>("return location.origin");
    await session.end();
    session = null;
    await sleep(3_000);

    const file = preferences(webviewData);
    const prefs = JSON.parse(readFileSync(file, "utf8"));
    const exceptions = (((prefs.profile ??= {}).content_settings ??= {}).exceptions ??= {});
    exceptions.media_stream_mic = { [`${origin}:80,*`]: { last_modified: "13400000000000000", setting: 2 } };
    writeFileSync(file, JSON.stringify(prefs));

    session = await open(webviewData);
    const before = await session.executeAsync<string>(STATE);
    if (before !== "denied") throw new Error(`The refusal wasn't kept: ${before}`);
    const direct = await session.executeAsync<string>(
      "const done = arguments[arguments.length - 1]; navigator.mediaDevices.getUserMedia({ audio: true }).then(() => done('opened'), (e) => done(e.name));",
    );
    if (direct !== "NotAllowedError") throw new Error(`WebView2 didn't refuse by itself: ${direct}`);
    console.log("✓ WebView2 keeps the refusal and answers with it without asking");

    await session.execute(`
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.__mic = [];
      navigator.mediaDevices.getUserMedia = (c) => {
        const ask = { state: "waiting" };
        window.__mic.push(ask);
        const p = real(c);
        p.then(() => (ask.state = "opened"), (e) => (ask.state = e.name + ": " + e.message));
        return p;
      };`);
    // A new profile starts on the welcome steps.
    const skip = await session.button("Skip", 20_000).catch(() => null);
    if (skip) await session.click(skip);
    await session.waitFor("dictation to start", `
      const b = document.querySelector('button[aria-label="Hold to record"]');
      if (!b) return false;
      b.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      return true;`);
    await session.waitFor("the microphone to be asked for", "return window.__mic.length > 0");
    await sleep(3_000);
    const asks = await session.execute<{ state: string }[]>("return window.__mic");
    const after = await session.executeAsync<string>(STATE);
    if (asks.length !== 1 || asks[0].state !== "waiting" || after !== "prompt") throw new Error(`Not asked again: ${JSON.stringify({ asks, after })}`);
    console.log("✓ pressing dictation asks the user again");
  } finally {
    await session?.end();
    driver?.kill();
    await server.stop();
    // WebView2 lets go of its profile some seconds after the app ends.
    for (let left = 20; left > 0; left--) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch (e) {
        if (left === 1) console.warn(`${root} wasn't deleted: ${String(e)}`);
        await sleep(500);
      }
    }
  }
}

await main();
