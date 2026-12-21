// What the movement of the clips costs in the real player, for the limits it was built with (skill
// nyxs-video-editor, "Movement"). Internal: nothing of the app loads it. It opens no window and plays no sound.
//
//   node bench/video-motion.mjs [<runtime folder>]
//
// Without a folder it takes the newest runtime Nyxs has installed: open Nyxs Video once after changing the engine,
// or it measures the one before. It plays the same video still, moving and moving with motion blur, as this computer
// is and with its processor four times slower, about a minute in all. Leave the computer alone meanwhile.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";

const FPS = 60;
const SECS = 7;
const COMP = { width: 1920, height: 1080, fps: FPS, durationInFrames: FPS * 60, background: "#101018", markers: [] };

function newestRuntime() {
  const root = path.join(os.homedir(), ".nyxs", "video-runtime");
  const found = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, "nyxs", "engine", "motionLook.ts")))
    .map((e) => ({ dir: path.join(root, e.name), at: fs.statSync(path.join(root, e.name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  if (!found.length) throw new Error("No installed runtime has the movement yet: open Nyxs Video once with this version, or pass a runtime folder.");
  return found[0].dir;
}

const LOOPS = ["float", "pulse", "breathe", "sway", "shake", "spin", "blink", "jelly", "orbit", "float"];
/** Ten clips and a title of 60 letters, whose entrance lasts what is measured. */
function timeline(moves, blur) {
  const clips = LOOPS.map((kind, i) => ({
    id: `m${i}`, type: "shape", shape: i % 2 ? "circle" : "rect", fill: `hsl(${i * 36} 70% 60%)`, width: 260, height: 260, from: 0, durationInFrames: COMP.durationInFrames,
    transform: { x: 240 + (i % 5) * 360, y: i < 5 ? 300 : 780, scale: 1, rotation: 0 },
    ...(moves ? { motion: { loop: { kind, strength: 0.7 } } } : {}),
  }));
  const title = {
    id: "title", type: "text", from: 0, durationInFrames: COMP.durationInFrames, text: "The quick brown fox jumps over the lazy dog and runs away from it all",
    style: { fontFamily: "sans-serif", fontSize: 64, fontWeight: 800, color: "#fff", align: "center" },
    ...(moves ? { animation: { in: { kind: "slide-up", unit: "letter", durationInFrames: FPS * (SECS + 3), stagger: 0.4, easing: "back-out" } } } : {}),
  };
  const overlay = (c) => ({ id: `t-${c.id}`, name: "", kind: "overlay", clips: [c] });
  return { version: 1, assets: [], compositions: [{ id: "Main", name: "Main", ...COMP, ...(blur ? { motionBlur: 0.5 } : {}), tracks: [...clips, title].map(overlay) }] };
}

function serve(runtime, project, out) {
  const child = spawn(process.execPath, [path.join(runtime, "nyxs", "serve.mjs"), "--project", project, "--outdir", out, "--watch-stdin"], { stdio: ["pipe", "pipe", "inherit"] });
  const port = new Promise((resolve, reject) => {
    let said = "";
    child.stdout.on("data", (d) => {
      const m = /NYXS_PLAYER_PORT=(\d+)/.exec((said += d));
      if (m) resolve(Number(m[1]));
    });
    child.once("exit", (code) => reject(new Error(`The player's server ended (${code}).`)));
  });
  return { child, port };
}

const metrics = async (cdp) => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));

async function measure(page, cdp, doc, slower) {
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await page.evaluate((timeline) => {
    const send = window.nyxsPlayer.send;
    send({ type: "pause" });
    send({ type: "load", timeline, compositionId: "Main" });
    send({ type: "seek", frame: 0 });
  }, doc);
  await page.waitForSelector('[data-nyxs-clip-id="title"]');
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: slower });
  await page.evaluate(() => window.nyxsPlayer.send({ type: "play" }));
  await page.waitForTimeout(1500);
  await cdp.send("HeapProfiler.collectGarbage");
  const before = await metrics(cdp);
  const seen = await page.evaluate(
    (ms) =>
      new Promise((done) => {
        const gaps = [];
        const start = performance.now();
        let last = start;
        const tick = (now) => {
          gaps.push(now - last);
          last = now;
          if (now - start < ms) requestAnimationFrame(tick);
          else done(gaps.slice(1));
        };
        requestAnimationFrame(tick);
      }),
    SECS * 1000,
  );
  const after = await metrics(cdp);
  await cdp.send("HeapProfiler.collectGarbage");
  const kept = await metrics(cdp);
  await page.evaluate(() => window.nyxsPlayer.send({ type: "pause" }));
  const n = seen.length;
  return {
    "pictures a second": Math.round((n * 1000) / seen.reduce((a, b) => a + b, 0)),
    "lost pictures": seen.reduce((lost, g) => lost + Math.max(0, Math.round(g / (1000 / 60)) - 1), 0),
    "longest wait (ms)": Math.round(Math.max(...seen)),
    // React, Remotion and the movement together: the movement is what this has over the still video.
    "script (ms each)": Number((((after.ScriptDuration - before.ScriptDuration) * 1000) / n).toFixed(2)),
    "layout and style (ms each)": Number((((after.LayoutDuration + after.RecalcStyleDuration - before.LayoutDuration - before.RecalcStyleDuration) * 1000) / n).toFixed(2)),
    "memory kept (KB)": Math.round((kept.JSHeapUsedSize - before.JSHeapUsedSize) / 1024),
  };
}

const runtime = process.argv[2] ? path.resolve(process.argv[2]) : newestRuntime();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "nyxs-motion-bench-"));
const project = path.join(work, "video");
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, "timeline.json"), JSON.stringify(timeline(false, false)));
const server = serve(runtime, project, path.join(work, "out"));
let browser;
try {
  const port = await server.port;
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined, args: ["--mute-audio"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.nyxsPlayer, null, { timeout: 60_000 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const rows = {};
  for (const slower of [1, 4]) {
    for (const [name, doc] of [["still", timeline(false, false)], ["moving", timeline(true, false)], ["with motion blur", timeline(true, true)]]) {
      rows[`${name}${slower > 1 ? `, ${slower}x slower` : ""}`] = await measure(page, cdp, doc, slower);
    }
  }
  console.log(`Runtime: ${runtime}`);
  console.table(rows);
  console.log("Wanted: no lost pictures, at most 1 ms of script over the still video (4 ms slower), and memory that doesn't grow.");
} finally {
  await browser?.close();
  server.child.stdin.end();
  server.child.kill();
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
