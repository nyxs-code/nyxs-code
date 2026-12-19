import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { getCurrentUserId } from "@/lib/auth";
import { canShareKey, cloudSupport } from "@/lib/cloud/cloudCredentials";
import { cancelCodexInCloud, connectCodexInCloud, disconnectCodexInCloud, lookAtCodex } from "@/lib/cloud/codexCloud";
import { CloudError } from "@/lib/cloud/cloudApi";
import { cancelClaudeConnect, CLAUDE_CLOUD_KEY, connectClaude, keepClaude, keptHere } from "@/lib/cloud/keptKeys";
import { cloudSyncState, holders, isAnothers, shareCloudKey, syncNow, type CloudSyncState } from "@/lib/cloud/keySync";
import { claudeEnds, endsSoon, keepOnlyHere, notePlaces, usePlaceNotes } from "@/lib/cloud/places";
import { getLanguage, localizedError, useTranslations } from "@/lib/i18n";
import { PROVIDERS, type ProviderId } from "@/lib/models";
import type { Settings } from "@/lib/settings";
import { useConfirm } from "@/lib/useConfirm";
import { PaneGroup, PaneRow, SettingsToggle, paneButtonClass } from "../settingsControls";
import { cloudErrorText, joined, listOf, longDate } from "./cloudText";
import { Failure, TokenField } from "./TokenField";
import { useKeyPlaces, type KeyPlaces, type PlacedKey } from "./useKeyPlaces";

interface Props {
  id: ProviderId;
  settings: Settings;
  sync: CloudSyncState;
  /** Connected on this computer. */
  on: boolean;
  /** The account it's connected as here, when it's known. */
  who?: string;
  /** Connecting the cloud follows at once: the user has just pressed Connect. */
  auto?: boolean;
  onAutoDone?: () => void;
}

const spinner = <Loader2 aria-hidden className="size-4 animate-spin text-text-400" />;

/** A provider's page in Settings › Providers: where it works. This computer, the cloud with its
 *  projects, and the user's other computers, each with its switch. */
export function PlacesGroup(props: Props) {
  const c = useTranslations().cloud;
  const { id, settings } = props;
  const support = cloudSupport(id, settings);
  if (id === "claude-code") return <ClaudePlaces {...props} />;
  if (id === "codex-cli") return <CodexPlaces {...props} />;
  if (!support.ok)
    return (
      <PaneGroup title={c.whereWorks}>
        <HereRow {...props} />
        <PaneRow label={c.cloudAndProjects} desc={support.reason === "local" ? c.localOnly : c.cliOnly} />
      </PaneGroup>
    );
  return <ApiKeyPlaces {...props} cloudKey={support.key} />;
}

function HereRow({ on, who, desc, children }: Pick<Props, "on" | "who"> & { desc?: string; children?: ReactNode }) {
  const t = useTranslations();
  const said = desc ?? (who ? t.settings.claudeCode.connectedAs.replace("{account}", who) : t.settings.providerConnected);
  return (
    <PaneRow label={t.cloud.thisDevice} desc={on ? said : t.cloud.notConnectedHere}>
      {on ? <Check aria-hidden className="size-4 text-green-500" /> : children}
    </PaneRow>
  );
}

/** The user's other computers, for a key that means the same in all of them. */
function DevicesRow({ k, places, sync }: { k: PlacedKey; places: KeyPlaces; sync: CloudSyncState }) {
  const c = useTranslations().cloud;
  const item = sync.items?.find((i) => i.key === k.key);
  const place = places.place(k);
  const on = place === "devices" || (!k.here && !!item?.devices);
  const names = on && item ? holders(sync.devices, item.updatedAt, sync.device?.id).map((d) => d.name) : [];
  const desc = !places.approved ? c.approveFirst : names.length ? c.onDevices.replace("{devices}", listOf(getLanguage(), names)) : c.otherDevicesDesc;
  return (
    <PaneRow label={c.otherDevices} desc={desc}>
      <SettingsToggle label={c.otherDevices} checked={on} disabled={!places.approved || !k.here || places.busy === k.key} onChange={(v) => void places.put(k, v ? "devices" : "cloud")} />
    </PaneRow>
  );
}

/** Takes it out of the cloud: this computer's own, or one that it doesn't have. */
const takeOut = (k: PlacedKey, places: KeyPlaces) => (places.place(k) === "here" ? places.forget(k) : places.put(k, "here"));

/** A provider reached with an API key. */
function ApiKeyPlaces({ id, settings, sync, on, auto, onAutoDone, cloudKey }: Props & { cloudKey: string }) {
  const t = useTranslations();
  const c = t.cloud;
  const [, confirmElement, places] = useKeyPlaces(sync);
  /** Why the last change here didn't go, and what it was. */
  const [failed, setFailed] = useState<{ why: unknown; wanted: boolean } | null>(null);
  const item = sync.items?.find((i) => i.key === cloudKey);
  const k: PlacedKey = { key: cloudKey, name: id === "custom" ? t.settings.customProviderName : PROVIDERS[id].name, here: on, shareable: canShareKey(id, settings) };
  const place = places.place(k);
  /** The cloud has another one than this computer. */
  const other = on && !!item && place === "here";
  const inCloud = !!item || place !== "here";
  const locked = !!item?.devices && !places.approved;
  const change = async (wanted: boolean) => {
    setFailed(null);
    await (wanted ? places.put(k, "cloud") : takeOut(k, places));
    const why = cloudSyncState().error;
    if (why) setFailed({ why, wanted });
  };
  useAuto(auto, onAutoDone, !!sync.items && !(inCloud && !other), () => void change(true));
  return (
    <PaneGroup title={c.whereWorks}>
      <HereRow on={on} desc={c.hereWithKey}>
        {item?.devices && places.approved && sync.ledger.declined.includes(cloudKey) && (
          <button type="button" className={paneButtonClass} onClick={() => void places.take(cloudKey)}>{c.useHere}</button>
        )}
      </HereRow>
      <PaneRow label={c.cloudAndProjects} desc={other ? c.cloudUsesOtherKey : inCloud ? c.keyInCloud : c.keyNotInCloud}>
        {other && !locked && (
          <button type="button" className={paneButtonClass} onClick={() => void places.put(k, item.devices ? "devices" : "cloud")}>{c.useThisKey}</button>
        )}
        {places.busy === cloudKey ? spinner : <SettingsToggle label={c.cloudAndProjects} checked={inCloud} disabled={!sync.items || locked} onChange={(v) => void change(v)} />}
      </PaneRow>
      {k.shareable && inCloud && !other && <DevicesRow k={k} places={places} sync={sync} />}
      {failed && failed.wanted !== !!item && <Failure>{cloudErrorText(c, failed.why)}</Failure>}
      {confirmElement}
    </PaneGroup>
  );
}

/** Claude Code: the cloud works on a long-lived token of the user's subscription, which connecting
 *  gets in the browser. The sign-in of this computer renews itself and can't be shared. */
function ClaudePlaces({ sync, on, who, auto, onAutoDone }: Props) {
  const c = useTranslations().cloud;
  const locale = getLanguage();
  const notes = usePlaceNotes();
  const [, confirmElement, places] = useKeyPlaces(sync);
  const [state, setState] = useState<"idle" | "connecting" | "pasting" | "sending">("idle");
  const [error, setError] = useState("");
  /** Connected just now, and the cloud didn't take it: why, if it said. */
  const [refused, setRefused] = useState<{ why: unknown } | null>(null);
  // Closing the page doesn't leave a sign-in waiting that nobody sees.
  useEffect(() => cancelClaudeConnect, []);

  const name = PROVIDERS["claude-code"].name;
  // Without a connection the sync doesn't get to look at what this computer has.
  const here = !!sync.kept.CLAUDE_CODE_OAUTH_TOKEN?.digest || refused !== null;
  const item = sync.items?.find((i) => i.key === CLAUDE_CLOUD_KEY);
  const k: PlacedKey = { key: CLAUDE_CLOUD_KEY, name, here, shareable: true, token: true };
  const unsent = here && !item && state !== "sending" && (refused !== null || sync.ledger.pending[CLAUDE_CLOUD_KEY]?.op === "put");
  const why = sync.error ?? refused?.why;
  const ends = claudeEnds(sync, notes);

  const inCloud = () => !!cloudSyncState().items?.some((i) => i.key === CLAUDE_CLOUD_KEY);
  /** Puts in the cloud the one that has just been connected here. `over`: in place of the one it has. */
  const send = async (over = false) => {
    setState("sending");
    await syncNow();
    // Another computer put one there meanwhile: that choice stays.
    if (over ? isAnothers(cloudSyncState(), CLAUDE_CLOUD_KEY) : !inCloud()) await shareCloudKey(CLAUDE_CLOUD_KEY, "cloud");
    setRefused(inCloud() ? null : { why: cloudSyncState().error });
    setState("idle");
  };
  const connect = async () => {
    const uid = getCurrentUserId();
    if (!uid) return;
    const over = inCloud();
    keepOnlyHere("claude-code", false);
    setState("connecting");
    setError("");
    try {
      const out = await connectClaude(uid);
      if (out.outcome === "connected") {
        const { digest } = await keptHere(uid, CLAUDE_CLOUD_KEY).catch(() => ({ digest: "" }));
        if (digest) notePlaces({ claude: { digest, at: Date.now() } });
        return await send(over);
      }
      if (out.outcome === "notInstalled") setError(c.claudeNotInstalled);
      if (out.outcome === "failed") setError(out.detail ? c.claudeFailedWhy.replace("{error}", out.detail) : c.claudeFailed);
      setState(out.outcome === "cancelled" ? "idle" : "pasting");
    } catch (e) {
      setError(c.claudeFailedWhy.replace("{error}", e instanceof Error ? e.message : String(e)));
      setState("pasting");
    }
  };
  const paste = async (token: string) => {
    const uid = getCurrentUserId();
    if (!uid) return;
    const over = inCloud();
    await keepClaude(uid, token);
    setError("");
    await send(over);
  };
  const change = async (v: boolean) => {
    if (v) return here ? (keepOnlyHere("claude-code", false), await places.put(k, "cloud")) : await connect();
    await takeOut(k, places);
    if (!inCloud()) {
      keepOnlyHere("claude-code", true);
      setRefused(null);
    }
  };
  useAuto(auto, onAutoDone, !!sync.items && !item, () => void (here ? send() : connect()));

  const other = here && isAnothers(sync, CLAUDE_CLOUD_KEY);
  const locked = !!item?.devices && !places.approved;
  const desc = () => {
    if (state === "connecting") return c.claudeWaiting;
    if (unsent) return c.claudeNotSent;
    if (!item) return c.planNotInCloud;
    if (other) return c.cloudUsesAnother;
    return joined(locale, [c.planInCloud, ...(ends === null ? [] : [c.planUntil.replace("{date}", longDate(locale, ends))])]);
  };
  return (
    <PaneGroup title={c.whereWorks}>
      <HereRow on={on} who={who}>
        {item?.devices && places.approved && sync.ledger.declined.includes(CLAUDE_CLOUD_KEY) && (
          <button type="button" className={paneButtonClass} onClick={() => void places.take(CLAUDE_CLOUD_KEY)}>{c.useHere}</button>
        )}
      </HereRow>
      <div>
        <PaneRow label={c.cloudAndProjects} desc={desc()}>
          {state === "connecting" ? (
            <>
              {spinner}
              <button type="button" className={paneButtonClass} onClick={cancelClaudeConnect}>{c.cancel}</button>
            </>
          ) : state === "sending" || places.busy ? spinner : (
            <>
              {unsent && <button type="button" className={paneButtonClass} onClick={() => void send()}>{c.pcRetry}</button>}
              {item && !locked && endsSoon(ends) && <button type="button" className={paneButtonClass} onClick={() => void connect()}>{c.renew}</button>}
              {!unsent && <SettingsToggle label={c.cloudAndProjects} checked={!!item} disabled={!sync.items || locked} onChange={(v) => void change(v)} />}
            </>
          )}
        </PaneRow>
        {error && <Failure>{error}</Failure>}
        {unsent && why ? <Failure>{cloudErrorText(c, why)}</Failure> : null}
        {state === "pasting" && (
          <>
            <p className="pb-2 text-[14px] leading-5 text-text-300">{c.claudeDesc}</p>
            <TokenField name={name} save={paste} onDone={() => { setState("idle"); setError(""); }} />
          </>
        )}
      </div>
      {item && !other && <DevicesRow k={k} places={places} sync={sync} />}
      {confirmElement}
    </PaneGroup>
  );
}

/** Codex: the cloud computer signs in to ChatGPT by itself, in the browser of this one. Or it works
 *  on the user's OpenAI key, when that is in the cloud. */
function CodexPlaces({ settings, sync, on, who, auto, onAutoDone }: Props) {
  const c = useTranslations().cloud;
  const notes = usePlaceNotes();
  const [state, setState] = useState<"idle" | "waking" | "browser" | "leaving">("idle");
  const [error, setError] = useState<unknown>(null);
  const [confirm, confirmElement] = useConfirm();
  useEffect(() => {
    void lookAtCodex();
    return cancelCodexInCloud;
  }, []);

  const support = cloudSupport("codex-cli", settings);
  const onKey = support.ok && !!sync.items?.some((i) => i.key === support.key);
  const signedIn = notes.codex === "in";
  const connect = async () => {
    keepOnlyHere("codex-cli", false);
    setError(null);
    setState("waking");
    const out = await connectCodexInCloud(() => setState("browser"));
    setState("idle");
    if (typeof out === "object") setError(out.failed);
  };
  const disconnect = async () => {
    if (!(await confirm({ title: c.codexOutTitle, message: c.codexOutMessage, confirmLabel: c.codexOutConfirm, cancelLabel: c.cancel }))) return;
    setError(null);
    setState("leaving");
    try {
      await disconnectCodexInCloud();
      keepOnlyHere("codex-cli", true);
    } catch (e) {
      setError(e);
    }
    setState("idle");
  };
  const cancel = () => {
    cancelCodexInCloud();
    setState("idle");
  };
  useAuto(auto, onAutoDone, !signedIn && !onKey && !!sync.items, () => void connect());

  const desc = state === "waking" ? c.codexWaking : state === "browser" ? c.codexInBrowser : signedIn ? c.codexInCloud : onKey ? c.codexOnKey : c.codexNotInCloud;
  const title = signedIn ? c.cloudOnlyRow : c.cloudAndProjects;
  return (
    <PaneGroup title={c.whereWorks}>
      <HereRow on={on} who={who} />
      <div>
        <PaneRow label={title} desc={desc}>
          {state === "leaving" ? spinner : state !== "idle" ? (
            <>
              {spinner}
              <button type="button" className={paneButtonClass} onClick={cancel}>{c.cancel}</button>
            </>
          ) : onKey && !signedIn ? (
            <button type="button" className={paneButtonClass} onClick={() => void connect()}>{c.codexUsePlan}</button>
          ) : (
            <SettingsToggle label={title} checked={signedIn} onChange={(v) => void (v ? connect() : disconnect())} />
          )}
        </PaneRow>
        {error !== null && <Failure>{error instanceof CloudError ? cloudErrorText(c, error) : localizedError(error) || c.claudeFailed}</Failure>}
      </div>
      {confirmElement}
    </PaneGroup>
  );
}

/** Starts connecting the cloud once, when the page opens for that and something is missing there. */
function useAuto(auto: boolean | undefined, done: (() => void) | undefined, missing: boolean, start: () => void) {
  const latest = useRef({ done, start });
  useEffect(() => {
    latest.current = { done, start };
  });
  useEffect(() => {
    if (!auto) return;
    // A moment later: a page that goes away at once (as when effects run twice) starts nothing, and
    // the one that stays still has it to do.
    const timer = setTimeout(() => {
      const { done, start } = latest.current;
      done?.();
      if (missing) start();
    }, 0);
    return () => clearTimeout(timer);
  }, [auto, missing]);
}
