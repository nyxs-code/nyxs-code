// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";
import { resetArtifactsForTests } from "@/lib/artifacts/artifactStore";
import type { Artifact } from "@/lib/artifacts/types";
import type { IncomingInvite, ShareDetails, ShareLock } from "@/lib/artifacts/sharing";
import type { Page } from "@/lib/artifacts/design/model";

const t = getTranslations("en-US").artifacts;

const engine = vi.hoisted(() => ({
  details: null as ShareDetails | null,
  locks: [] as ShareLock[],
  invites: [] as IncomingInvite[],
  presence: [] as { userId: number; name?: string; where?: string; agent?: boolean }[],
  me: 1 as number | null,
  shareArtifact: vi.fn(async () => ({ mailed: true })),
  resendInvite: vi.fn(async () => {}),
  revokeInvite: vi.fn(async () => {}),
  setMemberRole: vi.fn(async () => {}),
  removeMember: vi.fn(async () => {}),
  acceptInvite: vi.fn(),
  declineInvite: vi.fn(async () => {}),
  leaveArtifact: vi.fn(async () => {}),
  setLock: vi.fn(async () => {}),
  removeLock: vi.fn(async () => {}),
  fetchInvitePreview: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/lib/artifacts/sharing", () => ({
  shareRole: (a: Artifact) => a.share?.role ?? null,
  isSharedWithMe: (a: Artifact) => a.share?.role === "editor" || a.share?.role === "viewer",
  shareArtifact: engine.shareArtifact,
  useShareDetails: () => ({ details: engine.details, loading: false, error: null, refresh: engine.refresh }),
  setMemberRole: engine.setMemberRole,
  removeMember: engine.removeMember,
  revokeInvite: engine.revokeInvite,
  resendInvite: engine.resendInvite,
  useIncomingInvites: () => ({ invites: engine.invites, loading: false, refresh: engine.refresh }),
  fetchInvitePreview: engine.fetchInvitePreview,
  acceptInvite: engine.acceptInvite,
  declineInvite: engine.declineInvite,
  leaveArtifact: engine.leaveArtifact,
  setLock: engine.setLock,
  removeLock: engine.removeLock,
  lockPickedElement: vi.fn(),
  useArtifactPresence: () => engine.presence,
  useShareLocks: () => engine.locks,
  lockFor: () => null,
  currentUserId: () => engine.me,
}));

vi.mock("@/lib/ipc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/ipc")>()), invoke: vi.fn(async () => "mock-id") }));

const { ShareDialog } = await import("../ShareDialog");
const { ArtifactMenu } = await import("../../ArtifactMenu");
const { useArtifactActions } = await import("../../useArtifactActions");
const { ArtifactsPage } = await import("../../ArtifactsPage");
const { InvitePreviewDialog } = await import("../InvitePreviewDialog");
const { PresenceStack } = await import("../PresenceStack");
const { nextLock, splitEmails, isEmail, lockTargetLabel } = await import("../shareKit");
const { lockOverlayScript, lockedRegions } = await import("../usePageLockOverlay");
const { useBoardShareLocks, useShareLockedPage } = await import("../useDesignShareLocks");

class NoopObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

const ana = { id: 7, email: "ana@x.dev", name: "Ana" };
const artifact = (id: string, extra: Partial<Artifact> = {}): Artifact => ({
  id,
  name: id,
  type: "document",
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  openedAt: Date.now() - 60_000,
  version: 1,
  ...extra,
});
const shared = (id: string, role: "owner" | "editor" | "viewer", extra: Partial<NonNullable<Artifact["share"]>> = {}) =>
  artifact(id, { share: { remoteId: id, role, owner: role === "owner" ? { id: 1, email: "me@x.dev", name: "Me" } : ana, versions: {}, ...extra } });

const flush = () => act(async () => {});

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", NoopObserver);
  vi.stubGlobal("ResizeObserver", NoopObserver);
  localStorage.clear();
  engine.details = null;
  engine.locks = [];
  engine.invites = [];
  engine.presence = [];
  engine.me = 1;
  vi.clearAllMocks();
  engine.shareArtifact.mockImplementation(async () => ({ mailed: true }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Share dialog", () => {
  const details = (): ShareDetails => ({
    remoteId: "r1",
    name: "Plan",
    role: "owner",
    owner: { id: 1, email: "me@x.dev", name: "Me" },
    members: [
      { id: 1, email: "me@x.dev", name: "Me", role: "owner" },
      { id: 9, email: "luis@x.dev", name: "Luis", role: "editor" },
    ],
    invites: [{ id: "i1", email: "eva@x.dev", role: "viewer", preview: true, createdAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), expiresAt: new Date().toISOString() }],
    locks: [],
  });

  it("turns typed and pasted addresses into chips and sends the invitation", async () => {
    const onNotice = vi.fn();
    render(<ShareDialog artifact={artifact("plan", { name: "Plan" })} onClose={() => {}} onNotice={onNotice} />);
    await flush();
    expect(screen.getByRole("heading", { name: t.shareTitle.replace("{name}", "Plan") })).toBeTruthy();
    const box = screen.getByLabelText(t.emailsLabel);
    fireEvent.change(box, { target: { value: "luis@x.dev," } });
    fireEvent.paste(box, { clipboardData: { getData: () => "eva@x.dev; bad-address" } });
    expect(screen.getByRole("button", { name: t.removeEmail.replace("{email}", "luis@x.dev") })).toBeTruthy();
    expect(screen.getByText(t.invalidEmail.replace("{email}", "bad-address"))).toBeTruthy();
    const send = screen.getByRole("button", { name: t.sendInvite }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: t.removeEmail.replace("{email}", "bad-address") }));
    expect(send.disabled).toBe(false);
    fireEvent.change(screen.getByLabelText(t.messageLabel), { target: { value: "Take a look" } });
    fireEvent.click(screen.getByRole("switch", { name: t.previewSwitch }));
    fireEvent.click(send);
    await flush();
    expect(engine.shareArtifact).toHaveBeenCalledWith("plan", { emails: ["luis@x.dev", "eva@x.dev"], role: "editor", message: "Take a look", preview: false });
    expect(onNotice).toHaveBeenCalledWith(t.inviteSent);
  });

  it("says so when the invitation went out without an email, and shows the engine's errors", async () => {
    engine.shareArtifact.mockImplementation(async () => ({ mailed: false }));
    render(<ShareDialog artifact={artifact("plan")} onClose={() => {}} />);
    await flush();
    const box = screen.getByLabelText(t.emailsLabel);
    fireEvent.change(box, { target: { value: "luis@x.dev" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: t.sendInvite }));
    await flush();
    expect(screen.getByText(t.inviteNotMailed)).toBeTruthy();
    engine.shareArtifact.mockImplementation(async () => {
      throw new Error("Too many invitations today");
    });
    fireEvent.change(box, { target: { value: "eva@x.dev" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: t.sendInvite }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Too many invitations today");
  });

  it("lists the owner, members and pending invitations for the owner to manage", async () => {
    engine.details = details();
    render(<ShareDialog artifact={shared("plan", "owner")} onClose={() => {}} />);
    await flush();
    const list = within(screen.getByRole("region", { name: t.withAccess }));
    expect(list.getByText(t.nameYou.replace("{name}", "Me"))).toBeTruthy();
    expect(list.getByText(t.roleOwner)).toBeTruthy();
    expect(list.getByText("Luis")).toBeTruthy();
    expect(list.getByText(/^Pending · sent/)).toBeTruthy();
    fireEvent.click(list.getByRole("button", { name: t.resend }));
    fireEvent.click(list.getByRole("button", { name: t.revoke }));
    fireEvent.click(list.getByRole("button", { name: t.removeAccess }));
    await flush();
    expect(engine.resendInvite).toHaveBeenCalledWith("plan", "i1");
    expect(engine.revokeInvite).toHaveBeenCalledWith("plan", "i1");
    expect(engine.removeMember).toHaveBeenCalledWith("plan", 9);
  });

  it("is read only for someone the artifact was shared with", async () => {
    engine.details = { ...details(), role: "editor", invites: [] };
    engine.me = 9;
    render(<ShareDialog artifact={shared("plan", "editor", { owner: { id: 1, email: "me@x.dev", name: "Me" } })} onClose={() => {}} />);
    await flush();
    expect(screen.queryByLabelText(t.emailsLabel)).toBeNull();
    expect(screen.queryByRole("button", { name: t.sendInvite })).toBeNull();
    expect(screen.queryByRole("button", { name: t.removeAccess })).toBeNull();
    expect(screen.getByText(t.onlyOwnerManages.replace("{owner}", "Me"))).toBeTruthy();
    expect(screen.getByText(t.nameYou.replace("{name}", "Luis"))).toBeTruthy();
  });
});

describe("the artifact menu by role", () => {
  function Menu({ a }: { a: Artifact }) {
    const actions = useArtifactActions();
    return (
      <>
        <ArtifactMenu artifact={a} anchor={{ point: { x: 0, y: 0 } }} actions={actions} onClose={() => {}} />
        {actions.element}
      </>
    );
  }
  const labels = () => screen.getAllByRole("menuitem").map((x) => x.textContent ?? "");

  it("gives the owner Share… and Locks, and keeps Rename and Delete", () => {
    engine.locks = [{ target: "artifact", everyone: true, userIds: [] }];
    const a = shared("mine", "owner");
    resetArtifactsForTests([a]);
    render(<Menu a={a} />);
    const all = labels().join("|");
    for (const l of [t.rename, t.shareEllipsis, t.locksN.replace("{n}", "1"), t.delete]) expect(all).toContain(l);
    expect(all).not.toContain(t.leave);
  });

  it("gives the others Duplicate as mine, See who has access and Leave, with a confirmation", async () => {
    const a = shared("theirs", "editor");
    resetArtifactsForTests([a]);
    render(<Menu a={a} />);
    const all = labels().join("|");
    for (const l of [t.duplicateAsMine, t.seeAccess, t.leave]) expect(all).toContain(l);
    for (const l of [t.rename, t.delete, t.shareEllipsis]) expect(all).not.toContain(l);
    fireEvent.click(screen.getByRole("menuitem", { name: t.leave }));
    await flush();
    expect(screen.getByText(t.leaveTitle.replace("{name}", "theirs"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.leaveConfirm }));
    await flush();
    expect(engine.leaveArtifact).toHaveBeenCalledWith("theirs");
  });
});

describe("Shared with you", () => {
  const invite: IncomingInvite = {
    id: "inv1",
    artifact: { id: "r9", name: "Roadmap", kind: "design" },
    from: ana,
    role: "editor",
    message: "For Monday",
    preview: true,
    lockedForYou: 2,
    createdAt: new Date().toISOString(),
    expiresAt: new Date().toISOString(),
  };

  it("lists what others shared with their owner, and the invitations with a count on the tab", async () => {
    engine.invites = [invite];
    const accepted = shared("shared-r9", "editor");
    engine.acceptInvite.mockResolvedValue(accepted);
    const list = [artifact("own"), shared("shared-a", "editor"), shared("shared-b", "viewer", { deletedAt: new Date().toISOString() })];
    resetArtifactsForTests(list, [], Object.fromEntries(list.map((a) => [a.id, ["<p>x</p>"]])));
    const onOpen = vi.fn();
    render(<ArtifactsPage onOpen={onOpen} onStartType={vi.fn()} onPromptType={vi.fn()} onNewChat={vi.fn()} />);
    const tab = screen.getByRole("tab", { name: new RegExp(t.tabShared) });
    expect(within(tab).getByLabelText(t.invitationsCount.replace("{n}", "1")).textContent).toBe("1");
    fireEvent.click(tab);
    const section = within(screen.getByRole("region", { name: t.invitations }));
    expect(section.getByText("Roadmap")).toBeTruthy();
    expect(section.getByText(/Ana invited you as Editor/)).toBeTruthy();
    expect(section.getByText(t.lockedForYou.replace("{n}", "2"))).toBeTruthy();
    expect(section.getByText("For Monday")).toBeTruthy();
    expect(section.getByRole("button", { name: t.preview })).toBeTruthy();
    expect(screen.getAllByText("Ana").length).toBeGreaterThan(0);
    expect(screen.getByText(t.deletedBy.replace("{owner}", "Ana"))).toBeTruthy();
    expect(screen.queryByText("own")).toBeNull();
    fireEvent.click(section.getByRole("button", { name: t.accept }));
    await flush();
    expect(engine.acceptInvite).toHaveBeenCalledWith("inv1");
    expect(onOpen).toHaveBeenCalledWith(accepted);
  });

  it("previews a page read only, in a sandboxed frame of the preview origin, with what is locked", async () => {
    engine.fetchInvitePreview.mockResolvedValue({ kind: "document", parts: [{ part: "page", content: "<h1>Hi</h1>" }], locks: [{ target: "artifact", everyone: true, userIds: [] }] });
    const onAccept = vi.fn();
    render(<InvitePreviewDialog invite={{ ...invite, artifact: { ...invite.artifact, kind: "document" } }} onClose={() => {}} onAccept={onAccept} onDecline={() => {}} />);
    await flush();
    await flush();
    expect(screen.getByText(t.previewReadOnly)).toBeTruthy();
    const frame = document.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(frame.getAttribute("src")).toMatch(/__nyxs\/mockup\/mock-id\/canvas$/);
    expect(frame.hasAttribute("srcdoc")).toBe(false);
    expect(screen.getByText(t.partsOnlyBy.replace("{parts}", t.partWhole).replace("{owner}", "Ana"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.acceptAndOpen }));
    expect(onAccept).toHaveBeenCalled();
  });
});

describe("presence", () => {
  it("stacks four avatars and +n, marks an agent editing and lists where people are", () => {
    engine.presence = [1, 2, 3, 4, 5, 6].map((n) => ({ userId: n + 10, name: `P${n}`, where: n === 1 ? "Hero" : undefined, agent: n === 2 }));
    render(<PresenceStack artifactId="a" />);
    expect(screen.getByText(t.live)).toBeTruthy();
    expect(screen.getByText("+2")).toBeTruthy();
    expect(screen.getByLabelText(t.agentEditing.replace("{name}", "P2"))).toBeTruthy();
    fireEvent.mouseEnter(screen.getByRole("group", { name: t.peopleHere.replace("{n}", "6") }).parentElement!);
    expect(screen.getByText(t.presenceIn.replace("{where}", "Hero"))).toBeTruthy();
  });
});

describe("the sharing helpers", () => {
  it("picks who a lock is for from the Lock for menu", () => {
    expect(nextLock(null, "everyone")).toEqual({ everyone: true, userIds: [] });
    expect(nextLock({ everyone: true, userIds: [] }, "everyone")).toBeNull();
    expect(nextLock({ everyone: true, userIds: [] }, 4)).toEqual({ everyone: false, userIds: [4] });
    expect(nextLock({ everyone: false, userIds: [4] }, 5)).toEqual({ everyone: false, userIds: [4, 5] });
    expect(nextLock({ everyone: false, userIds: [4] }, 4)).toBeNull();
  });

  it("reads emails out of pasted text", () => {
    expect(splitEmails("a@b.co, <c@d.io>;\ne@f.dev")).toEqual(["a@b.co", "c@d.io", "e@f.dev"]);
    expect(isEmail("a@b.co")).toBe(true);
    expect(isEmail("a@b")).toBe(false);
  });

  it("names a lock's target and outlines only well-formed regions, passing them as data", () => {
    expect(lockTargetLabel(t, "artifact")).toBe(t.partWhole);
    expect(lockTargetLabel(t, "part:board:b1", (id) => (id === "b1" ? "Hero" : undefined))).toBe("Hero");
    expect(lockTargetLabel(t, "region:page#price")).toBe(t.partRegion.replace("{id}", "price"));
    const locks = [{ target: "region:page#price", everyone: true, userIds: [] }, { target: 'region:page#x"]', everyone: true, userIds: [] }, { target: "region:board:b1#y", everyone: true, userIds: [] }];
    expect(lockedRegions(locks, "page")).toEqual(["price"]);
    const script = lockOverlayScript(["price"], 'Only "Ana" <b>');
    expect(script.endsWith(`(["price"],${JSON.stringify('Only "Ana" <b>')})`)).toBe(true);
    expect(script).toContain("textContent=L");
    expect(script).not.toContain("innerHTML");
  });
});

describe("a shared design's locks in the editor", () => {
  const board = (id: string, source: "main" | "board" = "board") => ({ kind: "artboard" as const, id, source, title: id, x: 0, y: 0, w: 100, h: 100 });
  const page: Page = { id: "p1", name: "Page", items: [board("main", "main"), board("b1"), board("b2")] };

  it("marks the artboards locked for this user, and everything for a viewer, without touching the owner's", () => {
    engine.me = 9;
    engine.locks = [
      { target: "part:board:b1", everyone: true, userIds: [] },
      { target: "part:board:b2", everyone: false, userIds: [3] },
    ];
    resetArtifactsForTests([shared("ed", "editor"), shared("view", "viewer"), shared("own", "owner")]);
    const locked = (id: string) => renderHook(() => useShareLockedPage(id, page)).result.current.items.filter((i) => (i as { locked?: boolean }).locked).map((i) => i.id);
    expect(locked("ed")).toEqual(["b1"]);
    expect(locked("view")).toEqual(["main", "b1", "b2"]);
    expect(locked("own")).toEqual([]);
    expect(page.items.some((i) => Object.hasOwn(i, "locked"))).toBe(false);
    const editor = renderHook(() => useBoardShareLocks("ed")).result.current;
    expect(editor.canLock).toBe(false);
    expect(editor.label(board("b1"))).toBe(t.onlyOwnerEdits.replace("{owner}", "Ana"));
    expect(editor.label(board("b2"))).toBeUndefined();
    const owner = renderHook(() => useBoardShareLocks("own")).result.current;
    expect(owner.canLock).toBe(true);
    expect(owner.label(board("b1"))).toBe(t.lockedForEveryone);
    expect(owner.label(board("b2"))).toBe(t.lockedForN.replace("{n}", "1"));
  });
});
