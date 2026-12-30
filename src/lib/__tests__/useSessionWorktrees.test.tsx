// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Chat } from "@/lib/chatStore";
import type { SessionSummary } from "@/lib/sessionStorage";

const made = vi.fn(async (_ws: string, id: string, branch?: string) => ({ path: `W/${id}`, branch: branch! }));
const removed = vi.fn(async (_ws: string, _path: string, _force: boolean) => {});
vi.mock("@/lib/worktree", () => ({ createSessionWorktree: made, removeSessionWorktree: removed }));
vi.mock("@/lib/workspace", async (load) => ({ ...(await load<object>()), allowWorkspaceAccess: async () => {} }));
const { useSessionWorktrees } = await import("@/lib/useSessionWorktrees");

const DAY = 24 * 60 * 60 * 1000;
const repos = [
  { url: "https://github.com/acme/api", workspace: "/code/api", path: "W/api", branch: "nyxs/s" },
  // An empty repository has no worktree: it is worked in the folder itself, which is the user's.
  { url: "https://github.com/acme/new", workspace: "/code/new", path: "/code/new" },
];
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a session with several repositories", () => {
  it("has the worktrees of all of them made again when it's opened", async () => {
    const chat = { id: "s", title: "", messages: [], workspace: "/code/app", worktree: { path: "W/s", branch: "nyxs/s" }, repos } as Chat;
    renderHook(() => useSessionWorktrees({ activeChat: chat, workspace: null, archivedSessions: [], setChats: () => {} }));
    await waitFor(() => expect(made.mock.calls.map((c) => c.slice(0, 3))).toEqual([["/code/app", "s", "nyxs/s"], ["/code/api", "s", "nyxs/s"]]));
  });

  it("has them removed when it has been archived for long, and never the user's folder", async () => {
    const archived = (id: string, days: number) => ({ id, workspace: "/code/app", worktree: { path: `W/${id}`, branch: "b" }, repos, archivedAt: Date.now() - days * DAY }) as unknown as SessionSummary;
    renderHook(() => useSessionWorktrees({ activeChat: null, workspace: null, archivedSessions: [archived("old", 31), archived("new", 2)], setChats: () => {} }));
    await waitFor(() => expect(removed.mock.calls).toEqual([["/code/app", "W/old", true], ["/code/api", "W/api", true]]));
  });
});
