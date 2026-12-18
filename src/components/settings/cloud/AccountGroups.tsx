import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink, Loader2, TriangleAlert } from "lucide-react";
import { useGithubConnect } from "@/components/projects/useGithubConnect";
import { getCurrentUserId } from "@/lib/auth";
import { GITHUB_CLOUD_KEY } from "@/lib/cloud/cloudCredentials";
import { cancelClaudeConnect, CLAUDE_CLOUD_KEY, connectClaude, forgetClaude, keepClaude } from "@/lib/cloud/keptKeys";
import { cloudSyncState, isAnothers, pasteToCloud, shareCloudKey, syncNow, type CloudSyncState } from "@/lib/cloud/keySync";
import { disconnectGithub, useGithubStatus } from "@/lib/githubAuth";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { PROVIDERS } from "@/lib/models";
import { handleExternalLinkClick } from "@/lib/openExternal";
import { consumePendingHighlight, onSettingHighlight } from "@/lib/settingsHighlight";
import { PaneGroup, PaneRow, paneButtonClass, paneFieldClass } from "../settingsControls";
import { GITHUB_TOKEN_SETTING } from "../settingsNav";
import { cloudErrorText, joined } from "./cloudText";
import { useKeyPlaces, whereItIs } from "./useKeyPlaces";

/** GitHub's form for a new token, with what the cloud does there selected: push branches
 *  (`contents`) and open pull requests. The user picks the repositories and how long it lasts. */
const NEW_GITHUB_TOKEN = "https://github.com/settings/personal-access-tokens/new?name=Nyxs+Cloud&contents=write&pull_requests=write";

const Failure = ({ children }: { children: ReactNode }) => <p role="alert" className="pb-3 text-[14px] leading-5 text-danger">{children}</p>;

/** Where the user pastes a token. `save` puts it where it goes. */
function TokenField({ name, save, onDone }: { name: string; save: (token: string) => Promise<void>; onDone: () => void }) {
  const c = useTranslations().cloud;
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await save(draft.trim());
      onDone();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.trim() && !busy) void submit();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onDone();
      }}
    >
      <div className="flex items-center gap-2 pb-3">
        <input
          autoFocus
          type="password"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={c.tokenPlaceholder}
          aria-label={`${name}: ${c.tokenPlaceholder}`}
          autoComplete="off"
          spellCheck={false}
          className={`${paneFieldClass} min-w-0 flex-1`}
        />
        <button type="button" className={paneButtonClass} onClick={onDone}>{c.cancel}</button>
        <button type="submit" className={paneButtonClass} disabled={busy || !draft.trim()}>
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          {c.saveToCloud}
        </button>
      </div>
      {error !== null && <Failure>{cloudErrorText(c, error)}</Failure>}
    </form>
  );
}

/** Settings › GitHub: the account connected on this computer and where its sign-in can be used. A
 *  token of the user's own, for the cloud, is the other way in. */
export function GithubGroup({ sync }: { sync: CloudSyncState }) {
  const t = useTranslations();
  const c = t.cloud;
  const g = t.github;
  const locale = getLanguage();
  const status = useGithubStatus();
  const { waiting, error, connect } = useGithubConnect();
  const [control, confirmElement] = useKeyPlaces(sync);
  const [pasting, setPasting] = useState(false);
  const connected = status.state === "connected";
  // Connected or disconnected, also from the Connectors page: the sync has to look again.
  useEffect(() => {
    if (status.state !== "loading") void syncNow();
  }, [status.state]);
  // Opened on the token's field, from a notice that says that it's missing.
  useEffect(() => {
    const open = () => {
      consumePendingHighlight(GITHUB_TOKEN_SETTING);
      setPasting(true);
    };
    if (consumePendingHighlight(GITHUB_TOKEN_SETTING)) open();
    return onSettingHighlight(GITHUB_TOKEN_SETTING, open);
  }, []);

  const item = sync.items?.find((i) => i.key === GITHUB_CLOUD_KEY);
  const renews = sync.kept.GITHUB_TOKEN?.renews === true;
  const anothers = connected && (isAnothers(sync, GITHUB_CLOUD_KEY) || (renews && !!item));
  const here = connected && !renews;
  const place = { key: GITHUB_CLOUD_KEY, name: "GitHub", shareable: true, token: true };
  const desc = renews ? c.githubRenews : anothers ? c.atHere : whereItIs(c, locale, sync, GITHUB_CLOUD_KEY, true);

  /** The cloud's token: the one that's missing, the one it has that isn't this account's, or
   *  another in place of this account's. */
  const token = () => {
    if (!sync.items || status.state === "loading") return null;
    const own = !!item && (!here || anothers);
    // One that every computer has isn't changed for a token of the cloud's alone.
    const field = pasting && !item?.devices;
    if (item && !own && !field) return null;
    const missing = connected && !item;
    const label = missing ? <><TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" />{c.tokenMissing}</> : c.ownToken;
    const why = missing
      ? joined(locale, [c.tokenMissingDesc, ...(here ? [c.tokenOrAccount.replace("{place}", c.placeCloud)] : [])])
      : own ? (anothers ? c.cloudUsesThis : whereItIs(c, locale, sync, GITHUB_CLOUD_KEY, false)) : c.ownTokenDesc;
    return (
      <div>
        <PaneRow label={label} desc={why}>
          {!field && !item?.devices && <button type="button" className={paneButtonClass} onClick={() => setPasting(true)}>{item ? c.changeToken : c.addToken}</button>}
          {own && control({ ...place, here: false })}
        </PaneRow>
        {field && (
          <>
            <p className="pb-2 text-[14px] leading-5 text-text-300">
              <a href={NEW_GITHUB_TOKEN} target="_blank" rel="noreferrer" onClick={handleExternalLinkClick} className="inline-flex items-center gap-1 text-accent hover:underline">
                {c.createToken}
                <ExternalLink aria-hidden className="size-3.5" />
              </a>{" "}
              {c.tokenHelp}
            </p>
            <TokenField name="GitHub" save={(v) => pasteToCloud(GITHUB_CLOUD_KEY, v)} onDone={() => setPasting(false)} />
          </>
        )}
      </div>
    );
  };

  return (
    <PaneGroup title="GitHub">
      {status.state === "loading" ? (
        <PaneRow label={g.account}>
          <Loader2 className="size-4 animate-spin text-text-400" />
        </PaneRow>
      ) : connected ? (
        <PaneRow label={c.githubHere.replace("{login}", status.login)} desc={desc}>
          {sync.items && here && control({ ...place, here })}
          <button type="button" className={paneButtonClass} onClick={disconnectGithub}>{g.disconnect}</button>
        </PaneRow>
      ) : (
        <div>
          <PaneRow label={g.account} desc={waiting ? g.waiting : c.githubConnectDesc}>
            <button type="button" className={paneButtonClass} onClick={() => void connect()}>
              {waiting && <Loader2 className="size-3.5 animate-spin" />}
              {g.connect}
            </button>
          </PaneRow>
          {error && <Failure>{error}</Failure>}
        </div>
      )}
      {token()}
      {confirmElement}
    </PaneGroup>
  );
}

/** Settings › agents: Claude Code's subscription in the cloud. Connecting gets its long-lived token
 *  in the browser; pasting one is the other way in. Both leave it here and in the cloud, as the
 *  page says before. */
export function AgentsGroup({ sync }: { sync: CloudSyncState }) {
  const t = useTranslations();
  const c = t.cloud;
  const locale = getLanguage();
  const [control, confirmElement] = useKeyPlaces(sync);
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
  const place = { key: CLAUDE_CLOUD_KEY, name, shareable: true, token: true };
  const unsent = here && !item && state !== "sending" && (refused !== null || sync.ledger.pending[CLAUDE_CLOUD_KEY]?.op === "put");

  const why = sync.error ?? refused?.why;

  const inCloud = () => !!cloudSyncState().items?.some((i) => i.key === CLAUDE_CLOUD_KEY);
  /** Puts in the cloud the one that has just been connected here. */
  const send = async () => {
    setState("sending");
    await syncNow();
    // Another computer put one there meanwhile: that choice stays.
    if (!inCloud()) await shareCloudKey(CLAUDE_CLOUD_KEY, "cloud");
    setRefused(inCloud() ? null : { why: cloudSyncState().error });
    setState("idle");
  };
  const connect = async () => {
    const uid = getCurrentUserId();
    if (!uid) return;
    setState("connecting");
    setError("");
    try {
      const out = await connectClaude(uid);
      if (out.outcome === "connected") return await send();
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
    await keepClaude(uid, token);
    setError("");
    await send();
  };
  const disconnect = async () => {
    const uid = getCurrentUserId();
    if (!uid) return;
    setError("");
    setRefused(null);
    try {
      await forgetClaude(uid);
      await syncNow();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const spinner = <Loader2 className="size-4 animate-spin text-text-400" />;
  return (
    <PaneGroup title={c.agentsHeading}>
      <div>
        {here || item ? (
          <PaneRow label={name} desc={unsent ? c.claudeNotSent : here && isAnothers(sync, CLAUDE_CLOUD_KEY) ? c.cloudUsesAnother : whereItIs(c, locale, sync, CLAUDE_CLOUD_KEY, here)}>
            {state === "sending" ? spinner : unsent ? <button type="button" className={paneButtonClass} onClick={() => void send()}>{c.pcRetry}</button> : sync.items && control({ ...place, here })}
            {here && <button type="button" className={paneButtonClass} disabled={state === "sending"} onClick={() => void disconnect()}>{t.github.disconnect}</button>}
          </PaneRow>
        ) : (
          <PaneRow label={name} desc={state === "connecting" ? c.claudeWaiting : c.claudeConnectDesc}>
            {state === "connecting" ? (
              <>
                {spinner}
                <button type="button" className={paneButtonClass} onClick={cancelClaudeConnect}>{c.cancel}</button>
              </>
            ) : state === "sending" ? spinner : (
              <>
                {state === "idle" && <button type="button" className={paneButtonClass} onClick={() => setState("pasting")}>{c.useToken}</button>}
                <button type="button" className={paneButtonClass} disabled={!sync.items} onClick={() => void connect()}>{c.connect}</button>
              </>
            )}
          </PaneRow>
        )}
        {error && <Failure>{error}</Failure>}
        {unsent && why ? <Failure>{cloudErrorText(c, why)}</Failure> : null}
        {state === "pasting" && !here && !item && (
          <>
            <p className="pb-2 text-[14px] leading-5 text-text-300">{c.claudeDesc}</p>
            <TokenField name={name} save={paste} onDone={() => { setState("idle"); setError(""); }} />
          </>
        )}
      </div>
      {confirmElement}
    </PaneGroup>
  );
}
