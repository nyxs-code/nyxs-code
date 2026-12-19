import { useEffect, useState } from "react";
import { ExternalLink, Loader2, TriangleAlert } from "lucide-react";
import { useGithubConnect } from "@/components/projects/useGithubConnect";
import { GITHUB_CLOUD_KEY } from "@/lib/cloud/cloudCredentials";
import { isAnothers, pasteToCloud, syncNow, type CloudSyncState } from "@/lib/cloud/keySync";
import { disconnectGithub, useGithubStatus } from "@/lib/githubAuth";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { handleExternalLinkClick } from "@/lib/openExternal";
import { consumePendingHighlight, onSettingHighlight } from "@/lib/settingsHighlight";
import { PaneGroup, PaneRow, paneButtonClass } from "../settingsControls";
import { GITHUB_TOKEN_SETTING } from "../settingsNav";
import { joined } from "./cloudText";
import { newTokenUrl, repoOf, tokenProblem, TokenRejected, tokenRepo } from "@/lib/cloud/githubToken";
import { Failure, TokenField } from "./TokenField";
import { useKeyPlaces, whereItIs } from "./useKeyPlaces";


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
  /** The repository it's for, when a notice asked for it. */
  const [forRepo, setForRepo] = useState<string | null>(null);
  const connected = status.state === "connected";
  // Connected or disconnected, also from the Connectors page: the sync has to look again.
  useEffect(() => {
    if (status.state !== "loading") void syncNow();
  }, [status.state]);
  // Opened on the token's field, from a notice that says that it's missing.
  useEffect(() => {
    const open = () => {
      consumePendingHighlight(GITHUB_TOKEN_SETTING);
      setForRepo(tokenRepo());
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

  const owner = repoOf(forRepo)?.owner;
  /** Checks with GitHub what it can do before the cloud keeps it: one that can't would be asked for again
   *  at the next failure, and again. */
  const save = async (token: string) => {
    const problem = await tokenProblem(token, forRepo);
    const repo = repoOf(forRepo);
    const name = repo ? `${repo.owner}/${repo.name}` : "";
    if (problem === "invalid") throw new TokenRejected(c.tokenInvalid);
    if (problem === "noAccess") throw new TokenRejected(c.tokenNoAccess.replace("{repo}", name).replace(/\{owner\}/g, repo!.owner));
    if (problem === "noPush") throw new TokenRejected(c.tokenNoPush.replace("{repo}", name));
    await pasteToCloud(GITHUB_CLOUD_KEY, token);
  };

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
              <a href={newTokenUrl(forRepo)} target="_blank" rel="noreferrer" onClick={handleExternalLinkClick} className="inline-flex items-center gap-1 text-accent hover:underline">
                {c.createToken}
                <ExternalLink aria-hidden className="size-3.5" />
              </a>{" "}
              {c.tokenHelp}
              {owner && <> {c.tokenOwner.replace(/\{owner\}/g, owner)}</>}
            </p>
            <TokenField name="GitHub" save={save} onDone={() => setPasting(false)} />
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
