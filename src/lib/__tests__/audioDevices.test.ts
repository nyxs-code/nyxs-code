// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, devices: [] as { kind: string; deviceId: string; label: string }[], saved: [] as unknown[] }));
vi.mock("@/lib/settingsRuntime", async (orig) => ({
  ...(await orig<typeof import("@/lib/settingsRuntime")>()),
  getMergedSnapshot: () => fake.settings,
  updateSettingsForSource: async (_source: string, change: unknown) => {
    fake.saved.push(change);
    return fake.settings;
  },
}));

const { chosenDeviceId, chooseAudioDevice, deviceOptions } = await import("@/lib/audioDevices");

beforeEach(() => {
  fake.settings = {};
  fake.saved = [];
  fake.devices = [
    { kind: "audioinput", deviceId: "default", label: "Default - Headset (A50)" },
    { kind: "audioinput", deviceId: "abc", label: "Headset (A50)" },
    { kind: "audiooutput", deviceId: "out1", label: "Speakers (Realtek)" },
  ];
  localStorage.clear();
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { enumerateDevices: async () => fake.devices } });
});

describe("the microphone and speakers of Settings", () => {
  it("opens the system's default until a device is chosen", async () => {
    expect(await chosenDeviceId("audioinput")).toBeUndefined();
    fake.settings = { voice: { microphone: { id: "default", label: "" } } };
    expect(await chosenDeviceId("audioinput")).toBeUndefined();
  });

  it("finds the chosen device again by its name when its id changed, and drops one that is gone", async () => {
    fake.settings = { voice: { microphone: { id: "abc", label: "Headset (A50)" }, speakers: { id: "old", label: "Speakers (Realtek)" } } };
    expect(await chosenDeviceId("audioinput")).toBe("abc");
    expect(await chosenDeviceId("audiooutput")).toBe("out1");
    fake.settings = { voice: { microphone: { id: "gone", label: "USB mic" } } };
    expect(await chosenDeviceId("audioinput")).toBeUndefined();
  });

  it("takes over the microphone dictation kept before, and forgets it once another is chosen", async () => {
    localStorage.setItem("nyxs.voice.micDeviceId", "abc");
    expect(await chosenDeviceId("audioinput")).toBe("abc");
    await chooseAudioDevice("audioinput", { id: "default", label: "Default - Headset (A50)" });
    expect(localStorage.getItem("nyxs.voice.micDeviceId")).toBeNull();
    expect(fake.saved).toEqual([{ voice: { microphone: { id: "default", label: "Default - Headset (A50)" } } }]);
  });

  it("offers the system's default where the webview lists none, and numbers unnamed devices", () => {
    expect(deviceOptions([{ id: "default", label: "Default - A" }, { id: "a", label: "A" }], "System default", "Microphone")).toEqual([
      { id: "default", label: "Default - A" },
      { id: "a", label: "A" },
    ]);
    // Without the USB ids Chromium adds to a name.
    expect(deviceOptions([{ id: "default", label: "Default - Headset (A50 X Mic) (046d:0b0b)" }], "System default", "Microphone")).toEqual([
      { id: "default", label: "Default - Headset (A50 X Mic)" },
    ]);
    expect(deviceOptions([{ id: "a", label: "" }], "System default", "Microphone")).toEqual([
      { id: "default", label: "System default" },
      { id: "a", label: "Microphone 1" },
    ]);
  });
});
