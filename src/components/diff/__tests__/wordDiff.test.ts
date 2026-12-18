import { describe, expect, it } from "vitest";
import { pairChanges } from "../wordDiff";
import type { Row } from "../parse";

const del = (text: string): Row => ({ type: "del", text });
const add = (text: string): Row => ({ type: "add", text });
const ctx = (text: string): Row => ({ type: "context", text });
const minified = (name: string, words: number) => Array.from({ length: words }, (_, i) => `${name}${i}`).join(",");

describe("pairChanges", () => {
  it("marks both lines of each pair and leaves the extra ones alone", () => {
    const rows = [ctx("a"), del("let x = 1;"), del("let yy = 1;"), add("let x = 2;"), add("let yy = 2;"), add("extra()")];
    const marks = pairChanges(rows);
    expect(marks.size).toBe(4);
    expect(marks.get(rows[1])).toEqual([[8, 9]]);
    expect(marks.get(rows[3])).toEqual([[8, 9]]);
    expect(marks.get(rows[2])).toEqual([[9, 10]]);
    expect(marks.get(rows[4])).toEqual([[9, 10]]);
  });

  it("doesn't mark a line rewritten end to end", () => {
    expect(pairChanges([del(minified("a", 30)), add(minified("b", 30))]).size).toBe(0);
  });

  it("marks a small change in a long line", () => {
    const text = minified("a", 20_000);
    const rows = [del(text), add(text.replace("a3,", "x,"))];
    const at = text.indexOf("a3,");
    expect(pairChanges(rows).get(rows[0])).toEqual([[at, at + 2]]);
  });

  it("keeps the marks of normal lines in a file with many long ones", () => {
    const long = Array.from({ length: 30 }, () => [del(minified("a", 2_000)), add(minified("b", 2_000)), ctx("")]).flat();
    const rows = [...long, del("let x = 1;"), add("let x = 2;")];
    expect([...pairChanges(rows).keys()]).toEqual(rows.slice(-2));
  });
});
