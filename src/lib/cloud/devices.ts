import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { AUTH_BASE } from "@/lib/auth";
import { invoke } from "@/lib/ipc";
import { call, CloudError } from "./cloudApi";
import { deviceName, devicePlatform, loadDeviceName } from "./deviceName";

// The account's computers and the pass this one acts with (docs/nube-spec.md, "El equipo y su
// permiso"). The private key never comes here: Rust keeps it and opens what is sealed to it.

export interface CloudDevice {
  id: string;
  name: string;
  platform: string;
  location: string | null;
  status: "pending" | "approved" | "revoked";
  createdAt: string | null;
  approvedAt: string | null;
  lastSeenAt: string | null;
  /** It has every shared key changed before this. */
  syncedAt: string | null;
}

/** Whether reading the cloud failed because this account doesn't have it: a server without it,
 *  turned off, or not open to this account yet. */
export function cloudUnavailable(e: unknown): boolean {
  return e instanceof CloudError && (e.code === "cloud_disabled" || e.code === "not_allowed" || e.status === 404 || e.status === 405);
}

export const devicePublicKey = (uid: string): Promise<string> => invoke<string>("cloud_device_key", { account: uid });

/** Another key pair, for a computer that was removed and the user adds again. */
export const renewDeviceKey = (uid: string): Promise<string> => invoke<string>("cloud_device_renew_key", { account: uid });

/** Opens what the server encrypted for this computer. */
export const openSealed = (uid: string, device: string, what: "grant" | "secrets", sealed: string): Promise<string> =>
  invoke<string>("cloud_device_open", { account: uid, device, what, sealed });

export async function listDevices(): Promise<CloudDevice[]> {
  const out = await call<{ devices?: CloudDevice[] }>("/devices");
  // Any other answer isn't this API's: a server without it, or something in between.
  if (!Array.isArray(out?.devices)) throw new CloudError("The cloud didn't answer with the account's computers.", 404);
  return out.devices;
}

/** Tells the account about this computer. The same key gives the same one back, with its name
 *  up to date. */
export async function registerDevice(publicKey: string): Promise<CloudDevice> {
  return call<CloudDevice>("/devices", { method: "POST", body: { name: await loadDeviceName().then(deviceName), platform: devicePlatform(), publicKey } });
}

let grant: { uid: string; device: string; text: string; until: number } | null = null;

export const forgetGrant = (): void => {
  grant = null;
};

async function grantFor(uid: string, device: string): Promise<string> {
  if (grant?.uid === uid && grant.device === device && Date.now() < grant.until) return grant.text;
  const out = await call<{ sealed: string; expiresIn: number }>(`/devices/${device}/grant`, { method: "POST" });
  const text = await openSealed(uid, device, "grant", out.sealed);
  // Another is asked for in its last minute.
  grant = { uid, device, text, until: Date.now() + (out.expiresIn - 60) * 1000 };
  return text;
}

/** Makes a request with this computer's pass. When the server no longer takes it, another is asked
 *  for, once. */
export async function withPass<T>(uid: string, device: string, request: (pass: string) => Promise<T>): Promise<T> {
  for (let again = false; ; again = true) {
    const pass = await grantFor(uid, device);
    try {
      return await request(pass);
    } catch (e) {
      if (again || !(e instanceof CloudError) || e.code !== "device_required") throw e;
      forgetGrant();
    }
  }
}

/** A request made as this computer. */
export const callAsDevice = <T>(uid: string, device: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> =>
  withPass(uid, device, (pass) => call<T>(path, { ...init, headers: { "X-Nyxs-Device": pass } }));

/** Whether this computer was removed from the account, for when its session is no longer good: asked
 *  with no session. Only a plain yes counts. */
export async function askIfRemoved(device: { id: string; publicKey: string }): Promise<boolean> {
  const res = await (tauriFetch as unknown as typeof fetch)(`${AUTH_BASE}/api/cloud/devices/${device.id}/removed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publicKey: device.publicKey }),
  });
  if (!res.ok) return false;
  const body = (await res.json().catch(() => null)) as { removed?: unknown } | null;
  return body?.removed === true;
}
