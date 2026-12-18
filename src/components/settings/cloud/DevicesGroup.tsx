import { useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { getAuthSnapshot } from "@/lib/auth";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { relativeTime, useMinuteClock } from "@/lib/time";
import { useConfirm } from "@/lib/useConfirm";
import { cn } from "@/lib/utils";
import type { CloudDevice } from "@/lib/cloud/devices";
import { deviceName, placeName, platformName, useDeviceName } from "@/lib/cloud/deviceName";
import { addDeviceAgain, answered, approveDevice, confirmDeviceCode, removeDevice, renameDevice, sendDeviceCode, type CloudSyncState } from "@/lib/cloud/keySync";
import { CloudError } from "@/lib/cloud/cloudApi";
import { PaneBadge, PaneGroup, PaneRow, paneButtonClass, paneFieldClass } from "../settingsControls";
import { cloudErrorText, listOf, maskedEmail, sentences, timeLeft } from "./cloudText";
import { useNotMine } from "./useNotMine";

const MINUTE = 60_000;
/** The server sends no other code until this long after the last one. */
const RESEND_MS = 60_000;
const primaryClass = cn(paneButtonClass, "bg-accent text-bg-0 hover:bg-accent-hover");

/** Settings › the account's computers: the ones that wait to be approved, this one and the rest. */
export function DevicesGroup({ sync, onOpenAccount }: { sync: CloudSyncState; onOpenAccount: () => void }) {
  const c = useTranslations().cloud;
  const locale = getLanguage();
  const now = useMinuteClock();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirm, confirmElement] = useConfirm();
  const [notMine, notMineElement] = useNotMine(onOpenAccount);

  const me = sync.device;
  const approved = me?.status === "approved";
  const others = sync.devices.filter((d) => d.id !== me?.id);
  const waiting = others.filter((d) => d.status === "pending");
  const rest = others.filter((d) => d.status === "approved");

  const run = async (id: string, action: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  /** How long ago, under a minute as `recent`: the clock here moves once a minute. */
  const ago = (iso: string | null, recent: string, long = "{ago}") => {
    if (!iso) return null;
    const at = Date.parse(iso);
    return now - at < MINUTE ? recent : long.replace("{ago}", relativeTime(at, locale, now));
  };
  const about = (d: CloudDevice, when?: string | null) => [platformName(d.platform), placeName(d.location, locale), when].filter(Boolean).join(" · ");
  const remove = async (d: CloudDevice) => {
    const ok = await confirm({ title: c.removeDeviceTitle.replace("{name}", d.name), message: c.removeDeviceMessage, confirmLabel: c.remove, cancelLabel: c.cancel, danger: true });
    if (ok) await run(d.id, () => removeDevice(d.id));
  };

  return (
    <PaneGroup title={c.devicesHeading}>
      {waiting.map((d) => (
        <PaneRow key={d.id} label={d.name} desc={sentences(locale, [about(d, ago(d.createdAt, c.justNow)), c.wantsKeys.replace(/[.。।]$/, "")])}>
          {approved && (
            <>
              <button type="button" className={paneButtonClass} disabled={busy !== null} onClick={() => void run(d.id, () => notMine(d.id).then(() => answered(d.id)))}>
                {c.notMine}
              </button>
              <button type="button" className={primaryClass} disabled={busy !== null} onClick={() => void run(d.id, () => approveDevice(d.id).then(() => answered(d.id)))}>
                {busy === d.id && <Loader2 className="size-3.5 animate-spin" />}
                {c.approve}
              </button>
            </>
          )}
        </PaneRow>
      ))}
      <ThisDevice sync={sync} about={me ? about(me) : ""} approvers={rest.map((d) => d.name)} />
      {rest.map((d) => (
        <PaneRow key={d.id} label={d.name} desc={about(d, ago(d.lastSeenAt, c.seenNow, c.seen))}>
          {approved && (
            <button type="button" className={paneButtonClass} disabled={busy !== null} onClick={() => void remove(d)}>
              {busy === d.id && <Loader2 className="size-3.5 animate-spin" />}
              {c.remove}
            </button>
          )}
        </PaneRow>
      ))}
      {error !== null && <p role="alert" className="py-3 text-[14px] leading-5 text-danger">{cloudErrorText(c, error)}</p>}
      {confirmElement}
      {notMineElement}
    </PaneGroup>
  );
}

/** The row of the computer in use: its name, and how to approve it while it waits. */
function ThisDevice({ sync, about, approvers }: { sync: CloudSyncState; about: string; approvers: string[] }) {
  const c = useTranslations().cloud;
  const locale = getLanguage();
  const name = useDeviceName();
  const [draft, setDraft] = useState<string | null>(null);
  /** The code that was emailed: when it can be sent again and when it stops working. */
  const [sent, setSent] = useState<{ again: number; ends: number } | null>(null);
  const [now, setNow] = useState(0);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const status = sync.device?.status;
  const expired = sent !== null && now >= sent.ends;
  const counting = status === "pending" && sent !== null && !expired;
  useEffect(() => {
    if (!counting) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [counting]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      // Approved meanwhile from another computer: there's nothing left to do.
      if (!(e instanceof CloudError && e.code === "already_approved")) setError(e);
      // Out of tries or of time: another code has to be sent.
      if (e instanceof CloudError && e.code === "code_expired") setSent(null);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    run(async () => {
      const seconds = await sendDeviceCode(locale);
      const at = Date.now();
      setCode("");
      setNow(at);
      setSent({ again: at + RESEND_MS, ends: at + seconds * 1000 });
    });
  const confirm = () => run(() => confirmDeviceCode(code));
  const rename = () => {
    const next = (draft ?? "").trim();
    setDraft(null);
    if (next !== deviceName()) void run(() => renameDevice(next));
  };
  const button = (label: string, onClick: () => void, className = paneButtonClass, disabled = false) => (
    <button type="button" className={className} disabled={busy || disabled} onClick={onClick}>
      {busy && <Loader2 className="size-3.5 animate-spin" />}
      {label}
    </button>
  );
  // A code that was wrong no longer matters once it has expired.
  const over = expired && status === "pending" && (error === null || (error instanceof CloudError && error.code === "wrong_code"));
  const said = over ? c.codeExpired : error !== null ? cloudErrorText(c, error) : "";
  const failure = said && <p role="alert" className="pb-3 text-[14px] leading-5 text-danger">{said}</p>;

  if (draft !== null)
    return (
      <form
        data-setting-row
        className="flex items-center justify-between gap-6 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          rename();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        }}
      >
        <input autoFocus aria-label={c.deviceNameLabel} value={draft} maxLength={60} spellCheck={false} onChange={(e) => setDraft(e.target.value)} className={cn(paneFieldClass, "w-[280px]")} />
        <div className="flex shrink-0 items-center gap-2">
          {button(c.cancel, () => setDraft(null))}
          <button type="submit" className={paneButtonClass}>{c.save}</button>
        </div>
      </form>
    );

  const label = <>{name}<PaneBadge>{c.thisDevice}</PaneBadge></>;
  let desc: ReactNode = about;
  let control = button(c.rename, () => setDraft(name));
  if (status === "pending") {
    const byMail = !sync.mailDisabled;
    const from = listOf(locale, approvers, "disjunction");
    const how = approvers.length ? (byMail ? c.pendingFromOrCode : c.pendingFrom).replace("{devices}", from) : byMail ? c.pendingCode : "";
    desc = [c.pendingHere, how].filter(Boolean).join(locale === "ja-JP" ? "" : " ");
    const wait = counting ? Math.ceil((sent.again - now) / 1000) : 0;
    const failed = error instanceof CloudError && error.code === "mail_failed";
    const ask = wait > 0 ? c.resendIn.replace("{n}", String(wait)) : failed ? c.pcRetry : counting ? c.resendCode : c.sendCode;
    control = byMail ? button(ask, () => void send(), cn(paneButtonClass, "tabular-nums"), wait > 0) : control;
  } else if (status === "revoked") {
    desc = c.removedHere;
    control = button(c.addAgain, () => void run(addDeviceAgain));
  } else if (!status) {
    desc = sync.error instanceof CloudError && sync.error.code === "too_many_devices" ? c.tooManyDevices : "";
  }

  return (
    <div>
      <PaneRow label={label} desc={desc}>{control}</PaneRow>
      {counting && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length === 6) void confirm();
          }}
        >
          <PaneRow sub label={c.codeLabel} desc={c.codeDesc.replace("{email}", maskedEmail(getAuthSnapshot()?.email ?? "")).replace("{time}", timeLeft(locale, (sent.ends - now) / 1000))}>
            <input
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label={c.codeLabel}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className={cn(paneFieldClass, "w-[86px] text-center tabular-nums tracking-[0.15em]")}
            />
            <button type="submit" className={paneButtonClass} disabled={busy || code.length !== 6}>{c.confirmCode}</button>
          </PaneRow>
        </form>
      )}
      {failure}
    </div>
  );
}
