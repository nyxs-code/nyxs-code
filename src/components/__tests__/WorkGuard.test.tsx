// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  // Before the imports: WorkGuard looks for the desktop app as it loads.
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  return {
  other: { running: false, working: false } as { running: boolean; working: boolean; runs?: number },
  told: [] as boolean[],
  close: null as null | ((e: { preventDefault: () => void }) => Promise<void>),
  hidden: 0,
  tray: false,
  agreed: false,
  };
});
vi.mock("@/lib/otherApp", () => ({
  OTHER_APP_CLOSED: { running: false, working: false },
  otherAppState: async () => h.other,
  otherAppName: () => "Nyxs Code",
  thisAppName: () => "Nyxs Video",
  tellWorking: (on: boolean) => void h.told.push(on),
}));
vi.mock("@/lib/desktopSettings", () => ({ isQuitting: () => false, isQuitAgreed: () => h.agreed, trayEnabled: () => h.tray }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (run: NonNullable<typeof h.close>) => {
      h.close = run;
      return () => {};
    },
    hide: async () => void h.hidden++,
    isVisible: async () => true,
    show: async () => {},
    close: async () => {},
  }),
}));

import { getTranslations, setLanguage } from "@/lib/i18n";
import { __workGuardForTests, guardUpdate, setBusyCount, setJobCount } from "@/lib/workGuard";
import { WorkGuard } from "../WorkGuard";

const t = getTranslations("en-US");
const tw = t.workGuard;
const named = (text: string) => text.replace("{app}", "Nyxs Code");

beforeEach(async () => {
  void setLanguage("en-US");
  Object.assign(h, { other: { running: false, working: false }, told: [], close: null, hidden: 0, tray: false, agreed: false });
  __workGuardForTests.reset();
  render(<WorkGuard />);
  await act(async () => {
    await vi.waitFor(() => expect(h.close).not.toBeNull());
  });
});
afterEach(cleanup);

/** Asks the window to close; whether something stopped it. */
async function close(): Promise<boolean> {
  let stopped = false;
  await act(async () => h.close!({ preventDefault: () => (stopped = true) }));
  return stopped;
}

describe("closing", () => {
  it("closes for good with nothing in progress", async () => {
    expect(await close()).toBe(false);
    expect(h.hidden).toBe(0);
  });

  it("asks when a video is being exported, and says so to the other app", async () => {
    act(() => setJobCount(1));
    expect(h.told).toEqual([false, true]);
    expect(await close()).toBe(true);
    expect(screen.getByRole("alertdialog", { name: tw.workTitle }).textContent).toContain(tw.quitJobs.replace("{count}", "1"));
    fireEvent.click(screen.getByRole("button", { name: tw.waitAndQuit }));
    expect(screen.getByRole("status").textContent).toContain(tw.waitingQuitWork.replace("{app}", "Nyxs Video"));
  });

  it("doesn't ask what the user already answered in the other app", async () => {
    act(() => setBusyCount(1));
    h.agreed = true;
    expect(await close()).toBe(false);
  });

  it("hides to the tray where there is one", async () => {
    h.tray = true;
    expect(await close()).toBe(true);
    expect(h.hidden).toBe(1);
  });
});

describe("updating with the other app open", () => {
  it("says it closes too, with only Cancel and Update", async () => {
    h.other = { running: true, working: false };
    const go = vi.fn();
    await act(async () => guardUpdate(go));
    expect(screen.getByRole("alertdialog", { name: named(tw.otherTitle) }).textContent).toContain(named(tw.otherOpen));
    expect(screen.queryByRole("button", { name: tw.updateWhenFree })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: tw.updateNow }));
    expect(go).toHaveBeenCalledOnce();
  });

  it("offers to wait when it's working", async () => {
    h.other = { running: true, working: true };
    await act(async () => guardUpdate(() => {}));
    expect(screen.getByRole("alertdialog").textContent).toContain(named(tw.otherWorking));
    expect(screen.getByRole("button", { name: tw.updateWhenFree })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.modals.cancel }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("names the runs without a window it would cut, and can wait for them", async () => {
    h.other = { running: false, working: false, runs: 2 };
    await act(async () => guardUpdate(() => {}));
    expect(screen.getByRole("alertdialog", { name: tw.workTitle }).textContent).toContain(tw.updateRuns.replace("{count}", "2"));
    fireEvent.click(screen.getByRole("button", { name: tw.updateWhenFree }));
    expect(screen.getByRole("status").textContent).toContain(tw.waitingUpdateWork.replace("{app}", "Nyxs Video"));
  });
});
