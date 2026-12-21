import { describe, expect, it } from "vitest";
import { lockedWhy, shareLockedCopy } from "../shareMeta";

const board = { id: "b1", kind: "artboard", name: "Planes", x: 0, y: 0 };

describe("shareLockedCopy", () => {
  it("reads as locked with its reason, but a duplicate, a clone or the saved JSON never carry it", () => {
    const locked = shareLockedCopy(board, "Only Ana can edit this part");
    expect((locked as { locked?: boolean }).locked).toBe(true);
    expect(lockedWhy(locked, "Locked: unlock first")).toBe("Only Ana can edit this part");

    const duplicate = { ...locked, id: "b2" };
    expect("locked" in duplicate).toBe(false);
    expect(structuredClone(locked)).not.toHaveProperty("locked");
    const saved = JSON.parse(JSON.stringify({ pages: [{ items: [locked] }] })) as { pages: { items: object[] }[] };
    expect(saved.pages[0].items[0]).toEqual(board);
  });

  it("keeps a lock the user set themselves, in the copy and in what is saved", () => {
    const own = { ...board, locked: true };
    const copy = shareLockedCopy(own, "Only Ana can edit this part");
    expect(JSON.parse(JSON.stringify(copy))).toEqual(own);
    expect({ ...copy }).toHaveProperty("locked", true);
  });

  it("an own locked:false doesn't hide the share lock", () => {
    const copy = shareLockedCopy({ ...board, locked: false }, "Only Ana can edit this part");
    expect((copy as { locked?: boolean }).locked).toBe(true);
    expect(JSON.parse(JSON.stringify(copy))).not.toHaveProperty("locked");
  });

  it("without a share lock, the editor's own words", () => {
    expect(lockedWhy({ ...board, locked: true }, "Locked: unlock first")).toBe("Locked: unlock first");
  });
});
