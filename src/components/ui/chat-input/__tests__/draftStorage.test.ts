// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { carryDraft, loadDraft, newSessionDraft, saveDraft } from "../storage";
import { useInputDraft } from "../useInputDraft";

const draft = (message: string) => ({ message, files: [], pastedContent: [], elements: [] });

afterEach(() => vi.useRealTimers());

describe("the drafts' texts in sessionStorage", () => {
  it("are written once for a burst of keys, and before the page goes", () => {
    vi.useFakeTimers();
    sessionStorage.setItem("nyxs.inputDrafts", JSON.stringify({ other: "kept" }));
    const reads = vi.spyOn(Storage.prototype, "getItem");
    const writes = vi.spyOn(Storage.prototype, "setItem");
    const typed = "Revisa el panel de archivos";
    for (let i = 1; i <= typed.length; i++) saveDraft("s1", draft(typed.slice(0, i)));
    // Each key used to read, parse and write back every session's draft.
    expect(reads.mock.calls.length).toBeLessThanOrEqual(1);
    expect(writes).not.toHaveBeenCalled();
    expect(loadDraft("s1")?.message).toBe(typed);
    vi.advanceTimersByTime(400);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sessionStorage.getItem("nyxs.inputDrafts") ?? "{}")).toEqual({ other: "kept", s1: typed });

    saveDraft("s1", draft(""));
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(sessionStorage.getItem("nyxs.inputDrafts") ?? "{}")).toEqual({ other: "kept" });
  });
});

describe("what is written in the box of a new session", () => {
  it("goes along when the folder is chosen there, and stays when another one is opened", () => {
    const { result, rerender } = renderHook(({ ws }: { ws: string | null }) => useInputDraft(newSessionDraft(ws)), { initialProps: { ws: "C:/app" as string | null } });
    act(() => result.current.setMessage("Arregla el login"));
    carryDraft(newSessionDraft("C:/app"));
    rerender({ ws: null });
    expect(result.current.message).toBe("Arregla el login");
    expect(loadDraft(newSessionDraft("C:/app"))).toBeNull();
    // Opened from the sidebar: each box has its own.
    rerender({ ws: "C:/app" });
    expect(result.current.message).toBe("");
    rerender({ ws: null });
    expect(result.current.message).toBe("Arregla el login");
  });

  it("is one for every session without a folder", () => {
    expect(newSessionDraft("C:/home/.nyxs/scratch/scratch-2026-12-19-3fa2b1")).toBe(newSessionDraft(null));
  });
});
