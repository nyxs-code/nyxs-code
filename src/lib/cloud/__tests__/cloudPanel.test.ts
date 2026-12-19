import { describe, expect, it } from "vitest";
import type { RemoteStatus } from "@/lib/remote";
import { cloudPanelState } from "../cloudPanel";
import type { CloudMachine } from "../cloudSessionsApi";

const machine = (state: CloudMachine["state"], more: Partial<CloudMachine> = {}): CloudMachine => ({ state, detail: null, progress: null, waking: false, ...more });
const view = (status: RemoteStatus, m: CloudMachine | null = null) => cloudPanelState(status, m)?.view ?? null;

describe("cloudPanelState", () => {
  it("says nothing while this PC reaches it, whatever the server thinks", () => {
    expect(view({ state: "connected" }, machine("asleep"))).toBeNull();
    expect(view({ state: "idle" })).toBeNull();
  });

  it("tells what the server knows of one this PC doesn't reach", () => {
    const at = (m: CloudMachine) => view({ state: "idle" }, m);
    expect(at(machine("asleep"))).toBe("asleep");
    expect(at(machine("archived"))).toBe("asleep");
    expect(at(machine("asleep", { waking: true }))).toBe("waking");
    expect(at(machine("asleep", { waking: true, detail: "box_full" }))).toBe("waiting");
    expect(at(machine("asleep", { detail: "start_failed" }))).toBe("failed");
    expect(at(machine("asleep", { detail: "disk_missing" }))).toBe("diskMissing");
    expect(at(machine("asleep", { detail: "disk_full" }))).toBe("diskFull");
    expect(at(machine("asleep", { detail: "box_disk" }))).toBe("boxDisk");
    expect(at(machine("asleep", { detail: "disk_full", waking: true }))).toBe("waking");
    expect(cloudPanelState({ state: "asleep" }, machine("restoring", { progress: 42 }))).toEqual({ view: "restoring", progress: 42 });
  });

  it("goes by its own dial while it lasts, and by its end without the server's word", () => {
    expect(view({ state: "waking" }, machine("asleep"))).toBe("waking");
    expect(view({ state: "waking", detail: "box_full" }, machine("asleep"))).toBe("waiting");
    expect(cloudPanelState({ state: "restoring", progress: 7 }, machine("archived"))).toEqual({ view: "restoring", progress: 7 });
    expect(view({ state: "asleep" })).toBe("asleep");
    expect(view({ state: "error", kind: "wakeFailed" })).toBe("failed");
    expect(view({ state: "error", kind: "diskMissing" })).toBe("diskMissing");
    expect(view({ state: "error", kind: "unreachable" })).toBe("offline");
    expect(view({ state: "disconnected" }, machine("awake"))).toBe("offline");
  });

  it("isn't sure when one has heard of it and the other hasn't yet", () => {
    expect(cloudPanelState({ state: "asleep" }, machine("awake"))).toEqual({ view: "asleep", progress: 0, unsure: true });
  });
});
