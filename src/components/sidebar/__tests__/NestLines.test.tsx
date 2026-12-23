// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NestLines } from "@/components/sidebar/NestLines";
import { nestSessions } from "@/lib/sessionTree";

afterEach(cleanup);

/** Where the lines that run the whole height of a row are, and where its bend is. */
const linesOf = (depth: number, last: boolean, through: number[]) => {
  const { container } = render(<NestLines depth={depth} last={last} through={through} indent={14} />);
  const spans = [...container.querySelectorAll("span")];
  const lefts = (cls: string) => spans.filter((s) => s.classList.contains(cls)).map((s) => s.style.left);
  return { full: lefts("h-full"), bend: lefts("h-1/2") };
};

describe("NestLines", () => {
  it("keeps the first session's line going past a session nested deeper", () => {
    // Hola started two sessions, and the first of them started another.
    const rows = nestSessions([{ id: "hola" }, { id: "first", parentId: "hola" }, { id: "deeper", parentId: "first" }, { id: "second", parentId: "hola" }]);
    expect(rows.map((r) => [r.item.id, linesOf(r.depth, r.last, r.through)])).toEqual([
      ["hola", { full: [], bend: [] }],
      ["first", { full: ["16px"], bend: ["16px"] }],
      ["deeper", { full: ["16px"], bend: ["30px"] }],
      ["second", { full: [], bend: ["16px"] }],
    ]);
  });
});
