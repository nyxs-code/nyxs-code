import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../..");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((f) => /\.(tsx?|css)$/.test(f) && !f.includes("__tests__"))
  .sort();
const using = (what: RegExp) =>
  files.flatMap((f) =>
    readFileSync(path.join(SRC, f), "utf8")
      // What a comment says about them doesn't draw one.
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
      .match(what) ? [f.replaceAll("\\", "/")] : [],
  );

/** What the system would draw its own way in the middle of the app. */
describe("the app's own controls", () => {
  it("has no native dropdown: SettingSelect is the only one (skill nyxs-setting-select)", () => {
    expect(using(/<select\b/)).toEqual([]);
  });

  it("never asks for the system's scrollbar, which has arrows (skill nyxs-scrollbars)", () => {
    expect(using(/scrollbar-width:\s*(?!none)\w|scrollbar-color/)).toEqual([]);
  });
});
