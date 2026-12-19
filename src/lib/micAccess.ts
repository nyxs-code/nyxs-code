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

function refused(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "NotAllowedError";
}

/** WebView2 keeps a refusal and answers with it from then on without asking. Forgotten before the
 *  microphone is opened, the user gets the question again. */
async function forgetRefusal(): Promise<void> {
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    if (status.state === "denied") await invoke("mic_permission_forget");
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
 *  the microphone in the app's page goes through here. Rejects with a `MicError`. */
export async function openMic(deviceId?: string, audio: MediaTrackConstraints = {}): Promise<MediaStream> {
  const media = navigator.mediaDevices;
  if (!media?.getUserMedia) throw new MicError("no-mic");
  await forgetRefusal();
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

/** Opens the system's page with its microphone switches. */
export function openMicSettings(): void {
  void invoke("mic_open_system_settings").catch(() => {});
}
