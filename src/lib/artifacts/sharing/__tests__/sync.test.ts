// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { artifactById, deleteArtifact, normalizeArtifact, readArtifactPage, resetArtifactsForTests, saveArtifact, updateArtifactPage } from "../../artifactStore";
import { notifyArtifactPartWrite } from "../../artifactWrites";
import { artifactToolFor } from "../../artifactTools";
import { createBoardPage, localDesignForTests, openDesign, resetDesignForTests } from "../../design/designStore";
import type { Artifact } from "../../types";
import { acceptInvite, isSharedWithMe, leaveArtifact, lockPickedElement, onShareSyncError, shareArtifact, shareRole, type ShareSyncError } from "..";
import { flushSharingPushes, resetSharingForTests, setSharingForTests, sharingSettled, watchSharedArtifact, startAccountSync } from "../sync";
import { ANA, FakeServer, ME } from "./fakeServer";

const PAGE = ["<!doctype html>", "<html><body>", "<h1>Plan</h1>", "<p>one</p>", "<p>two</p>", "<p>three</p>", "<p>four</p>", "<p>five</p>", "</body></html>"].join("\n");

let server: FakeServer;
let errors: ShareSyncError[];
let offErrors: () => void;

const local = (id: string, extra: Partial<Artifact> = {}): Artifact => ({ id, name: "Plan", type: "document", createdAt: 1, updatedAt: 1, openedAt: 1, version: 1, ...extra });

/** A local artifact that already follows `remote` on the server, at version 1 of its page. */
function sharedLocal(remoteId: string, role: "owner" | "editor" | "viewer" = "editor", page = PAGE): Artifact {
  const a = local(`shared-${remoteId}`, { share: { remoteId, role, owner: role === "owner" ? ME : ANA, versions: { page: 1 } } });
  resetArtifactsForTests([a], [], { [a.id]: [page] });
  return a;
}

beforeEach(() => {
  resetArtifactsForTests();
  resetDesignForTests();
  resetSharingForTests();
  server = new FakeServer();
  setSharingForTests({ api: server.api(), userId: ME.id, retryMs: 1 });
  errors = [];
  offErrors = onShareSyncError((e) => errors.push(e));
});

afterEach(() => {
  offErrors();
  resetSharingForTests();
});

describe("an artifact's share field", () => {
  it("is kept by normalizeArtifact, and dropped when it isn't whole", () => {
    const share = { remoteId: "r1", role: "editor", owner: { id: 9, email: "ana@x.dev", name: "Ana" }, versions: { page: 3, junk: "x" }, deletedAt: null };
    expect(normalizeArtifact({ id: "a", share })?.share).toEqual({ remoteId: "r1", role: "editor", owner: { id: 9, email: "ana@x.dev", name: "Ana" }, versions: { page: 3 } });
    expect(normalizeArtifact({ id: "a", share: { remoteId: "r1", role: "boss", owner: { id: 9 } } })?.share).toBeUndefined();
    expect(normalizeArtifact({ id: "a" })?.share).toBeUndefined();
  });

  it("gives the role", () => {
    expect(shareRole(local("a"))).toBeNull();
    const a = sharedLocal("r1", "viewer");
    expect(shareRole(a)).toBe("viewer");
    expect(isSharedWithMe(a)).toBe(true);
    expect(isSharedWithMe(sharedLocal("r1", "owner"))).toBe(false);
  });
});

describe("publishing and inviting", () => {
  it("uploads the page once, keeps the server's id and sends the invitations", async () => {
    resetArtifactsForTests([local("a1")], [], { a1: [PAGE] });
    const out = await shareArtifact("a1", { emails: ["ana@x.dev", " ana@x.dev ", ""], role: "editor", preview: true, message: " hi " });
    expect(out).toEqual({ mailed: true });
    const [create] = server.named("create");
    expect(create.args[0]).toEqual({ name: "Plan", kind: "document", parts: [{ part: "page", content: PAGE }] });
    const a = artifactById("a1")!;
    expect(a.share).toMatchObject({ role: "owner", owner: ME, versions: { page: 1 } });
    expect(server.named("invite")[0].args[1]).toEqual({ emails: ["ana@x.dev"], role: "editor", message: "hi", preview: true, lang: "en-US" });
    await shareArtifact("a1", { emails: ["luis@x.dev"], role: "viewer", preview: false });
    expect(server.named("create")).toHaveLength(1);
  });

  it("uploads a design as its design, artboards and main page", async () => {
    resetArtifactsForTests([local("d1", { type: "design" })], [], { d1: ["<main>"] });
    localDesignForTests("d1", JSON.stringify({ pages: [{ id: "p1", name: "Page 1", items: [{ kind: "artboard", id: "main", source: "main", title: "A", x: 0, y: 0, w: 800, h: 600 }, { kind: "artboard", id: "b2", source: "board", title: "B", x: 900, y: 0, w: 800, h: 600 }] }], comments: [] }));
    await openDesign("d1");
    await createBoardPage("b2", '<img src="assets/img-1.png">');
    await sharingSettled();
    await shareArtifact("d1", { emails: ["ana@x.dev"], role: "editor", preview: false });
    const parts = (server.named("create")[0].args[0] as { parts: { part: string }[] }).parts.map((p) => p.part);
    // The picture's bytes only exist in the app (outside it there's nothing to read): it's listed, not sent.
    expect(parts).toEqual(["board:main", "design", "board:b2"]);
  });
});

describe("pushing local writes", () => {
  it("sends a page write with the version it started from; never one of an unshared artifact", async () => {
    server.add({ id: "r1", parts: { page: PAGE } });
    sharedLocal("r1");
    await updateArtifactPage("shared-r1", PAGE.replace("one", "ONE"));
    await sharingSettled();
    const put = server.named("putPart");
    expect(put).toHaveLength(1);
    expect(put[0].args.slice(1, 3)).toEqual(["page", 1]);
    expect(server.artifacts.get("r1")!.parts.get("page")).toEqual({ version: 2, content: PAGE.replace("one", "ONE") });

    resetArtifactsForTests([local("a2")], [], { a2: [PAGE] });
    await updateArtifactPage("a2", "<p>x</p>");
    await sharingSettled();
    expect(server.named("putPart")).toHaveLength(1);
  });

  it("waits for a pause in the design editor's saves and sends the last one", async () => {
    server.add({ id: "r1", kind: "design", parts: { design: "{}" } });
    resetArtifactsForTests([local("shared-r1", { type: "design", share: { remoteId: "r1", role: "editor", owner: ANA, versions: { design: 1 } } })]);
    for (const n of [1, 2, 3]) notifyArtifactPartWrite({ id: "shared-r1", part: "design", content: JSON.stringify({ n }), frequent: true });
    await sharingSettled();
    expect(server.named("putPart")).toHaveLength(0);
    await flushSharingPushes();
    const put = server.named("putPart");
    expect(put).toHaveLength(1);
    expect(put[0].args[3]).toBe(JSON.stringify({ n: 3 }));
  });

  it("doesn't push for a viewer", async () => {
    server.add({ id: "r1", role: "viewer", parts: { page: PAGE } });
    sharedLocal("r1", "viewer");
    await updateArtifactPage("shared-r1", "<p>mine</p>");
    await flushSharingPushes();
    expect(server.named("putPart")).toHaveLength(0);
  });

  it("puts the user's change on top of someone else's (409), and shows the merge", async () => {
    server.add({ id: "r1", parts: { page: PAGE } });
    sharedLocal("r1");
    // This run saw version 1 when the artifact was opened.
    const stop = watchSharedArtifact("shared-r1");
    server.push("r1", "hello", { rev: 1, presence: [] });
    await sharingSettled();
    server.artifacts.get("r1")!.parts.set("page", { version: 2, content: PAGE.replace("<h1>Plan</h1>", "<h1>Their plan</h1>") });
    await updateArtifactPage("shared-r1", PAGE.replace("<p>five</p>", "<p>FIVE</p>"));
    await flushSharingPushes();
    const merged = PAGE.replace("<h1>Plan</h1>", "<h1>Their plan</h1>").replace("<p>five</p>", "<p>FIVE</p>");
    expect(server.artifacts.get("r1")!.parts.get("page")).toEqual({ version: 3, content: merged });
    expect(await readArtifactPage("shared-r1")).toBe(merged);
    expect(errors).toEqual([]);
    stop();
  });

  it("shows theirs and says so when the change can't be put on top", async () => {
    server.add({ id: "r1", parts: { page: PAGE } });
    sharedLocal("r1");
    const stop = watchSharedArtifact("shared-r1");
    server.push("r1", "hello", { rev: 1, presence: [] });
    await sharingSettled();
    const theirs = PAGE.replace("<p>three</p>", "<p>their three</p>");
    server.artifacts.get("r1")!.parts.set("page", { version: 2, content: theirs });
    await updateArtifactPage("shared-r1", PAGE.replace("<p>three</p>", "<p>my three</p>"));
    await flushSharingPushes();
    expect(server.artifacts.get("r1")!.parts.get("page")!.content).toBe(theirs);
    expect(await readArtifactPage("shared-r1")).toBe(theirs);
    expect(errors.map((e) => (e.error as { key?: string }).key)).toEqual(["sharedArtifactConflict"]);
    stop();
  });
});

describe("the agent's update_artifact on a shared artifact", () => {
  const update = artifactToolFor("update_artifact")!;

  it("writes on the server first and re-runs its edits on a newer page (409)", async () => {
    server.add({ id: "r1", parts: { page: PAGE } });
    sharedLocal("r1");
    let once = true;
    server.beforePut = () => {
      if (!once) return;
      once = false;
      const s = server.artifacts.get("r1")!;
      s.parts.set("page", { version: 2, content: PAGE.replace("<p>one</p>", "<p>uno</p>") });
    };
    const said = await update.run({ artifact_id: "shared-r1", edits: [{ old_string: "<p>four</p>", new_string: "<p>cuatro</p>" }] }, {});
    expect(said).toContain("Updated artifact shared-r1");
    const want = PAGE.replace("<p>one</p>", "<p>uno</p>").replace("<p>four</p>", "<p>cuatro</p>");
    expect(server.artifacts.get("r1")!.parts.get("page")).toEqual({ version: 3, content: want });
    expect(await readArtifactPage("shared-r1")).toBe(want);
    // Its own local write isn't pushed a second time.
    await flushSharingPushes();
    expect(server.named("putPart")).toHaveLength(2);
  });

  it("refuses for a viewer, saying it's read-only", async () => {
    server.add({ id: "r1", role: "viewer", parts: { page: PAGE } });
    sharedLocal("r1", "viewer");
    await expect(update.run({ artifact_id: "shared-r1", html: "<p>x</p>" }, {})).rejects.toThrow(/read-only \(viewer; its owner is Ana\)/);
    expect(server.named("putPart")).toHaveLength(0);
  });

  it("says which region is locked and lets the rest change", async () => {
    const page = PAGE.replace("<p>two</p>", '<p data-nyxs-part="intro">two</p>');
    server.add({ id: "r1", owner: ANA, role: "editor", parts: { page }, locks: [{ target: "region:page#intro", everyone: true, userIds: [] }] });
    sharedLocal("r1", "editor", page);
    await expect(update.run({ artifact_id: "shared-r1", edits: [{ old_string: ">two<", new_string: ">2<" }] }, {})).rejects.toThrow(/data-nyxs-part="intro".*Only Ana can change it/);
    await update.run({ artifact_id: "shared-r1", edits: [{ old_string: "<p>five</p>", new_string: "<p>5</p>" }] }, {});
    expect(server.artifacts.get("r1")!.parts.get("page")!.content).toContain("<p>5</p>");
  });

  it("is stopped by a lock on the whole page, and the owner never is", async () => {
    const locks = [{ target: "part:page", everyone: false, userIds: [ME.id] }];
    server.add({ id: "r1", owner: ANA, role: "editor", parts: { page: PAGE }, locks });
    sharedLocal("r1");
    await expect(update.run({ artifact_id: "shared-r1", html: "<p>x</p>" }, {})).rejects.toThrow(/the part page is locked by its owner Ana for you/);
    server.artifacts.get("r1")!.role = "owner";
    resetArtifactsForTests([local("shared-r1", { share: { remoteId: "r1", role: "owner", owner: ME, versions: { page: 1 } } })], [], { "shared-r1": [PAGE] });
    await update.run({ artifact_id: "shared-r1", html: "<p>x</p>" }, {});
    expect(server.artifacts.get("r1")!.parts.get("page")!.content).toBe("<p>x</p>");
  });

  it("says in read_artifact and list_artifacts how it's shared and what's locked", async () => {
    server.add({ id: "r1", owner: ANA, role: "editor", parts: { page: PAGE }, locks: [{ target: "artifact", everyone: true, userIds: [] }] });
    sharedLocal("r1");
    const read = await artifactToolFor("read_artifact")!.run({ artifact_id: "shared-r1" }, {});
    expect(read).toContain("shared (the user can edit it; owner Ana)");
    expect(read).toContain("the whole artifact is locked by its owner Ana for everyone");
    expect(await artifactToolFor("list_artifacts")!.run({}, {})).toContain("· shared (the user can edit it; owner Ana)");
  });
});

describe("pulling and following", () => {
  it("accepts an invitation into shared-<uuid>, with its parts", async () => {
    server.add({ id: "r9", name: "Roadmap", owner: ANA, role: "editor", parts: { page: PAGE } });
    server.invites = [{ id: "i1", artifact: { id: "r9", name: "Roadmap", kind: "document" }, from: ANA, role: "editor", preview: false, createdAt: "2026-12-20T10:00:00Z", expiresAt: "2027-01-03T10:00:00Z" }];
    const a = await acceptInvite("i1");
    await sharingSettled();
    expect(a.id).toBe("shared-r9");
    expect(a.share).toMatchObject({ remoteId: "r9", role: "editor", owner: ANA, versions: { page: 1 } });
    expect(await readArtifactPage("shared-r9")).toBe(PAGE);
    expect(server.named("putPart")).toHaveLength(0);
  });

  it("writes what others change while it's open, and drops it when the user is removed", async () => {
    server.add({ id: "r1", owner: ANA, role: "editor", parts: { page: PAGE } });
    sharedLocal("r1");
    const stop = watchSharedArtifact("shared-r1");
    server.push("r1", "hello", { rev: 1, presence: [{ userId: 9, name: "Ana", where: "page" }] });
    await sharingSettled();
    server.write("r1", "page", "<p>from Ana</p>");
    await sharingSettled();
    expect(await readArtifactPage("shared-r1")).toBe("<p>from Ana</p>");
    expect(server.named("putPart")).toHaveLength(0);
    server.push("r1", "removed", {});
    await sharingSettled();
    expect(artifactById("shared-r1")).toBeUndefined();
    expect(server.named("leave")).toHaveLength(0);
    stop();
  });

  it("marks it deleted when the owner deletes it", async () => {
    server.add({ id: "r1", owner: ANA, role: "editor", parts: { page: PAGE } });
    sharedLocal("r1");
    const stop = watchSharedArtifact("shared-r1");
    server.push("r1", "deleted", {});
    await sharingSettled();
    expect(artifactById("shared-r1")?.share?.deletedAt).toBeTruthy();
    stop();
  });

  it("pulls the account's list when its stream says it changed", async () => {
    server.add({ id: "r5", name: "Budget", owner: ANA, role: "viewer", parts: { page: "<p>b</p>" } });
    const stop = startAccountSync();
    await sharingSettled();
    server.streams.get("#account")!([{ event: "list", data: "{}" }]);
    await sharingSettled();
    expect(artifactById("shared-r5")?.share?.role).toBe("viewer");
    expect(await readArtifactPage("shared-r5")).toBe("<p>b</p>");
    stop();
  });
});

describe("deleting, leaving, renaming", () => {
  it("deletes on the server what the user owns, and leaves what they don't", async () => {
    server.add({ id: "r1", parts: { page: PAGE } });
    resetArtifactsForTests([local("a1", { share: { remoteId: "r1", role: "owner", owner: ME, versions: { page: 1 } } }), local("shared-r2", { share: { remoteId: "r2", role: "editor", owner: ANA, versions: {} } })]);
    server.add({ id: "r2", owner: ANA, role: "editor" });
    await deleteArtifact("a1");
    await deleteArtifact("shared-r2");
    expect(server.named("remove").map((c) => c.args[0])).toEqual(["r1"]);
    expect(server.named("leave").map((c) => c.args[0])).toEqual(["r2"]);
  });

  it("leaveArtifact leaves and removes the local copy; the owner can't", async () => {
    server.add({ id: "r2", owner: ANA, role: "editor", parts: { page: PAGE } });
    sharedLocal("r2");
    await leaveArtifact("shared-r2");
    expect(artifactById("shared-r2")).toBeUndefined();
    expect(server.named("leave")).toHaveLength(1);
    sharedLocal("r3", "owner");
    await expect(leaveArtifact("shared-r3")).rejects.toMatchObject({ key: "sharedArtifactNotOwner" });
  });

  it("renames on the server when the owner renames", async () => {
    server.add({ id: "r1", parts: { page: PAGE } });
    const a = sharedLocal("r1", "owner");
    await saveArtifact({ ...a, name: "New name" });
    await sharingSettled();
    expect(server.named("rename").map((c) => c.args)).toEqual([["r1", "New name"]]);
  });
});

describe("locking a picked element", () => {
  it("marks it in the page, writes the page and puts the lock", async () => {
    server.add({ id: "r1", parts: { page: PAGE } });
    sharedLocal("r1", "owner");
    const lock = await lockPickedElement("shared-r1", { selector: "p", path: "p", text: "three", html: "<p>three</p>" }, { everyone: true, userIds: [] });
    const id = /^region:page#(r[a-z0-9]+)$/.exec(lock.target)![1];
    const page = server.artifacts.get("r1")!.parts.get("page")!.content;
    expect(page).toBe(PAGE.replace("<p>three</p>", `<p data-nyxs-part="${id}">three</p>`));
    expect(await readArtifactPage("shared-r1")).toBe(page);
    expect(server.named("setLock")[0].args[1]).toEqual({ target: lock.target, everyone: true, userIds: [] });
  });
});
