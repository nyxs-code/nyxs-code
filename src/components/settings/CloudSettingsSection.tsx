import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { AUTH_CHANGED_EVENT, getAuthSnapshot } from "@/lib/auth";
import { PROVIDERS, type ProviderId } from "@/lib/models";
import type { Settings } from "@/lib/settings";
import { CloudError, deleteCloudSecret, listCloudSecrets, putCloudSecrets } from "@/lib/cloud/cloudApi";
import { CLI_CLOUD_KEYS, GITHUB_CLOUD_KEY, cloudSupport, providerCloudKey } from "@/lib/cloud/cloudCredentials";
import { PaneGroup, PaneRow, SettingsToggle, paneButtonClass, paneFieldClass } from "./settingsControls";
import { cloudSyncState, syncNow } from "@/lib/cloud/keySync";
import { useCloudSyncState } from "@/lib/cloud/useCloudSync";
import { disconnectGithub, useGithubStatus } from "@/lib/githubAuth";
import { ConnectGithubRow } from "@/components/projects/GithubConnect";
import { MachineGroup } from "./cloud/MachineGroup";
import { DevicesGroup } from "./cloud/DevicesGroup";
import { GithubGroup } from "./cloud/AccountGroups";
import { cloudErrorText } from "./cloud/cloudText";

const buttonClass = paneButtonClass;

function Row({ title, desc, children }: { title: string; desc: string; children: ReactNode }) {
  return <PaneRow label={title} desc={desc}>{children}</PaneRow>;
}

/** For an account without the cloud computer: the GitHub account connected on this computer, or the
 *  Connect row. The cloud's token is the one below. */
function GithubAccountSection() {
  const g = useTranslations().github;
  const status = useGithubStatus();
  return (
    <PaneGroup title={g.account}>
      {status.state === "connected" ? (
        <Row title={g.connectedAs.replace("{login}", status.login)} desc={g.accountHint}>
          <button type="button" className={buttonClass} onClick={() => void disconnectGithub()}>{g.disconnect}</button>
        </Row>
      ) : (
        <div className="py-3">
          <div className="overflow-hidden rounded-[8px] ring-1 ring-inset ring-text-100/[0.08] [&>div]:border-t-0">
            <ConnectGithubRow always />
          </div>
        </div>
      )}
    </PaneGroup>
  );
}

/** A credential the user pastes (Claude Code's token, the GitHub token): an input until it's
 *  stored, then a tag and "Remove". The cloud never gives a value back, only whether it has one. */
function TokenRow({ title, desc, stored, onSave, onRemove }: {
  title: string;
  desc: string;
  stored: boolean;
  onSave: (value: string) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const c = useTranslations().cloud;
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setDraft("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="py-3">
      <p className="text-[14px] leading-5 text-text-100">{title}</p>
      <p className="mt-1 text-[14px] leading-5 text-text-300">{desc}</p>
      <div className="mt-2.5 flex items-center gap-2">
        {stored ? (
          <>
            <span className="inline-flex items-center gap-1.5 text-[12px] text-text-300">
              <Check className="w-3.5 h-3.5 text-green-500" />
              {c.storedTag}
            </span>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void run(onRemove)}>
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {c.remove}
            </button>
          </>
        ) : (
          <>
            <input
              type="password"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={c.tokenPlaceholder}
              aria-label={`${title}: ${c.tokenPlaceholder}`}
              autoComplete="off"
              spellCheck={false}
              className={`${paneFieldClass} w-[320px]`}
            />
            <button type="button" className={buttonClass} disabled={busy || !draft.trim()} onClick={() => void run(() => onSave(draft.trim()))}>
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {c.save}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** How often the account's computers and keys are looked at with the page open: approving this one
 *  from another computer shows here in a moment. */
const LOOK_MS = 15_000;

/**
 * Settings › Nube: the account's cloud computer, its other computers and GitHub's sign-in. Which
 * providers work there is chosen with each one, in Settings › Providers. What the cloud has is read
 * back from it (names only).
 *
 * While the account doesn't have the cloud computer, the page is the one for cloud threads: one
 * switch per provider.
 */
export function CloudSettingsSection({ settings, onOpenAccount, onOpenProviders }: { settings: Settings; onOpenAccount: () => void; onOpenProviders: () => void }) {
  const t = useTranslations();
  const c = t.cloud;
  const nameOf = (id: ProviderId) => (id === "custom" ? t.settings.customProviderName : PROVIDERS[id].name);
  const [signedIn, setSignedIn] = useState(() => getAuthSnapshot() !== null);
  const [stored, setStored] = useState<Set<string> | null>(null);
  const [error, setError] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [test, setTest] = useState<"idle" | "testing" | "ok">("idle");
  const sync = useCloudSyncState();
  const hasComputer = signedIn && sync.available === true;

  useEffect(() => {
    if (!signedIn) return;
    void syncNow();
    const timer = window.setInterval(() => {
      // Nothing to look at where there's no cloud: the sync finds out on its own when there is.
      if (!document.hidden && cloudSyncState().available) void syncNow();
    }, LOOK_MS);
    return () => window.clearInterval(timer);
  }, [signedIn]);

  useEffect(() => {
    const onAuth = () => setSignedIn(getAuthSnapshot() !== null);
    window.addEventListener(AUTH_CHANGED_EVENT, onAuth);
    return () => window.removeEventListener(AUTH_CHANGED_EVENT, onAuth);
  }, []);

  const failed = useCallback((e: unknown) => c.failed.replace("{error}", e instanceof Error ? e.message : String(e)), [c.failed]);

  const refresh = async () => {
    try {
      setStored(new Set(await listCloudSecrets()));
      setError("");
      return true;
    } catch (e) {
      setError(failed(e));
      return false;
    }
  };

  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    listCloudSecrets()
      .then((keys) => {
        if (!alive) return;
        setStored(new Set(keys));
        setError("");
      })
      .catch((e) => alive && setError(failed(e)));
    return () => {
      alive = false;
    };
  }, [signedIn, failed]);

  const change = async (key: string, value: string | null) => {
    setBusyKey(key);
    try {
      if (value === null) await deleteCloudSecret(key);
      else await putCloudSecrets([{ key, value }]);
      await refresh();
    } catch (e) {
      setError(failed(e));
    } finally {
      setBusyKey(null);
    }
  };

  const runTest = async () => {
    setTest("testing");
    const [ok] = await Promise.all([refresh(), hasComputer ? syncNow() : undefined]);
    setTest(ok ? "ok" : "idle");
  };

  // Providers with a key on this computer; agent CLIs sign in their own way (below), and the Nyxs model
  // has no key to send.
  const withKey = (Object.keys(PROVIDERS) as ProviderId[]).filter(
    (id) => id !== "nyxs" && !(id in CLI_CLOUD_KEYS) && settings[id]?.apiKey?.trim(),
  );

  // Too many computers is said in this one's own row.
  const syncError = hasComputer && sync.error && !(sync.error instanceof CloudError && sync.error.code === "too_many_devices") ? cloudErrorText(c, sync.error) : "";

  return (
    <div>
      <PaneGroup title={t.codeSettings.cloudTitle}>
        <p className="py-3 text-[14px] leading-5 text-text-300">{hasComputer ? c.introSessions : c.intro}</p>
        {hasComputer && (
          <Row title={t.settings.providers} desc={c.providersElsewhere}>
            <button type="button" className={buttonClass} onClick={onOpenProviders}>{c.openProviders}</button>
          </Row>
        )}
      </PaneGroup>

      {hasComputer ? <MachineGroup /> : <GithubAccountSection />}

      {!signedIn ? (
        <p className="text-[14px] leading-5 text-text-300">{c.signedOut}</p>
      ) : (
        <>
          {hasComputer ? (
            <>
              <DevicesGroup sync={sync} onOpenAccount={onOpenAccount} />
              <GithubGroup sync={sync} />
            </>
          ) : (
          <PaneGroup title={c.providersHeading}>
            <p className="py-3 text-[14px] leading-5 text-text-300">{c.providersIntro}</p>
            {withKey.length === 0 ? (
              <p className="py-3 text-[14px] leading-5 text-text-400">{c.noProviders}</p>
            ) : (
              <>
                {withKey.map((id) => {
                  const support = cloudSupport(id, settings);
                  const key = providerCloudKey(id);
                  const on = stored?.has(key) ?? false;
                  if (!support.ok) {
                    return (
                      <Row key={id} title={nameOf(id)} desc={support.reason === "local" ? c.localOnly : c.cliOnly}>
                        <SettingsToggle checked={false} onChange={() => undefined} label={nameOf(id)} disabled />
                      </Row>
                    );
                  }
                  return (
                    <Row key={id} title={nameOf(id)} desc={on ? c.synced : c.notSynced}>
                      {busyKey === key ? (
                        <Loader2 className="w-4 h-4 animate-spin text-text-400" />
                      ) : (
                        <SettingsToggle
                          label={nameOf(id)}
                          checked={on}
                          onChange={(v) => void change(key, v ? settings[id].apiKey.trim() : null)}
                        />
                      )}
                    </Row>
                  );
                })}
              </>
            )}
          </PaneGroup>
          )}

          {!hasComputer && (
            <PaneGroup title={c.accountsHeading}>
              <TokenRow
                title={PROVIDERS["claude-code"].name}
                desc={c.claudeDesc}
                stored={stored?.has(CLI_CLOUD_KEYS["claude-code"]) ?? false}
                onSave={(v) => change(CLI_CLOUD_KEYS["claude-code"], v)}
                onRemove={() => change(CLI_CLOUD_KEYS["claude-code"], null)}
              />
              <TokenRow
                title="GitHub"
                desc={c.githubDesc}
                stored={stored?.has(GITHUB_CLOUD_KEY) ?? false}
                onSave={(v) => change(GITHUB_CLOUD_KEY, v)}
                onRemove={() => change(GITHUB_CLOUD_KEY, null)}
              />
            </PaneGroup>
          )}

          <section className="flex items-center gap-3">
            <button type="button" className={buttonClass} disabled={test === "testing"} onClick={() => void runTest()}>
              {test === "testing" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {test === "testing" ? c.testing : c.test}
            </button>
            {error || syncError ? (
              <p className="text-[12px] text-red-400 min-w-0">{error || syncError}</p>
            ) : (
              test === "ok" && stored && (
                <p className="inline-flex items-center gap-1.5 text-[12px] text-text-300">
                  <Check className="w-3.5 h-3.5 text-green-500" />
                  {c.testOk.replace("{n}", String(stored.size))}
                </p>
              )
            )}
          </section>
        </>
      )}
    </div>
  );
}
