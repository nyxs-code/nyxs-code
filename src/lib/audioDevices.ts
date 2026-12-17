import { useCallback, useEffect, useState } from "react";
import { getMergedSnapshot, updateSettingsForSource, type SettingsChange } from "@/lib/settingsRuntime";
import { useSettings } from "@/lib/useSettings";
import type { AudioDeviceChoice, VoiceSettings } from "@/lib/capabilitySettings";

// The microphone and speakers of Settings › Capabilities › Voice: one choice that dictation, the
// voice call and the voices' samples all use.

export type AudioDeviceKind = "audioinput" | "audiooutput";

/** Where dictation kept its microphone before it moved to Settings. */
const LEGACY_MIC_KEY = "nyxs.voice.micDeviceId";

/** The system's default, as Chromium lists it. WebKit lists no such entry. */
export const DEFAULT_DEVICE = "default";

const field = (kind: AudioDeviceKind) => (kind === "audioinput" ? "microphone" : "speakers");

function legacyMic(): string {
  try {
    return localStorage.getItem(LEGACY_MIC_KEY) ?? "";
  } catch {
    return "";
  }
}

function choiceIn(voice: VoiceSettings | undefined, kind: AudioDeviceKind): AudioDeviceChoice | null {
  const c = voice?.[field(kind)];
  if (c && typeof c.id === "string" && c.id) return { id: c.id, label: typeof c.label === "string" ? c.label : "" };
  const old = kind === "audioinput" ? legacyMic() : "";
  return old ? { id: old, label: "" } : null;
}

/** The device chosen for `kind`, null for the system's default. */
export function chosenAudioDevice(kind: AudioDeviceKind): AudioDeviceChoice | null {
  const c = choiceIn((getMergedSnapshot() as { voice?: VoiceSettings }).voice, kind);
  return c && c.id !== DEFAULT_DEVICE ? c : null;
}

/** The devices of `kind` as the system lists them, its default and communications entries too.
 *  Their names come only once the microphone is allowed. */
export async function listAudioDevices(kind: AudioDeviceKind): Promise<AudioDeviceChoice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
  return all.filter((d) => d.kind === kind && d.deviceId).map((d) => ({ id: d.deviceId, label: d.label }));
}

/** The id to open for `kind` in this page: the chosen device, found again by its name when its id
 *  changed; undefined for the system's default, or when the chosen one is gone. */
export async function chosenDeviceId(kind: AudioDeviceKind): Promise<string | undefined> {
  const c = chosenAudioDevice(kind);
  if (!c) return undefined;
  const list = await listAudioDevices(kind);
  // Not listed at all (no permission yet): the saved id is still worth a try.
  if (!list.length) return c.id;
  return (list.find((d) => d.id === c.id) ?? (c.label ? list.find((d) => d.label === c.label) : undefined))?.id;
}

export function chooseAudioDevice(kind: AudioDeviceKind, device: AudioDeviceChoice): Promise<unknown> {
  if (kind === "audioinput") {
    try {
      localStorage.removeItem(LEGACY_MIC_KEY);
    } catch {
      // Storage unavailable: nothing was kept there either.
    }
  }
  return updateSettingsForSource("user", { voice: { [field(kind)]: device } } as SettingsChange);
}

/** Whether this webview can send audio to a chosen output (WebKit can't). */
export function canChooseSpeakers(): boolean {
  return typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;
}

/** Sends what `target` plays to the chosen speakers; the system's default stays as it is. */
export async function routeToSpeakers(target: HTMLMediaElement | AudioContext): Promise<void> {
  const sink = target as { setSinkId?: (id: string) => Promise<void> };
  if (typeof sink.setSinkId !== "function") return;
  const id = await chosenDeviceId("audiooutput");
  if (id) await sink.setSinkId(id).catch(() => undefined);
}

/** The devices of `kind` for a menu, the chosen one's id (the default's when it is gone), and
 *  `refresh`, which asks for the microphone first when the names aren't known yet. */
export function useAudioDevices(kind: AudioDeviceKind): {
  devices: AudioDeviceChoice[];
  value: string;
  refresh: (ask?: boolean) => Promise<void>;
  choose: (id: string) => void;
} {
  const { settings } = useSettings();
  const [devices, setDevices] = useState<AudioDeviceChoice[]>([]);
  const refresh = useCallback(
    async (ask = false) => {
      let list = await listAudioDevices(kind);
      if (ask && list.length && list.every((d) => !d.label) && navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
        stream?.getTracks().forEach((t) => t.stop());
        if (stream) list = await listAudioDevices(kind);
      }
      setDevices(list);
    },
    [kind],
  );
  useEffect(() => {
    let live = true;
    const list = () => void listAudioDevices(kind).then((d) => live && setDevices(d));
    list();
    const md = navigator.mediaDevices;
    md?.addEventListener?.("devicechange", list);
    return () => {
      live = false;
      md?.removeEventListener?.("devicechange", list);
    };
  }, [kind]);
  const saved = choiceIn((settings as { voice?: VoiceSettings }).voice, kind);
  const found = saved ? (devices.find((d) => d.id === saved.id) ?? (saved.label ? devices.find((d) => d.label === saved.label) : undefined)) : undefined;
  const value = found?.id ?? DEFAULT_DEVICE;
  const choose = (id: string) => {
    const d = devices.find((x) => x.id === id);
    void chooseAudioDevice(kind, { id, label: d?.label ?? "" });
  };
  return { devices, value, refresh, choose };
}

/** A device's name without the USB ids Chromium adds at its end ("Headset (A50) (046d:0b0b)").
 *  Only for showing: the full name is what finds the device again. */
export function deviceName(label: string): string {
  return label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, "");
}

/** A menu's rows for `devices`: the system's default first when the webview lists none (WebKit),
 *  and a numbered name for a device whose name isn't known yet. */
export function deviceOptions(devices: AudioDeviceChoice[], defaultLabel: string, unnamed: string): { id: string; label: string }[] {
  const rows = devices.map((d, i) => ({ id: d.id, label: deviceName(d.label) || `${unnamed} ${i + 1}` }));
  return devices.some((d) => d.id === DEFAULT_DEVICE) ? rows : [{ id: DEFAULT_DEVICE, label: defaultLabel }, ...rows];
}
