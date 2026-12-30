// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionsPage, type SessionsPageProps } from "@/components/SessionsPage";
import type { DeletedSession, SessionSummary } from "@/lib/sessionStorage";
import { getTranslations } from "@/lib/i18n";

const t = getTranslations("en-US").sessionsPage;
afterEach(cleanup);

const session = (id: string, title: string, minutesAgo: number, extra: Partial<SessionSummary> = {}): SessionSummary =>
  ({ id, title, createdAt: 0, modifiedAt: Date.now() - minutesAgo * 60_000, workspace: "C:/work/optimicer", ...extra }) as SessionSummary;

function setup(over: Partial<SessionsPageProps> = {}) {
  const props: SessionsPageProps = {
    sessions: [session("a", "Fix the login", 5), session("b", "Music engine", 90)],
    archived: [session("z", "Old spike", 3000, { archivedAt: Date.now() })],
    onOpen: vi.fn(),
    onOpenArchived: vi.fn(),
    onNewSession: vi.fn(),
    onRename: vi.fn(),
    onFork: vi.fn(),
    onArchive: vi.fn(),
    onUnarchive: vi.fn(),
    onDelete: vi.fn(),
    onArchiveMany: vi.fn(),
    onUnarchiveMany: vi.fn(),
    onDeleteMany: vi.fn(),
    loadDeleted: vi.fn(async () => []),
    onRestore: vi.fn(async () => true),
    ...over,
  };
  render(<SessionsPage {...props} />);
  return props;
}

describe("the Sessions page", () => {
  it("lists the active sessions, newest first, with their project, and the archived ones in their tab", () => {
    const p = setup();
    const rows = screen.getAllByRole("listitem").map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("Fix the login");
    expect(rows[0]).toContain("optimicer");
    expect(rows[1]).toContain("Music engine");
    fireEvent.click(screen.getByRole("button", { name: /Fix the login/ }));
    expect(p.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
    fireEvent.click(screen.getByRole("tab", { name: t.archived }));
    expect(screen.getByText("Old spike")).toBeTruthy();
    expect(screen.queryByText("Fix the login")).toBeNull();
  });

  it("searches and starts a new session", () => {
    const p = setup();
    fireEvent.click(screen.getByRole("button", { name: t.search }));
    fireEvent.change(screen.getByPlaceholderText(t.search), { target: { value: "music" } });
    expect(screen.queryByText("Fix the login")).toBeNull();
    expect(screen.getByText("Music engine")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(t.newSession) }));
    expect(p.onNewSession).toHaveBeenCalled();
  });

  it("runs a row's actions from its menu and their letters, and asks before deleting", () => {
    const p = setup();
    fireEvent.click(screen.getAllByRole("button", { name: t.options })[0]);
    fireEvent.keyDown(document, { key: "a" });
    expect(p.onArchive).toHaveBeenCalledWith("a");
    fireEvent.click(screen.getAllByRole("button", { name: t.options })[1]);
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(t.fork) }));
    expect(p.onFork).toHaveBeenCalledWith("b");
    fireEvent.click(screen.getAllByRole("button", { name: t.options })[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(t.delete) }));
    expect(p.onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: t.delete }));
    expect(p.onDelete).toHaveBeenCalledWith("a");
  });

  it("doesn't offer to copy one whose conversation is in the cloud", () => {
    const onFork = vi.fn();
    const cloud = session("c", "In the cloud", 1, { cloud: {} as SessionSummary["cloud"] });
    render(<SessionsPage {...({ sessions: [cloud], archived: [], onFork } as unknown as SessionsPageProps)} />);
    fireEvent.click(screen.getByRole("button", { name: t.options }));
    expect(screen.getByRole("menuitem", { name: new RegExp(t.rename) })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: new RegExp(t.fork) })).toBeNull();
    fireEvent.keyDown(document, { key: "f" });
    expect(onFork).not.toHaveBeenCalled();
  });

  it("lists the deleted sessions with when they go for good, and brings one back", async () => {
    const deleted = (id: string, title: string, hoursLeft: number) =>
      ({ ...session(id, title, 60), deletedAt: 0, goneAt: Date.now() + hoursLeft * 3_600_000 - 60_000 }) as DeletedSession;
    const restores = [true, false];
    const onRestore = vi.fn(async () => restores.shift()!);
    setup({ loadDeleted: async () => [deleted("d", "Lost notes", 48), deleted("e", "Old draft", 3)], onRestore });
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: t.deleted })); });
    const rows = () => screen.queryAllByRole("listitem").map((r) => r.textContent);
    expect(rows()[0]).toContain(t.goneIn.replace("{when}", "in 2 days"));
    expect(rows()[1]).toContain(t.goneIn.replace("{when}", "in 3 hours"));
    expect(screen.queryByRole("button", { name: t.select })).toBeNull();

    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: t.restore })[0]); });
    expect(onRestore).toHaveBeenCalledWith(expect.objectContaining({ id: "d" }));
    expect(rows()).toHaveLength(1);
    // One that can't come back stays, and says so.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t.restore })); });
    expect(rows()[0]).toContain("Old draft");
    expect(screen.getByRole("alert").textContent).toBe(t.restoreFailed.replace("{title}", "Old draft"));
  });

  it("unarchives from the Archived tab", () => {
    const p = setup();
    fireEvent.click(screen.getByRole("tab", { name: t.archived }));
    fireEvent.click(screen.getByRole("button", { name: t.options }));
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(t.unarchive) }));
    expect(p.onUnarchive).toHaveBeenCalledWith(expect.objectContaining({ id: "z" }));
  });

  it("picks several and deletes them together, after asking", () => {
    const p = setup();
    fireEvent.click(screen.getByRole("button", { name: t.select }));
    expect(screen.queryByRole("button", { name: t.options })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /Fix the login/ }));
    expect(p.onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Music engine/ }));
    const bar = screen.getByRole("toolbar");
    fireEvent.click(within(bar).getByRole("button", { name: t.delete }));
    expect(p.onDeleteMany).not.toHaveBeenCalled();
    // The dialog's button, after the toolbar's.
    fireEvent.click(screen.getAllByRole("button", { name: t.delete }).at(-1)!);
    expect(p.onDeleteMany).toHaveBeenCalledWith(["a", "b"]);
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("selects all the archived ones from a row's menu and unarchives them", () => {
    const p = setup();
    fireEvent.click(screen.getByRole("tab", { name: t.archived }));
    fireEvent.click(screen.getByRole("button", { name: t.options }));
    fireEvent.keyDown(document, { key: "s" });
    expect(screen.getByRole("checkbox", { name: /Old spike/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("checkbox", { name: t.selectAll }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("checkbox", { name: t.selectAll }));
    expect(screen.getByRole("checkbox", { name: /Old spike/ }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("checkbox", { name: t.selectAll }));
    fireEvent.click(within(screen.getByRole("toolbar")).getByRole("button", { name: t.unarchive }));
    expect(p.onUnarchiveMany).toHaveBeenCalledWith([expect.objectContaining({ id: "z" })]);
    fireEvent.click(screen.getByRole("button", { name: t.select }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});
