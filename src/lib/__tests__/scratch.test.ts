import { describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/lib/ipc", () => ({ invoke: async () => `C:\\home\\.nyxs\\scratch\\scratch-2026-12-19-00000${++made.n}` }));

import { chosenFolder, isFreshScratch, isScratchFolder, newScratchFolder, scratchTaken } from "@/lib/scratch";

describe("the folder of a session that starts from scratch", () => {
  it("is one until a session takes it, however many times the message is tried", async () => {
    const folder = await newScratchFolder();
    expect(await newScratchFolder()).toBe(folder);
    expect(isFreshScratch(folder)).toBe(true);
    scratchTaken(folder);
    expect(isFreshScratch(folder)).toBe(false);
    expect(await newScratchFolder()).not.toBe(folder);
  });

  it("isn't one the user chose", () => {
    const own = "/home/ana/.nyxs/accounts/4242/scratch/scratch-2026-12-19-3fa2b1";
    expect(isScratchFolder(own)).toBe(true);
    expect(chosenFolder(own)).toBeNull();
    for (const theirs of ["C:\\code\\scratch", "/home/ana/scratch-notes", `${own}/app`]) expect(chosenFolder(theirs)).toBe(theirs);
    expect(chosenFolder(null)).toBeNull();
  });
});
