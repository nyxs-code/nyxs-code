import { describe, expect, it, vi } from "vitest";
import type { CloudList } from "@/lib/cloud/cloudSessions";
import type { CloudSessionRow } from "@/lib/cloud/cloudSessionsApi";
import { buildRecentsGroups, DEFAULT_RECENTS_FILTER } from "@/lib/recentsFilter";

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
const { cloudNews } = await import("@/lib/cloud/useCloudApp");
const { cloudSummaryOf } = await import("@/lib/cloud/cloudChat");
const { repoKey } = await import("@/lib/cloud/repoKey");

const row = (id: string, over: Partial<CloudSessionRow> = {}): CloudSessionRow => ({
  id, title: id, status: "working", detail: null, preview: null, model: null, repo: null, branch: null, archived: false, questions: [],
  lastSeq: 1, rev: 1, createdAt: "2026-12-17T10:00:00.000Z", updatedAt: "2026-12-17T10:00:00.000Z", lastDevice: "Casa", ...over,
});
const list = (rows: CloudSessionRow[], over: Partial<CloudList> = {}): CloudList => ({ access: "yes", loaded: true, fresh: true, rows, machine: null, ...over });

describe("what the end of a turn in the cloud tells", () => {
  const news = (was: CloudList, now: CloudList) => cloudNews(was, now, "Casa").map(({ row: r, tell }) => [r.id, tell]);

  it("tells on the device it was written from, and marks it unread on the others", () => {
    const was = list([row("mine"), row("theirs", { lastDevice: "Trabajo" }), row("still")]);
    const now = list([row("mine", { status: "done" }), row("theirs", { status: "needs_input", lastDevice: "Trabajo" }), row("still")]);
    expect(news(was, now)).toEqual([["mine", true], ["theirs", false]]);
    // Told once.
    expect(news(now, now)).toEqual([]);
  });

  it("only marks what ended while this PC was off", () => {
    expect(news(list([row("mine")], { fresh: false }), list([row("mine", { status: "failed" })]))).toEqual([["mine", false]]);
  });

  it("says nothing of a stop, of one seen for the first time or of an archived one", () => {
    const was = list([row("stopped"), row("old")]);
    expect(news(was, list([row("stopped", { status: "stopped" }), row("new", { status: "done" }), row("old", { status: "done", archived: true })]))).toEqual([]);
    expect(news(list([], { loaded: false }), list([row("a", { status: "done" })]))).toEqual([]);
  });
});

describe("where its sessions show in Recents", () => {
  it("is under this PC's folder of the repository, or under its name", () => {
    const folders = new Map([[repoKey("git@github.com:Acme/App.git"), "/code/app"]]);
    const of = (url?: string) => cloudSummaryOf(row(url ?? "none", { repo: url ? { url } : null }), (key) => folders.get(key));
    const sessions = [of("https://github.com/acme/app"), of("https://github.com/acme/other.git"), of()];
    const groups = buildRecentsGroups(sessions, [], DEFAULT_RECENTS_FILTER, 0);
    expect(groups.map((g) => [g.label, g.workspace, g.items.length])).toEqual([["app", "/code/app", 1], ["other", undefined, 1], [expect.any(String), undefined, 1]]);
  });

  it("is under the folder of the cloud computer it was started in", () => {
    const folder = "cloud://home/nyxs/projects/app";
    const of = (id: string, at: string | null) => cloudSummaryOf(row(id, { folder: at }), () => undefined);
    const groups = buildRecentsGroups([of("a", "/home/nyxs/projects/app"), of("b", "/home/nyxs/projects/app"), of("c", null)], [], DEFAULT_RECENTS_FILTER, 0);
    expect(groups.map((g) => [g.label, g.workspace, g.items.length])).toEqual([["app", folder, 2], [expect.any(String), undefined, 1]]);
  });

  it("knows a repository however its address is written", () => {
    for (const url of ["https://github.com/acme/app", "https://github.com/Acme/App.git/", "git@github.com:acme/app.git", "ssh://git@github.com/acme/app"]) expect(repoKey(url)).toBe("github.com/acme/app");
  });
});
