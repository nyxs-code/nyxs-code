import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, type Plugin, type Rolldown } from "vite";
import config from "../../../vite.config";

// The start-up splash's paper must be painted without waiting for the app: a stylesheet in the head
// holds back the page's first paint until it has loaded, two seconds on a PC just turned on. Vite puts
// it there, and `nyxs-splash-first` (vite.config.ts) takes it out.

const ROOT = path.resolve(import.meta.dirname, "../../..");
let dir: string;
let html: string;

/** The app's own plugin, as its configuration has it: out of there, the test fails. */
async function splashFirst(): Promise<Plugin> {
  const flat = async (p: unknown): Promise<unknown[]> => {
    const value = await p;
    return Array.isArray(value) ? (await Promise.all(value.map(flat))).flat() : [value];
  };
  const found = ((await flat(config.plugins)) as (Plugin | null)[]).find((p) => p?.name === "nyxs-splash-first");
  if (!found) throw new Error("vite.config.ts doesn't have nyxs-splash-first");
  return found;
}

// The real index.html, built by Vite with two small modules in place of the whole app.
beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nyxs-splash-first-")));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write("index.html", fs.readFileSync(path.join(ROOT, "index.html"), "utf8"));
  write("src/index.css", "body { color: red }");
  write("src/main.tsx", 'import "./index.css";');
  write("src/lib/inkSplash/page.ts", "console.log(1);");
  const out = (await build({
    root: dir,
    configFile: false,
    logLevel: "silent",
    publicDir: path.join(ROOT, "public"),
    plugins: [await splashFirst()],
    build: { write: false },
  })) as Rolldown.RolldownOutput;
  const page = out.output.find((o) => o.fileName === "index.html");
  html = page?.type === "asset" ? String(page.source) : "";
}, 30_000);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the built index.html", () => {
  it("has no stylesheet before the splash, so its paper is painted at once", () => {
    const splash = html.indexOf('id="nyxs-splash"');
    expect(splash).toBeGreaterThan(0);
    expect(html.slice(0, splash)).not.toMatch(/rel="stylesheet"/);
  });

  it("has the app's stylesheet once, between the splash and the app", () => {
    expect(html.match(/rel="stylesheet"/g)).toHaveLength(1);
    const sheet = html.indexOf('rel="stylesheet"');
    expect(sheet).toBeGreaterThan(html.indexOf('id="nyxs-splash"'));
    expect(sheet).toBeLessThan(html.indexOf('<div id="root">'));
  });
});
