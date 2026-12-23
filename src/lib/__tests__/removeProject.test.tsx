// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async (cmd: string) => (cmd === "path_is_dir" ? true : null)) }));
vi.mock("@/lib/skills", () => ({ loadProjectMemory: async () => "memory" }));
vi.mock("@/lib/globalConfig", () => ({
  dismissOnboarding: async () => {},
  getOnboardingSeenCount: async () => 99,
  isWorkspaceTrusted: async () => true,
  markOnboardingSeen: async () => {},
  ONBOARDING_MAX_SHOWS: 3,
  trustWorkspace: async () => {},
}));

const { useWorkspace } = await import("@/lib/useWorkspace");
const { setViewCloseGuard } = await import("@/lib/viewCloseGuard");
const { lastNewSessionFolder, rememberNewSessionFolder } = await import("@/lib/newSessionFolder");
const { addRecentWorkspace, loadRecentWorkspaces, loadWorkspace, noteOpenedWorkspace, removeRecentWorkspace, saveWorkspace } = await import("@/lib/workspace");

const APP = "C:\\nyxs-code";
const OTHER = "C:\\thenewpipeline";
/** The window gets the focus back, which checks the list of folders. */
const comeBack = () =>
  act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((r) => setTimeout(r, 0));
  });

beforeEach(() => {
  localStorage.clear();
  addRecentWorkspace(OTHER);
  addRecentWorkspace(APP);
});
afterEach(() => {
  cleanup();
  setViewCloseGuard("files", null);
});

describe("taking a project off the list", () => {
  it("forgets that new sessions started there, so the next one stays in the open project", async () => {
    saveWorkspace(APP);
    rememberNewSessionFolder(OTHER);
    const { result } = renderHook(() => useWorkspace(() => {}));
    await act(async () => void (await result.current.forgetWorkspace(OTHER)));
    expect(lastNewSessionFolder()).toBeUndefined();
    await comeBack();
    expect(result.current.workspace).toBe(APP);
    expect(result.current.recentWorkspaces).toEqual([APP]);
  });

  it("keeps where new sessions start when another project goes", () => {
    rememberNewSessionFolder(APP);
    removeRecentWorkspace(OTHER);
    expect(lastNewSessionFolder()).toBe(APP);
    rememberNewSessionFolder(null);
    removeRecentWorkspace(APP);
    expect(lastNewSessionFolder()).toBeNull();
  });

  it("closes the open one for the next on the list, and it doesn't come back with the focus", async () => {
    saveWorkspace(OTHER);
    const { result } = renderHook(() => useWorkspace(() => {}));
    await act(async () => void (await result.current.forgetWorkspace(OTHER)));
    await comeBack();
    expect(result.current.workspace).toBe(APP);
    expect(loadWorkspace()).toBe(APP);
    expect(result.current.recentWorkspaces).toEqual([APP]);
  });

  it("leaves no folder open when it was the last one", async () => {
    removeRecentWorkspace(OTHER);
    saveWorkspace(APP);
    const { result } = renderHook(() => useWorkspace(() => {}));
    await act(async () => void (await result.current.forgetWorkspace(APP)));
    await comeBack();
    expect(result.current.workspace).toBeNull();
    expect(result.current.recentWorkspaces).toEqual([]);
  });

  it("stays when the user keeps an unsaved file of the open one", async () => {
    saveWorkspace(OTHER);
    setViewCloseGuard("files", (_close, cancel) => cancel?.());
    const { result } = renderHook(() => useWorkspace(() => {}));
    let gone = true;
    await act(async () => { gone = await result.current.forgetWorkspace(OTHER); });
    expect(gone).toBe(false);
    expect(result.current.workspace).toBe(OTHER);
    expect(loadRecentWorkspaces()).toContain(OTHER);
  });

  it("stays off when an old session or a scheduled task opens it, and comes back with a new session or by choosing it", async () => {
    saveWorkspace(APP);
    const { result } = renderHook(() => useWorkspace(() => {}));
    await act(async () => void (await result.current.forgetWorkspace(OTHER)));
    await act(async () => void (await result.current.openForSession(OTHER)));
    expect(result.current.workspace).toBe(OTHER);
    await comeBack();
    expect(result.current.recentWorkspaces).toEqual([APP]);
    act(() => result.current.listWorkspace(OTHER));
    expect(result.current.recentWorkspaces).toEqual([OTHER, APP]);

    await act(async () => void (await result.current.forgetWorkspace(OTHER)));
    expect(result.current.recentWorkspaces).toEqual([APP]);
    await act(async () => void (await result.current.ensureWorkspaceActive("c:/thenewpipeline")));
    await comeBack();
    expect(result.current.recentWorkspaces).toEqual(["c:/thenewpipeline", APP]);
  });

  it("lists a folder that was only missing once a session of it opens again", () => {
    removeRecentWorkspace(OTHER, { missing: true });
    expect(noteOpenedWorkspace(OTHER)).toEqual([OTHER, APP]);
  });

  it("takes it off however its path was written", () => {
    localStorage.setItem([...Array(localStorage.length).keys()].map((i) => localStorage.key(i)!).find((k) => k.includes("recentWorkspaces"))!, JSON.stringify([APP, "c:/thenewpipeline/", OTHER]));
    expect(removeRecentWorkspace(OTHER)).toEqual([APP]);
  });
});
