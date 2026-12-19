import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { useConfirm } from "@/lib/useConfirm";
import { cloudUnavailable } from "@/lib/cloud/devices";
import { DISK_WARN, machineMoving, machineView, readMachine, restartMachine, wakeMachine, wipeMachine, type MachineInfo, type MachineView } from "@/lib/cloud/machine";
import { notePlaces, placeNotes } from "@/lib/cloud/places";
import { PaneGroup, PaneRow, paneButtonClass } from "../settingsControls";
import { cloudErrorText, joined } from "./cloudText";

/** How often it's looked at: often while it's on its way somewhere. */
const MOVING_MS = 2_000;
const STILL_MS = 15_000;
/** What was asked shows as under way until it's seen to happen, at most this long. */
const ASKED_MS = 60_000;

const gigabytes = (bytes: number, locale: string): string =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / 1024 ** 3)} GB`;

type Asked = { what: "restart" | "wipe"; at: number; left: boolean };

/** Settings › the account's cloud computer: how it is, its disk, and restarting or deleting it. */
export function MachineGroup() {
  const c = useTranslations().cloud;
  const locale = getLanguage();
  const [machine, setMachine] = useState<MachineInfo | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirm, confirmElement] = useConfirm();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const seen = (m: MachineInfo) => {
    if (!alive.current) return;
    setMachine(m);
    setError(null);
    // Its sign-ins went with its disk.
    if (m.state === "new" && placeNotes().codex === "in") notePlaces({ codex: "out" });
    setAsked((a) => {
      if (!a || Date.now() - a.at > ASKED_MS) return null;
      if (a.what === "wipe") return m.state === "new" ? null : a;
      // Restarted once it's awake again after having been something else.
      if (m.state !== "awake") return a.left ? a : { ...a, left: true };
      return a.left ? null : a;
    });
  };

  const view: MachineView | null = machine && (asked?.what === "restart" ? "waking" : machineView(machine));
  const often = asked !== null || (view !== null && machineMoving(view));
  // Only reads: having this page open neither wakes the computer nor keeps it awake.
  useEffect(() => {
    let on = true;
    let timer: number | undefined;
    const look = async () => {
      if (!document.hidden) {
        try {
          const m = await readMachine();
          if (on) seen(m);
        } catch (e) {
          if (on) setError(e);
        }
      }
      if (on) timer = window.setTimeout(() => void look(), often ? MOVING_MS : STILL_MS);
    };
    void look();
    return () => {
      on = false;
      window.clearTimeout(timer);
    };
  }, [often]);

  const ask = async (send: () => Promise<MachineInfo>, what?: Asked["what"]) => {
    setBusy(true);
    try {
      const m = await send();
      if (what) setAsked({ what, at: Date.now(), left: false });
      seen(m);
    } catch (e) {
      if (alive.current) setError(e);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const restart = async () => {
    if (await confirm({ title: c.pcRestartTitle, message: c.pcRestartMessage, confirmLabel: c.pcRestart, cancelLabel: c.cancel })) await ask(restartMachine, "restart");
  };
  const wipe = async () => {
    // Asked now: a message may have been written since this page last looked.
    const queued = (await readMachine().catch(() => machine))?.queuedMessages ?? 0;
    if (!alive.current) return;
    const message = joined(locale, [c.wipeMessage, ...(queued > 0 ? [c.wipeQueued] : []), c.wipeNoUndo]);
    if (await confirm({ title: c.wipeTitle, message, confirmLabel: c.wipe, cancelLabel: c.cancel, danger: true, focusCancel: true })) await ask(wipeMachine, "wipe");
  };

  if (!machine || !view) {
    // A server from before the computers: nothing to show, and nothing went wrong.
    if (!error || cloudUnavailable(error)) return null;
    return (
      <PaneGroup title={c.pcTitle}>
        <p className="py-3 text-[14px] leading-5 text-text-300">{cloudErrorText(c, error)}</p>
      </PaneGroup>
    );
  }

  const dot = (color: string) => <span aria-hidden className={`size-2 shrink-0 rounded-full ${color}`} />;
  const spinner = <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin text-text-400" />;
  const shown: Record<MachineView, { mark: ReactNode; title: string; desc: string }> = {
    awake: { mark: dot("bg-success"), title: c.pcAwake, desc: c.pcAwakeDesc },
    new: { mark: dot("bg-text-500"), title: c.pcNew, desc: c.pcNewDesc },
    asleep: { mark: dot("bg-text-500"), title: c.pcAsleep, desc: c.pcAsleepDesc },
    waking: { mark: spinner, title: c.pcWaking, desc: c.pcWakingDesc },
    restoring: { mark: spinner, title: c.pcRestoring.replace("{n}", String(machine.progress ?? 0)), desc: c.pcRestoringDesc },
    waiting: { mark: spinner, title: c.pcWaiting, desc: c.pcWaitingDesc },
    failed: { mark: dot("bg-danger"), title: c.pcFailed, desc: c.pcFailedDesc },
    diskMissing: { mark: dot("bg-danger"), title: c.pcFailed, desc: c.pcDiskMissingDesc },
    diskFull: { mark: dot("bg-warning"), title: c.pcDiskFull, desc: c.pcDiskFullDesc },
    boxDisk: { mark: dot("bg-text-500"), title: c.pcAsleep, desc: c.pcBoxDiskDesc },
  };
  const { mark, title, desc } = shown[view];
  const wiping = asked?.what === "wipe";
  const still = { type: "button" as const, className: paneButtonClass, disabled: busy || wiping };
  const { diskBytes: used, diskLimitBytes: limit } = machine;
  const share = used !== null && limit ? used / limit : null;

  return (
    <PaneGroup title={c.pcTitle}>
      <PaneRow label={<>{mark}<span role="status">{title}</span></>} desc={desc}>
        {view === "awake" && <button {...still} onClick={() => void restart()}>{c.pcRestart}</button>}
        {(view === "asleep" || view === "diskFull" || view === "boxDisk") && <button {...still} onClick={() => void ask(wakeMachine)}>{c.pcWake}</button>}
        {(view === "failed" || view === "diskMissing") && <button {...still} onClick={() => void ask(wakeMachine)}>{c.pcRetry}</button>}
      </PaneRow>
      {view !== "new" && view !== "diskMissing" && share !== null && (
        <div data-setting-row className="py-3">
          <div className="flex items-center justify-between gap-6 text-[14px] leading-5 text-text-100">
            <span data-setting-label>{c.disk}</span>
            <span className="tabular-nums text-text-300">{c.diskUsed.replace("{used}", gigabytes(used ?? 0, locale)).replace("{total}", gigabytes(limit ?? 0, locale))}</span>
          </div>
          <div
            role="meter"
            aria-label={c.disk}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.min(100, Math.round(share * 100))}
            className="mt-2 h-1.5 overflow-hidden rounded-[6px] bg-text-100/10"
          >
            <div className={`h-full rounded-[6px] ${share >= DISK_WARN ? "bg-warning" : "bg-accent"}`} style={{ width: `${Math.min(100, share * 100)}%` }} />
          </div>
          {/* Stopped for it, it already says what to do. */}
          {share >= DISK_WARN && view !== "diskFull" && <p className="mt-2 text-[14px] leading-5 text-text-300">{share >= 1 ? c.diskFull : c.diskLow}</p>}
        </div>
      )}
      {view !== "new" && (
        <PaneRow label={c.wipe} desc={c.wipeDesc}>
          <button {...still} onClick={() => void wipe()}>
            {wiping && <Loader2 className="size-3.5 animate-spin" />}
            {c.wipeButton}
          </button>
        </PaneRow>
      )}
      {error !== null && <p role="alert" className="py-3 text-[14px] leading-5 text-danger">{cloudErrorText(c, error)}</p>}
      {confirmElement}
    </PaneGroup>
  );
}
