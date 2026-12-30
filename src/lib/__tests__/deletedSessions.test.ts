import { beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => {
  (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
  return { rows: {} as Record<string, unknown[]>, asked: [] as (string | null)[], restores: true };
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { workspace: string | null }) => {
    if (cmd === "nyxs_session_restore") return rust.restores;
    if (cmd !== "nyxs_list_deleted_sessions") return null;
    rust.asked.push(args.workspace);
    if (args.workspace === "ssh://off/app") throw new Error("the machine is off");
    return rust.rows[args.workspace ?? "none"] ?? [];
  },
}));
vi.mock("@/lib/projects/projectStore", async (orig) => ({
  ...(await orig<object>()),
  projectById: (id?: string) => (id === "p1" ? { id, name: "Shop" } : undefined),
  projectSessionFolders: () => ["/shop", "/app"],
}));

const { listDeletedSessions, onSessionRestored, restoreSession } = await import("@/lib/sessionStorage");

const row = (id: string, workspace: string, deletedAt: number, meta: Record<string, unknown> = {}) =>
  ({ id, workspace, deletedAt, goneAt: deletedAt + 7, modifiedAt: 1, messageCount: 2, gitBranch: null, meta: JSON.stringify({ title: id, ...meta }) });

beforeEach(() => {
  rust.asked = [];
  rust.rows = {};
});

describe("the sessions that can come back", () => {
  it("are the ones of the app's and the projects' folders and those without one, the last deleted first", async () => {
    const thread = { projectId: "p1", projectRole: "thread" };
    rust.rows = {
      "/app": [row("old", "/app", 1), row("new", "/app", 9)],
      "/shop": [
        row("thread", "/shop", 5, thread),
        row("coordinator", "/shop", 6, { ...thread, projectRole: "coordinator" }),
        row("cloud", "/shop", 7, { ...thread, threadLocation: { kind: "cloud", cloudThreadId: "c" } }),
        row("orphan", "/shop", 8, { ...thread, projectId: "gone" }),
      ],
      none: [row("scratch", "/s/scratch-2026-12-19-3fa2b1", 3)],
    };
    const found = await listDeletedSessions(["/app", null, "ssh://off/app"]);
    expect(found.map((s) => s.id)).toEqual(["new", "thread", "scratch", "old"]);
    expect(found[0]).toMatchObject({ title: "new", workspace: "/app", deletedAt: 9, goneAt: 16 });
    expect(rust.asked).toEqual(["/app", "ssh://off/app", "/shop", null]);
  });

  it("tells who lists them elsewhere once one is back, and not when it isn't", async () => {
    const back = vi.fn();
    const off = onSessionRestored(back);
    rust.restores = false;
    await restoreSession("/shop", "thread");
    expect(back).not.toHaveBeenCalled();
    rust.restores = true;
    await restoreSession("/shop", "thread");
    expect(back).toHaveBeenCalledOnce();
    off();
  });
});
