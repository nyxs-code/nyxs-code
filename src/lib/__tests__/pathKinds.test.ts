import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@/lib/ipc", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

const { pathKind } = await import("@/lib/filePaths");

beforeEach(() => {
  invoke.mockReset();
});

describe("what the paths of a reply are", () => {
  it("asks for all of them in one call, each once", async () => {
    invoke.mockImplementation(async (_cmd: string, { paths }: { paths: string[] }) => paths.map((p) => (p.endsWith("/") ? "dir" : p.includes("no") ? "none" : "file")));
    const found = await Promise.all(["/w/a.ts", "/w/src/", "/w/no.ts", "/w/a.ts"].map(pathKind));
    expect(found).toEqual(["file", "dir", "none", "file"]);
    expect(invoke.mock.calls).toEqual([["agent_path_kinds", { paths: ["/w/a.ts", "/w/src/", "/w/no.ts"] }]]);
    // The next reply's go in another.
    expect(await pathKind("/w/b.ts")).toBe("file");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("takes them for nothing when they can't be looked up", async () => {
    invoke.mockRejectedValue(new Error("off"));
    expect(await Promise.all(["/w/c.ts", "/w/d.ts"].map(pathKind))).toEqual(["none", "none"]);
  });
});
