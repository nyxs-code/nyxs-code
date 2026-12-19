import { call } from "./cloudApi";

// The account's cloud computer, for Settings (docs/nube-spec.md, "Rutas de la app"). Reading it is
// always a plain GET: looking at the page neither wakes it nor counts as using it.

export interface MachineInfo {
  state: "new" | "waking" | "awake" | "sleeping" | "asleep" | "archiving" | "archived" | "restoring";
  detail: string | null;
  /** 0 to 100 while an archived disk comes back. */
  progress: number | null;
  /** It was asked to wake up and hasn't yet. */
  waking: boolean;
  diskBytes: number | null;
  diskLimitBytes: number | null;
  lastActivityAt: string | null;
  online: boolean;
  /** Messages in its sessions that it hasn't read yet: deleting it takes them back. */
  queuedMessages?: number;
}

export const readMachine = (): Promise<MachineInfo> => call("/machine");
export const wakeMachine = (): Promise<MachineInfo> => call("/machine/wake", { method: "POST" });
export const restartMachine = (): Promise<MachineInfo> => call("/machine/restart", { method: "POST" });
export const wipeMachine = (): Promise<MachineInfo> => call("/machine", { method: "DELETE" });

/** What Settings says of it. */
export type MachineView = "awake" | "new" | "asleep" | "waking" | "restoring" | "waiting" | "failed" | "diskMissing" | "diskFull" | "boxDisk";

/** The reasons a wake didn't work. Any other `detail` of one at rest (it stopped, its archive or its
 *  deletion will be tried again) says nothing the user can act on. */
const FAILED = new Set(["start_failed", "image_missing", "restore_failed"]);

export function machineView(m: Pick<MachineInfo, "state" | "detail" | "waking">): MachineView {
  if (m.state === "awake" || m.state === "restoring" || m.state === "waking") return m.state;
  if (m.waking) return m.detail === "box_full" ? "waiting" : "waking";
  if (m.detail === "disk_missing") return "diskMissing";
  // Stopped by the server: it went on writing past its space, or the server's own disk was filling up.
  if (m.detail === "disk_full") return "diskFull";
  if (m.detail === "box_disk") return "boxDisk";
  if (m.detail && FAILED.has(m.detail)) return "failed";
  return m.state === "new" ? "new" : "asleep";
}

/** Whether it's on its way to another state, so it's worth asking often. */
export const machineMoving = (v: MachineView): boolean => v === "waking" || v === "restoring" || v === "waiting";

/** From here on the disk is shown as nearly full. Full, its sessions start no tasks. */
export const DISK_WARN = 0.9;
