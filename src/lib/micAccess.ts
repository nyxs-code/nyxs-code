import { invoke } from "@/lib/ipc";
import { isWindows } from "@/lib/plugins/paths";

/** Why the microphone didn't open: there is none or it failed, the user said no to the app's
 *  question (it is asked again the next time), or the system's privacy settings keep it off. */
export type MicProblem = "no-mic" | "mic-refused" | "mic-blocked";

export class MicError extends Error {
  readonly reason: MicProblem;
  constructor(reason: MicProblem, cause?: unknown) {
    super(cause instanceof Error ? `${reason}: ${cause.message}` : reason);
    this.name = "MicError";
    this.reason = reason;
  }
}

// Who has the microphone: the streams opened here, and whoever has it in a page of its own (a live call).
// A recording in the video editor neither starts over another use nor goes on under one.
const open = new Set<MediaStream>();
const elsewhere = new Set<string>();
const wanted = new Set<() => void>();

/** Whether dictation, a voice call or another use has the microphone. One that yields doesn't count. */
export function micInUse(): boolean {
  for (const s of open) if (s.getTracks().every((t) => t.readyState === "ended")) open.delete(s);
  return open.size > 0 || elsewhere.size > 0;
}

/** Tells `onWanted` when somebody else is about to open the microphone. */
export function onMicWanted(onWanted: () => void): () => void {
  wanted.add(onWanted);
  return () => void wanted.delete(onWanted);
}

/** For a use that doesn't open the microphone here (a live call has it in its own page). */
export function markMicUse(who: string, on: boolean): void {
  if (on === elsewhere.has(who)) return;
  if (on) elsewhere.add(who);
  else elsewhere.delete(who);
  if (on) for (const tell of [...wanted]) tell();
}

function refused(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "NotAllowedError";
}

/** Whether the user already allowed a device, so opening it asks nothing. False where the webview can't tell. */
export async function deviceAllowed(device: "microphone" | "camera"): Promise<boolean> {
  return navigator.permissions?.query({ name: device as PermissionName }).then((s) => s.state === "granted", () => false) ?? false;
}

/** WebView2 keeps a refusal and answers with it from then on without asking. Forgotten before the
 *  device is opened, the user gets the question again. */
async function forgetRefusal(device: "microphone" | "camera"): Promise<void> {
  try {
    const status = await navigator.permissions.query({ name: device as PermissionName });
    if (status.state === "denied") await invoke(device === "camera" ? "camera_permission_forget" : "mic_permission_forget");
  } catch {
    // A webview that can't tell, or that didn't forget it: opening the microphone says the rest.
  }
}

/** Whether the system's privacy settings keep the microphone from the app. */
export function micBlockedBySystem(): Promise<boolean> {
  return invoke<boolean>("mic_blocked_by_system").catch(() => false);
}

async function problemOf(e: unknown): Promise<MicProblem> {
  const name = (e as { name?: string } | null)?.name;
  // With Windows' switch off, some versions say the device can't be read instead of not allowed.
  if (name !== "NotAllowedError" && name !== "NotReadableError") return "no-mic";
  if (await micBlockedBySystem()) return "mic-blocked";
  return name === "NotAllowedError" && isWindows() ? "mic-refused" : "no-mic";
}

/** Opens the microphone `deviceId`, or the system's default when that one is gone. Every use of
 *  the microphone in the app's page goes through here. Rejects with a `MicError`. With `yields` it lets go
 *  when another use wants it (`onMicWanted`), and others don't see it in use. */
export async function openMic(deviceId?: string, audio: MediaTrackConstraints = {}, { yields = false } = {}): Promise<MediaStream> {
  if (yields) return getMic(deviceId, audio);
  for (const tell of [...wanted]) tell();
  const stream = await getMic(deviceId, audio);
  open.add(stream);
  return stream;
}

async function getMic(deviceId: string | undefined, audio: MediaTrackConstraints): Promise<MediaStream> {
  const media = navigator.mediaDevices;
  if (!media?.getUserMedia) throw new MicError("no-mic");
  await forgetRefusal("microphone");
  try {
    if (!deviceId) return await media.getUserMedia({ audio });
    try {
      return await media.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } });
    } catch (e) {
      if (refused(e)) throw e;
      return await media.getUserMedia({ audio });
    }
  } catch (e) {
    throw new MicError(await problemOf(e), e);
  }
}

/** Why the camera didn't open, as `MicProblem`. */
export type CameraProblem = "no-camera" | "camera-refused" | "camera-blocked";

export class CameraError extends Error {
  readonly reason: CameraProblem;
  constructor(reason: CameraProblem, cause?: unknown) {
    super(cause instanceof Error ? `${reason}: ${cause.message}` : reason);
    this.name = "CameraError";
    this.reason = reason;
  }
}

/** Opens the camera `deviceId`, or the system's default when that one is gone. Rejects with a `CameraError`. */
export async function openCamera(deviceId: string | undefined, video: MediaTrackConstraints = {}): Promise<MediaStream> {
  const media = navigator.mediaDevices;
  if (!media?.getUserMedia) throw new CameraError("no-camera");
  await forgetRefusal("camera");
  try {
    if (!deviceId) return await media.getUserMedia({ video });
    try {
      return await media.getUserMedia({ video: { ...video, deviceId: { exact: deviceId } } });
    } catch (e) {
      if (refused(e)) throw e;
      return await media.getUserMedia({ video });
    }
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    if (name !== "NotAllowedError" && name !== "NotReadableError") throw new CameraError("no-camera", e);
    if (await invoke<boolean>("camera_blocked_by_system").catch(() => false)) throw new CameraError("camera-blocked", e);
    throw new CameraError(name === "NotAllowedError" && isWindows() ? "camera-refused" : "no-camera", e);
  }
}

export function openCameraSettings(): void {
  void invoke("camera_open_system_settings").catch(() => {});
}

/** Opens the system's page with its microphone switches. */
export function openMicSettings(): void {
  void invoke("mic_open_system_settings").catch(() => {});
}
