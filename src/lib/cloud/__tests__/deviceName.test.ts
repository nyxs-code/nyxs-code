// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const system = vi.hoisted(() => ({ name: "PC-DE-ANA" as unknown }));
vi.mock("@/lib/ipc", () => ({
  invoke: async () => {
    if (system.name instanceof Error) throw system.name;
    return system.name;
  },
}));

const load = async () => {
  vi.resetModules();
  return import("../deviceName");
};
beforeEach(() => {
  localStorage.clear();
  system.name = "PC-DE-ANA";
});

describe("this computer's name", () => {
  it("is the system's until the user gives it one, and then again if it's emptied", async () => {
    const d = await load();
    const told = vi.fn();
    d.onDeviceNameChange(told);
    expect(d.deviceName()).toMatch(/^(Windows|macOS|Linux)$/);
    expect(await d.loadDeviceName()).toBe("PC-DE-ANA");
    expect(told).toHaveBeenCalledTimes(1);
    d.setDeviceName("  Trabajo  ");
    expect(d.deviceName()).toBe("Trabajo");
    d.setDeviceName("Trabajo");
    expect(told).toHaveBeenCalledTimes(2);
    d.setDeviceName("");
    expect(d.deviceName()).toBe("PC-DE-ANA");
    // The next time it's known from the start.
    expect((await load()).deviceName()).toBe("PC-DE-ANA");
  });

  it("says where one is with its city and its country's name", async () => {
    const { placeName } = await load();
    expect(placeName("Miami, Florida, US", "es-ES")).toBe("Miami, Estados Unidos");
    expect(placeName("Madrid, Madrid, ES", "en-US")).toBe("Madrid, Spain");
    expect(placeName("Singapore, SG", "en-US")).toBe("Singapore");
    expect(placeName("US", "es-ES")).toBe("Estados Unidos");
    expect(placeName("Somewhere else", "es-ES")).toBe("Somewhere else");
    expect(placeName("", "es-ES")).toBeNull();
    expect(placeName(null, "es-ES")).toBeNull();
  });

  it("goes on without the system's when it can't be read", async () => {
    for (const answer of [new Error("no"), "", null]) {
      system.name = answer;
      const d = await load();
      expect(await d.loadDeviceName()).toMatch(/^(Windows|macOS|Linux)$/);
    }
  });

  it("keeps what the server keeps", async () => {
    const { cleanDeviceName } = await load();
    expect(cleanDeviceName("Portátil de Ñico (casa)")).toBe("Portátil de Ñico (casa)");
    expect(cleanDeviceName("https://evil.example/<b>\nhola")).toBe("https evil example b hola");
    expect(cleanDeviceName("開発機 2")).toBe("開発機 2");
    expect([...cleanDeviceName("x".repeat(90))]).toHaveLength(60);
    expect(cleanDeviceName("🔥")).toBe("");
  });
});
