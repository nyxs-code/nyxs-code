import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ipc", () => ({ invoke }));

const { markMicUse, micInUse, onMicWanted, openCamera, openMic } = await import("@/lib/micAccess");

const stream = { getTracks: () => [] } as unknown as MediaStream;
const getUserMedia = vi.fn();
let permission: PermissionState = "prompt";
let blocked = false;

const named = (name: string) => Object.assign(new Error(name), { name });

beforeEach(() => {
  permission = "prompt";
  blocked = false;
  getUserMedia.mockReset().mockResolvedValue(stream);
  invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "mic_permission_forget") permission = "prompt";
    if (command === "mic_blocked_by_system") return blocked;
  });
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    mediaDevices: { getUserMedia },
    permissions: { query: async () => ({ state: permission }) },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("one use of the microphone at a time", () => {
  it("tells whoever yields, and knows when it's free again", async () => {
    const track = { readyState: "live" };
    getUserMedia.mockResolvedValue({ getTracks: () => [track] });
    const wanted = vi.fn();
    const off = onMicWanted(wanted);
    await openMic(undefined, {}, { yields: true });
    expect(wanted).not.toHaveBeenCalled();
    expect(micInUse()).toBe(false);
    await openMic();
    expect(wanted).toHaveBeenCalledTimes(1);
    expect(micInUse()).toBe(true);
    track.readyState = "ended";
    expect(micInUse()).toBe(false);
    markMicUse("voice-call", true);
    markMicUse("voice-call", true);
    expect(wanted).toHaveBeenCalledTimes(2);
    expect(micInUse()).toBe(true);
    markMicUse("voice-call", false);
    expect(micInUse()).toBe(false);
    off();
  });
});

describe("openCamera", () => {
  it("asks again after a refusal, and says why it didn't open", async () => {
    permission = "denied";
    await openCamera(undefined);
    expect(invoke).toHaveBeenCalledWith("camera_permission_forget");
    getUserMedia.mockRejectedValue(named("NotAllowedError"));
    await expect(openCamera(undefined)).rejects.toMatchObject({ reason: "camera-refused" });
    invoke.mockImplementation(async (command: string) => command === "camera_blocked_by_system");
    await expect(openCamera(undefined)).rejects.toMatchObject({ reason: "camera-blocked" });
    getUserMedia.mockRejectedValue(named("NotFoundError"));
    await expect(openCamera("usb")).rejects.toMatchObject({ reason: "no-camera" });
  });
});

describe("openMic", () => {
  it("forgets an earlier refusal before asking, so the user gets the question again", async () => {
    permission = "denied";
    getUserMedia.mockImplementation(async () => {
      if (permission === "denied") throw named("NotAllowedError");
      return stream;
    });
    await expect(openMic()).resolves.toBe(stream);
    expect(invoke).toHaveBeenCalledWith("mic_permission_forget");
  });

  it("leaves the permission alone when it wasn't refused", async () => {
    permission = "granted";
    await openMic();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("asks once when the user says no, also with a microphone chosen", async () => {
    getUserMedia.mockRejectedValue(named("NotAllowedError"));
    await expect(openMic("usb")).rejects.toMatchObject({ reason: "mic-refused" });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("uses the system's default when the chosen microphone is gone", async () => {
    getUserMedia.mockRejectedValueOnce(named("OverconstrainedError"));
    await expect(openMic("usb", { echoCancellation: true })).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { echoCancellation: true } });
  });

  it.each(["NotAllowedError", "NotReadableError"])("says the system blocks it (%s)", async (name) => {
    blocked = true;
    getUserMedia.mockRejectedValue(named(name));
    await expect(openMic()).rejects.toMatchObject({ reason: "mic-blocked" });
  });

  it("says there is no microphone when there is none", async () => {
    getUserMedia.mockRejectedValue(named("NotFoundError"));
    await expect(openMic()).rejects.toMatchObject({ reason: "no-mic" });
  });
});
