import { useSyncExternalStore } from "react";
import { invoke } from "@/lib/ipc";

// What this computer is called in the account: in Settings › the cloud, in the other computers'
// "Is this computer yours?" and in the sessions it writes to. Kept on this computer, whatever the
// account.

const CHOSEN = "nyxs.deviceName.v1";
/** The system's, read once each time Nyxs opens and kept so that the next time starts with it. */
const SYSTEM = "nyxs.deviceName.system.v1";
const MAX = 60;

export type Platform = "windows" | "macos" | "linux";

export function devicePlatform(): Platform {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return /Windows/.test(ua) ? "windows" : /Mac OS X|Macintosh/.test(ua) ? "macos" : "linux";
}

/** The name of a system, which is the same in every language. */
export const platformName = (p: string): string => ({ windows: "Windows", macos: "macOS", linux: "Linux" })[p] ?? p;

/** Where a computer is, from the server's "Miami, Florida, US": its city and its country by name. */
export function placeName(location: string | null, locale: string): string | null {
  const parts = (location ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  const code = parts.at(-1) ?? "";
  if (!/^[A-Z]{2}$/.test(code)) return parts.join(", ") || null;
  let country: string | undefined;
  try {
    country = new Intl.DisplayNames([locale], { type: "region" }).of(code);
  } catch {
    // Not a country's code after all.
  }
  const place = country ?? code;
  return parts.length > 1 && parts[0] !== place ? `${parts[0]}, ${place}` : place;
}

/** A name as the server keeps it: letters, digits, spaces and `-_'’()`, up to 60. */
export function cleanDeviceName(raw: string): string {
  const words = raw.replace(/[^\p{Alphabetic}\p{N}\-_'’()]/gu, " ").split(/\s+/).filter(Boolean).join(" ");
  return [...words].slice(0, MAX).join("").trim();
}

function stored(key: string): string {
  try {
    return cleanDeviceName(localStorage.getItem(key) ?? "");
  } catch {
    return "";
  }
}

const listeners = new Set<() => void>();

function keep(key: string, value: string): void {
  const before = deviceName();
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    return;
  }
  if (deviceName() !== before) for (const l of [...listeners]) l();
}

/** This computer's name: the one the user gave it, or the system's. Until the system's is read,
 *  the very first time Nyxs opens, the system itself ("Windows"). */
export function deviceName(): string {
  return stored(CHOSEN) || stored(SYSTEM) || platformName(devicePlatform());
}

/** Calls `cb` each time the name changes. Answers how to stop. */
export function onDeviceNameChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export const useDeviceName = (): string => useSyncExternalStore(onDeviceNameChange, deviceName);

/** The name the user gives this computer; an empty one goes back to the system's. */
export const setDeviceName = (name: string): void => keep(CHOSEN, cleanDeviceName(name));

let reading: Promise<string> | null = null;

/** The name once the system's is known. */
export function loadDeviceName(): Promise<string> {
  reading ??= invoke<string>("device_name")
    .then((name) => {
      if (typeof name === "string" && cleanDeviceName(name)) keep(SYSTEM, cleanDeviceName(name));
    })
    .catch(() => {
      reading = null;
    })
    .then(deviceName);
  return reading.then(deviceName);
}
