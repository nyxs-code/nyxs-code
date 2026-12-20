import { describe, expect, it } from "vitest";
import { viewGroups } from "../viewItems";

const ids = (started: boolean, hasPlan?: boolean) => viewGroups(started, hasPlan).flat().map((v) => v.id);

describe("viewGroups", () => {
  it("offers the Plan view only once the session has a plan", () => {
    expect(ids(true)).not.toContain("plan");
    expect(ids(true, false)).not.toContain("plan");
    expect(ids(true, true)).toContain("plan");
  });

  it("offers nothing about the chat before its first message, a plan included", () => {
    expect(ids(false, true)).toEqual(["preview", "files", "terminal", "room"]);
  });

  it("leaves out a group with nothing in it", () => {
    expect(viewGroups(false).every((group) => group.length > 0)).toBe(true);
  });
});
