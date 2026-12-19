// @vitest-environment jsdom
// The panels of a folder in the cloud with the computer away: the notice, what stays under it, and
// that only the button wakes it.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTranslations } from "@/lib/i18n";

type Handler = (e: { payload: unknown }) => void;
const h = vi.hoisted(() => ({ status: null as Handler | null, calls: [] as string[], connect: null as (() => void) | null }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, cb: Handler) => {
    if (event === "remote-status") h.status = cb;
    return () => {};
  },
}));
vi.mock("@/lib/ipc", () => ({
  invokeFirst: (cmd: string) => void h.calls.push(cmd),
  invoke: async (cmd: string) => {
    h.calls.push(cmd);
    if (cmd === "remote_connect") return new Promise(() => {});
    return null;
  },
  describeError: String,
  BackendError: class extends Error {},
}));
(window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {};

const { CloudPanel } = await import("../CloudPanel");
const { setCloudSessions } = await import("@/lib/cloud/cloudAccount");
await vi.waitFor(() => expect(h.status).not.toBeNull());

const t = getTranslations("en-US");
const list = { access: "yes", loaded: true, fresh: true, rows: [], machine: null as object | null };
let tell = () => {};
const machine = (m: object | null) => {
  fake.list = { ...list, machine: m && { detail: null, progress: null, waking: false, ...m } };
  act(() => tell());
};
const fake = { list, getList: () => fake.list, subscribeList: (fn: () => void) => ((tell = fn), () => {}) };
const status = (payload: object) => act(() => h.status?.({ payload: { host: "nyxs+cloud", ...payload } }));
const WS = "cloud://home/nyxs/app";
const panel = (path: string, empty: boolean) => <CloudPanel path={path} empty={empty}><button>inside</button></CloudPanel>;
const asked = (cmd: string) => h.calls.filter((c) => c === cmd).length;

beforeEach(() => {
  setCloudSessions(fake as never);
  fake.list = list;
  h.calls = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CloudPanel", () => {
  it("covers an empty panel, and only its button wakes the computer", () => {
    status({ state: "asleep" });
    const { container } = render(panel(WS, true));
    expect(container.querySelector('[data-cloud-panel="center"]')).not.toBeNull();
    expect(screen.getByText(t.cloud.panelAsleep)).toBeTruthy();
    // Nothing under it can be reached meanwhile, but it's still there.
    expect(screen.getByText("inside").closest("[inert]")).not.toBeNull();
    expect(h.calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: t.cloud.pcWake }));
    expect(asked("remote_connect")).toBe(1);
    expect(screen.getByText(t.cloudSessions.waking)).toBeTruthy();
    expect(screen.queryByRole("button", { name: t.cloud.pcWake })).toBeNull();
    status({ state: "restoring", progress: 42 });
    expect(screen.getByText(t.cloud.pcRestoring.replace("{n}", "42"))).toBeTruthy();
    status({ state: "connected" });
    expect(container.querySelector("[data-cloud-panel]")).toBeNull();
    expect(screen.getByText("inside").closest("[inert]")).toBeNull();
  });

  it("leaves what a panel has in sight, with a line over it", () => {
    status({ state: "asleep" });
    const { container } = render(panel(WS, false));
    expect(container.querySelector('[data-cloud-panel="line"]')).not.toBeNull();
    expect(screen.getByText("inside").closest("[inert]")).toBeNull();
  });

  it("doesn't say the files are safe when the disk is missing", () => {
    status({ state: "asleep" });
    render(panel(WS, true));
    machine({ state: "asleep", detail: "disk_missing" });
    expect(screen.getByText(t.cloud.pcDiskMissingDesc)).toBeTruthy();
    expect(screen.queryByText(t.cloud.pcFailedDesc)).toBeNull();
  });

  it("says what to do when it was stopped with its disk full, and lets wake it", () => {
    status({ state: "asleep" });
    render(panel(WS, true));
    machine({ state: "asleep", detail: "disk_full" });
    expect(screen.getByText(t.cloud.pcDiskFullDesc)).toBeTruthy();
    expect(screen.getByRole("button", { name: t.cloud.pcWake })).toBeTruthy();
    machine({ state: "asleep", detail: "box_disk" });
    expect(screen.getByText(t.cloud.pcBoxDiskDesc)).toBeTruthy();
  });

  it("one woken elsewhere goes on waking until this PC reaches it, which it tries without waking it", () => {
    status({ state: "asleep" });
    render(panel(WS, true));
    machine({ state: "waking", waking: true });
    expect(screen.getByText(t.cloudSessions.waking)).toBeTruthy();
    expect(asked("remote_cloud_look")).toBe(0);
    machine({ state: "awake" });
    expect(screen.getByText(t.cloudSessions.waking)).toBeTruthy();
    expect(asked("remote_cloud_look")).toBe(1);
    expect(asked("remote_connect")).toBe(0);
  });

  it("says a cut only when it lasts", () => {
    vi.useFakeTimers();
    status({ state: "connected" });
    const { container } = render(panel(WS, false));
    status({ state: "disconnected" });
    expect(container.querySelector("[data-cloud-panel]")).toBeNull();
    act(() => void vi.advanceTimersByTime(4_100));
    expect(screen.getByText(t.cloud.panelOffline)).toBeTruthy();
  });

  it("is nothing in any other project", () => {
    status({ state: "asleep" });
    for (const ws of ["ssh://vps/home/me/app", "C:\\code\\app"]) {
      const { container, unmount } = render(panel(ws, true));
      expect(container.querySelector("[data-cloud-panel]")).toBeNull();
      unmount();
    }
  });
});
