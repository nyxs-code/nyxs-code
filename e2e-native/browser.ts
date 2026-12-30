// The agent's tools on a website of the built-in browser, in the real app: what a page's bridge
// and WebView2's DevTools protocol do for them (src-tauri/src/preview_*.rs), with a frame of another
// site in it. The same tools drive the browser of a cloud computer, tested in nyxs-backend
// (cloud-runner/pc/test/nyxs.test.mjs). Under a minute once built. See e2e-native/README.md.
//
//   node e2e-native/browser.ts             build the test app, then run
//   node e2e-native/browser.ts --no-build

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { APP_EXE, build } from "./build.mjs";
import { nativeDriver } from "./drivers.mjs";
import { Session, startDriver } from "./webdriver.ts";

const TAB = "e2e-tab";

const site = (page: (path: string) => string) =>
  new Promise<{ port: number; close: () => void }>((resolve) => {
    const server = createServer((req, res) => {
      const body = page(req.url ?? "/");
      res.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(body);
    });
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as AddressInfo).port, close: () => server.close() }));
  });

async function main() {
  if (process.platform !== "win32") return console.log("Windows only.");
  if (!process.argv.includes("--no-build")) build();
  if (!existsSync(APP_EXE)) throw new Error(`${APP_EXE} is missing: run without --no-build.`);
  const root = mkdtempSync(path.join(tmpdir(), "nyxs-e2e-browser-"));
  const inner = await site(() => `<title>Pay</title><label>Card <input id=card></label><button onclick="console.log('paid ' + card.value); document.title = 'paid'; this.textContent = 'Paid ' + card.value">Pay</button>`);
  const outer = await site((p) =>
    p === "/"
      ? `<title>Shop</title><h1>Shop</h1><label>Name <input id=name></label><button id=go onclick="out.textContent = 'Hello ' + document.getElementById('name').value + ' ' + event.isTrusted; console.log('greeted'); fetch('/none')">Greet</button><p id=out role=status></p><a href="/next">Next</a><iframe name=pay width=400 height=120 src="http://localhost:${inner.port}/"></iframe>`
      : p === "/next" ? "<title>Next</title><h1>Next page</h1>" : "",
  );
  let driver: ChildProcess | null = null;
  let session: Session | null = null;
  const done = (what: string) => console.log(`  ✓ ${what}`);
  try {
    driver = await startDriver(root, await nativeDriver());
    session = await Session.start(APP_EXE);
    const s = session;
    await s.waitFor("the app", "return !!window.__TAURI_INTERNALS__ && document.readyState === 'complete'", 60_000);
    const invoke = async <T,>(cmd: string, args: object): Promise<T> => {
      const r = await s.executeAsync<{ ok?: T; err?: string }>(
        `const [cmd, args, done] = arguments; window.__TAURI_INTERNALS__.invoke(cmd, args).then((v) => done({ ok: v ?? null }), (e) => done({ err: typeof e === "string" ? e : JSON.stringify(e) }));`,
        cmd,
        args,
      );
      if (r.err) throw new Error(`${cmd}: ${r.err}`);
      return r.ok as T;
    };
    const run = (cmd: string, args: object = {}) => invoke<string>("preview_agent_run", { tab: TAB, cmd, args, timeoutMs: 20_000 });
    const refOf = (text: string, line: RegExp) => /\[ref=(\S+?)\]/.exec(text.split("\n").find((l) => line.test(l)) ?? "")?.[1];

    const url = `http://127.0.0.1:${outer.port}/`;
    await invoke("preview_open", { tab: TAB, url, x: 0, y: 0, width: 900, height: 600 });
    await s.waitFor("the page", `const T = window.__TAURI_INTERNALS__; T.invoke("preview_agent_status", { tab: "${TAB}" }).then((v) => { window.__at = v; }, () => {}); return window.__at?.title === "Shop" && window.__at.state === "complete"`, 40_000);

    let page = "";
    for (let i = 0; i < 20 && !/Card/.test(page); i++) page = await run("snapshot", { area: "page" });
    const [name, card, pay] = [refOf(page, /textbox "Name"/), refOf(page, /textbox "Card"/), refOf(page, /button "Pay"/)];
    assert.match(card ?? "", /^f\d+:e\d+$/, page);
    done("the snapshot reads the page and the frame of another site in it");

    await run("fill", { ref: name, value: "Ana" });
    assert.match(await run("click", { selector: "#go" }), /Hello Ana true/, "the click wasn't a real one");
    assert.match(await run("find", { query: "card" }), new RegExp(`${card}`));
    await run("fill", { ref: card, value: "42" });
    assert.match(await run("click", { ref: pay }), /Paid 42/);
    done("it types and clicks in both");

    assert.match(await run("console", {}), /\[log\] greeted[\s\S]*none -> 404/);
    const requests = await run("network", {});
    assert.match(requests, /GET \S+\/none \[fetch\] -> 404/);
    assert.match(await run("network", { id: /id (\S+): GET \S+\/ \[document\]/.exec(requests)![1] }), /Response body:[\s\S]*<h1>Shop/);
    assert.equal(await run("eval", { expression: "document.title", frame: String(inner.port) }), '"paid"');
    assert.match(await run("console", { frame: String(inner.port) }), /paid 42/);
    assert.match(await run("profile", { seconds: 1 }), /the page http/);
    done("console, requests, code and a profile, in the page and in the frame");

    assert.match(await run("viewport", { width: 375, height: 812, mobile: false }), /375x812\. It stays/);
    assert.equal(await run("eval", { expression: "innerWidth" }), "375");
    await run("viewport", { reset: true });
    assert.notEqual(await run("eval", { expression: "innerWidth" }), "375");
    const passwords = await invoke<{ filled: number; checked: boolean }>("preview_passwords", { tab: TAB, site: null, text: null });
    assert.deepEqual([passwords.filled, passwords.checked], [0, true]);
    assert.match(await run("click", { ref: refOf(page, /link "Next"/) }), /^Done\. The page navigated to \S+\/next\.$/);
    assert.match(await run("snapshot"), /Next page/);
    done("the screen's size, the passwords' check and a link to another page");
    console.log("\n  all passed");
  } catch (e) {
    console.error(`  ✗ ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  } finally {
    await session?.end();
    driver?.kill();
    inner.close();
    outer.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

await main();
