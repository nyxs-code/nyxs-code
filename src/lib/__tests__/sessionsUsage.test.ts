import { beforeAll, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ipc", () => ({ invoke }));

let readSessionsUsage: typeof import("@/lib/sessionStorage").readSessionsUsage;

type Args = { workspace: string; sessionIds: string[] };
const spent = (model: string) => ({ model, replies: [] });

beforeAll(async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  ({ readSessionsUsage } = await import("@/lib/sessionStorage"));
});

beforeEach(() => {
  invoke.mockReset();
});

it("reads each project's sessions in batches and answers in the order asked", async () => {
  invoke.mockImplementation(async (_cmd: string, { workspace, sessionIds }: Args) => sessionIds.map((id) => spent(`${workspace}/${id}`)));
  const sessions = Array.from({ length: 60 }, (_, i) => ({ id: `s${i}`, workspace: i % 2 ? "ssh://host/b" : "C:\\a" }));
  expect(await readSessionsUsage(sessions)).toEqual(sessions.map((s) => spent(`${s.workspace}/${s.id}`)));
  expect(invoke.mock.calls.map(([cmd, a]) => [cmd, a.workspace, a.sessionIds.length])).toEqual([
    ["nyxs_sessions_usage", "C:\\a", 25],
    ["nyxs_sessions_usage", "C:\\a", 5],
    ["nyxs_sessions_usage", "ssh://host/b", 25],
    ["nyxs_sessions_usage", "ssh://host/b", 5],
  ]);
});

it("leaves out what can't be read and keeps the rest", async () => {
  invoke.mockImplementation(async (_cmd: string, { workspace, sessionIds }: Args) => {
    if (workspace === "ssh://down") throw new Error("no answer");
    return sessionIds.map((id) => (id === "gone" ? null : spent(id)));
  });
  const read = await readSessionsUsage([
    { id: "a", workspace: "ssh://down" },
    { id: "gone", workspace: "C:\\a" },
    { id: "b" },
    { id: "c", workspace: "C:\\a" },
  ]);
  expect(read).toEqual([null, null, null, spent("c")]);
});
