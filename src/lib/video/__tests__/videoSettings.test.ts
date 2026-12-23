// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const timeline = vi.hoisted(() => ({ snapping: [] as boolean[] }));
vi.mock("../timelineStore", () => ({ timelineActions: { setSnapping: (on: boolean) => void timeline.snapping.push(on) } }));

const { DEFAULT_VIDEO_SETTINGS, getVideoSettings, resetVideoSettingsForTests, sanitizeVideoSettings, setVideoSettings, subscribeVideoSettings } = await import("../videoSettings");
const { SETTINGS_COMMANDS, settingsPatch } = await import("../settingsCommands");
const { lightCopiesEnabled } = await import("../lightCopies");

const run = (id: string, input: Record<string, unknown>) =>
  SETTINGS_COMMANDS.find((c) => c.id === id)!.run!({ input } as never);

beforeEach(() => {
  localStorage.clear();
  resetVideoSettingsForTests();
  timeline.snapping = [];
});

describe("Nyxs Video's settings", () => {
  it("start as the editor always did", () => {
    expect(getVideoSettings()).toEqual(DEFAULT_VIDEO_SETTINGS);
    expect(DEFAULT_VIDEO_SETTINGS).toMatchObject({ permissionMode: "skip", snapping: true, trackSize: "m", exportFormat: "h264", exportQuality: "high", exportScale: 1, exportGpu: true, exportFolder: null });
  });

  it("bring along the recorder's switches and the last subtitle language kept before", () => {
    localStorage.setItem("nyxs.video.record", JSON.stringify({ silence: false, system: true }));
    localStorage.setItem("nyxs.video.subtitleLanguage", "fr");
    expect(getVideoSettings().record).toEqual({ silence: false, countdown: true, mic: true, system: true });
    expect(getVideoSettings().subtitleLanguage).toBe("fr");
  });

  it("are saved, told and read back", () => {
    const heard = vi.fn();
    const stop = subscribeVideoSettings(heard);
    setVideoSettings({ exportFormat: "webm", exportFolder: "D:/Exports" });
    stop();
    expect(heard).toHaveBeenCalledTimes(1);
    resetVideoSettingsForTests();
    expect(getVideoSettings()).toMatchObject({ exportFormat: "webm", exportFolder: "D:/Exports" });
  });

  it("trust nothing that comes from storage", () => {
    const s = sanitizeVideoSettings({ trackSize: "xl", exportScale: 3, exportFormat: "png", captionStyle: "nope", exportFolder: "  ", record: { mic: "yes" } });
    expect(s.trackSize).toBe("m");
    expect(s.exportScale).toBe(1);
    expect(s.exportFormat).toBe("h264");
    expect(s.captionStyle).toBe("classic");
    expect(s.exportFolder).toBeNull();
    expect(s.record.mic).toBe(true);
  });
});

describe("the agent's settings commands", () => {
  it("read what the page shows", async () => {
    const text = await run("settings.read", {});
    expect(JSON.parse(text)).toMatchObject({ snapping: true, track_size: "M", export_format: "h264", caption_style: "classic", light_copies: true });
  });

  it("change them as the page does, the magnet of the open video included", async () => {
    await run("settings.set", { export_quality: "low", track_size: "L", snapping: false, record_countdown: false, light_copies: false, export_folder: "C:/Out" });
    expect(getVideoSettings()).toMatchObject({ exportQuality: "low", trackSize: "l", snapping: false, exportFolder: "C:/Out" });
    expect(getVideoSettings().record.countdown).toBe(false);
    expect(lightCopiesEnabled()).toBe(false);
    expect(timeline.snapping).toEqual([false]);
  });

  it("refuse a wrong value or an unknown name, changing nothing", () => {
    expect(() => settingsPatch({ export_format: "avi" })).toThrow(/export_format must be one of/);
    expect(() => settingsPatch({ export_folder: "relative/dir" })).toThrow(/absolute/);
    expect(() => settingsPatch({ colour: "red" })).toThrow(/Unknown settings: colour/);
    expect(getVideoSettings()).toEqual(DEFAULT_VIDEO_SETTINGS);
  });
});
