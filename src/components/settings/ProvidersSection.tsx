import { useCallback, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Loader2, Search } from "lucide-react";
import { PROVIDERS, PROVIDER_ORDER, type ProviderId } from "@/lib/models";
import { type Settings } from "@/lib/settings";
import { fetchProviderModels } from "@/lib/providerModels";
import { refreshProviderModels } from "@/lib/refreshModels";
import { agentCliDefaultEnabled, agentCliOf, fetchAgentCliModels, AGENT_CLI_CONNECTED } from "@/lib/agentCli";
import { forgetAntigravityMcp, syncAntigravityMcp } from "@/lib/mcpBridge";
import { CLAUDE_CODE_CONNECTED, CLAUDE_CODE_DEFAULT_ENABLED, CLAUDE_CODE_MODELS, fetchClaudeCodeModels } from "@/lib/claudeCode";
import { getLanguage, localizedError, useTranslations } from "@/lib/i18n";
import { forgetModelsRead, markModelsRead, modelsAreFresh } from "@/lib/modelsFreshness";
import { ProviderApiKeyModal, ProviderIcon } from "./ProviderApiKeyModal";
import { AgentDetail, AgentRow, type AgentPlace } from "./AgentProviders";
import { AgentCliConnectModal } from "./AgentCliConnect";
import { ChevronLeft } from "@/components/artifacts/design/claudeIcons";
import { ChevronRight } from "@/components/artifacts/design/claudeIconsBasic";
import { ModelsGroup, ProviderDetailHeader } from "./ProviderDetail";
import { PaneGroup, PaneRow, paneButtonClass, paneFieldClass, paneIconButtonClass } from "./settingsControls";
import { fold, PROVIDER_PAGE } from "./settingsNav";
import { longDate } from "./cloud/cloudText";
import { PlacesGroup } from "./cloud/PlacesGroup";
import { getCurrentUserId } from "@/lib/auth";
import { isVideoApp } from "@/lib/appKind";
import { cloudSupport } from "@/lib/cloud/cloudCredentials";
import { lookAtCodex } from "@/lib/cloud/codexCloud";
import { forgetClaude } from "@/lib/cloud/keptKeys";
import { syncNow } from "@/lib/cloud/keySync";
import { claudeEnds, reachOf, usePlaceNotes } from "@/lib/cloud/places";
import { useCloudSyncState } from "@/lib/cloud/useCloudSync";
import { consumePendingHighlight, onSettingHighlight } from "@/lib/settingsHighlight";
import { useSavedField } from "./useSaveOnLeave";

const isAgent = (id: ProviderId) => id === "claude-code" || !!agentCliOf(id);
/** The coding agents, run on the user's own sign-in: Claude Code and the other CLIs. */
const AGENTS: ProviderId[] = PROVIDER_ORDER.filter(isAgent);
/** The providers reached with an API key (or a local server). */
const ORDER: ProviderId[] = PROVIDER_ORDER.filter((id) => !isAgent(id));

/** How many agents that aren't connected the list shows before "Show more". */
const AGENTS_SHOWN = 3;

/** Settings › Providers: a list of the coding agents, the connected API providers and the ones
 *  to add, each row with its one step (manage, connect, install); opening one shows its page,
 *  with "‹ Providers" back to the list, its account(s), its models and the way to disconnect.
 *  Showing a connected provider refreshes its models, so there is nothing to reload by hand. */
export function ProvidersSection({ settings, onChange }: { settings: Settings; onChange: Dispatch<SetStateAction<Settings>> }) {
  const tr = useTranslations();
  const t = tr.settings;
  const [reveal, setReveal] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState<Partial<Record<ProviderId, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<ProviderId, string>>>({});
  const [connecting, setConnecting] = useState<ProviderId | null>(null);
  const [connectKey, setConnectKey] = useState("");
  const [connectBaseUrl, setConnectBaseUrl] = useState("");
  const [connectWorkspace, setConnectWorkspace] = useState("");
  const [selected, setSelected] = useState<ProviderId | null>(null);
  const [keyFor, setKeyFor] = useState<ProviderId | null>(null);
  const [query, setQuery] = useState("");
  const [showAllAgents, setShowAllAgents] = useState(false);
  /** The provider whose cloud is connected as soon as its page opens. */
  const [autoCloud, setAutoCloud] = useState<ProviderId | null>(null);
  /** The key being pasted goes to the cloud too, unless the user turns it off. */
  const [toCloud, setToCloud] = useState(true);
  const p = t.providersPane;
  const c = tr.cloud;
  const sync = useCloudSyncState();
  const notes = usePlaceNotes();

  const isConnected = (id: ProviderId) => !!settings[id].apiKey.trim();
  const reach = (id: ProviderId) => reachOf(id, isConnected(id), settings, sync, notes);
  // One that only the cloud has is listed with them: it's in use, and can be taken out there.
  const listed = (id: ProviderId) => isConnected(id) || reach(id) === "cloudOnly";
  const connected = ORDER.filter(listed);
  // The Nyxs provider comes with the account: without access there is nothing to add.
  const available = ORDER.filter((id) => !listed(id) && id !== "nyxs");

  /** Where a provider works, for its row. Null without the cloud: the row is as it always was. */
  const placeOf = (id: ProviderId): AgentPlace | null => {
    switch (reach(id)) {
      case "all":
        return { text: c.reachAll };
      case "cloud":
        return { text: c.reachCloud };
      case "cloudOnly":
        return { text: c.reachCloudOnly };
      case "here":
        return { text: c.reachHere };
      case "missing":
        return { text: c.reachMissing, action: { label: c.connectCloud, run: () => openWithCloud(id) } };
      case "expiring":
        return { text: c.reachExpiring.replace("{date}", longDate(getLanguage(), claudeEnds(sync, notes) ?? 0)), action: { label: c.renew, run: () => setSelected(id) } };
      default:
        return null;
    }
  };
  function openWithCloud(id: ProviderId) {
    setSelected(id);
    setAutoCloud(id);
  }
  // Opened on a provider, from a notice that says the cloud is missing it.
  useEffect(() => {
    const stops = AGENTS.map((id) => {
      const page = PROVIDER_PAGE + id;
      const open = () => {
        consumePendingHighlight(page);
        setSelected(id);
      };
      if (consumePendingHighlight(page)) open();
      return onSettingHighlight(page, open);
    });
    return () => stops.forEach((stop) => stop());
  }, []);
  const codexHere = isConnected("codex-cli") && sync.available === true;
  useEffect(() => {
    if (codexHere) void lookAtCodex();
  }, [codexHere]);
  // The page shown: none is the list.
  const current = selected === "nyxs" && !isConnected("nyxs") ? null : selected;

  const nameOf = (id: ProviderId) => (id === "custom" ? t.customProviderName : PROVIDERS[id].name);
  const descOf = (id: ProviderId) => t.providerDesc[id] ?? PROVIDERS[id].description;
  const kindOf = (id: ProviderId) => (id === "nyxs" ? p.included : PROVIDERS[id].local ? t.localProvider : t.apiKey);

  const update = (id: ProviderId, patch: Partial<Settings[ProviderId]>) => {
    onChange((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  // The shown provider's list is read again quietly when it's old (see modelsFreshness).
  const shown = current && isConnected(current) ? current : null;
  const [reading, setReading] = useState<Partial<Record<ProviderId, boolean>>>({});
  useEffect(() => {
    if (!shown || modelsAreFresh(shown)) return;
    let alive = true;
    // A failed read over a list there is keeps the list, quietly.
    const hadModels = (settings[shown].models?.length ?? 0) > 0;
    setReading((r) => ({ ...r, [shown]: true }));
    refreshProviderModels(shown, settings, onChange, () => alive)
      .then(() => {
        if (!alive) return;
        // Only a read that finished is fresh; a failed one is tried again next time it's shown.
        markModelsRead(shown);
        setErrors((e) => ({ ...e, [shown]: undefined }));
      })
      .catch((err) => {
        if (alive && !hadModels) setErrors((e) => ({ ...e, [shown]: localizedError(err) }));
      })
      .finally(() => {
        // Cleared even when the effect was cancelled: otherwise coming back to it would say
        // "Loading…" forever.
        setReading((r) => ({ ...r, [shown]: false }));
      });
    return () => {
      alive = false;
    };
    // Only picking a provider whose list is old (or connecting one) reads it, not every settings change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  const openConnect = (id: ProviderId) => {
    setConnecting(id);
    setToCloud(true);
    setConnectKey("");
    setConnectWorkspace(settings[id].workspaceId ?? "");
    setConnectBaseUrl(settings[id].baseUrl ?? PROVIDERS[id].defaultBaseUrl ?? "");
    setErrors((e) => ({ ...e, [id]: undefined }));
  };

  /** Whether the key being pasted can go to the cloud, at the address written with it. */
  const cloudOffered = (id: ProviderId) =>
    sync.available === true && cloudSupport(id, { ...settings, [id]: { ...settings[id], baseUrl: connectBaseUrl.trim() || undefined } }).ok;

  const saveConnect = (id: ProviderId) => {
    const key = connectKey.trim() || (PROVIDERS[id].local ? "local" : "");
    if (!key) return;
    const patch: Partial<Settings[ProviderId]> = { apiKey: key };
    if (PROVIDERS[id].kind === "openai-compatible") patch.baseUrl = connectBaseUrl.trim() || PROVIDERS[id].defaultBaseUrl;
    if (id === "anthropic") patch.workspaceId = connectWorkspace.trim() || undefined;
    update(id, patch);
    setAutoCloud(cloudOffered(id) && toCloud ? id : null);
    setConnecting(null);
    setConnectKey("");
    setConnectWorkspace("");
    setSelected(id);
  };

  // The provider stays picked: its page turns into the one to connect it again.
  const disconnect = (id: ProviderId) => {
    update(id, { apiKey: "", models: [], enabled: [] });
    setSelected(id);
    setAutoCloud(null);
    // Connected again, its list is read again.
    forgetModelsRead(id);
    const uid = getCurrentUserId();
    // The sign-in shared with the cloud leaves this computer; the cloud keeps its own.
    if (id === "claude-code" && uid && sync.kept.CLAUDE_CODE_OAUTH_TOKEN?.digest) void forgetClaude(uid).then(syncNow, () => undefined);
    if (agentCliOf(id) === "antigravity") void forgetAntigravityMcp();
  };

  /** An agent's own sign-in is what connects it (DeepSeek Harness's API key, for that one). */
  const connectAgent = async (id: ProviderId, apiKey?: string) => {
    if (id === "deepseek-cli" && !apiKey) {
      setKeyFor(id);
      return;
    }
    setKeyFor(null);
    setLoading((l) => ({ ...l, [id]: true }));
    setErrors((e) => ({ ...e, [id]: undefined }));
    try {
      if (id === "claude-code") {
        const models = await fetchClaudeCodeModels().catch(() => CLAUDE_CODE_MODELS);
        const available = new Set(models.map((m) => m.id));
        onChange((prev) => ({
          ...prev,
          "claude-code": { ...prev["claude-code"], apiKey: CLAUDE_CODE_CONNECTED, models, enabled: CLAUDE_CODE_DEFAULT_ENABLED.filter((m) => available.has(m)) },
        }));
      } else {
        const cli = agentCliOf(id);
        if (!cli) return;
        const models = await fetchAgentCliModels(cli, apiKey);
        onChange((prev) => ({ ...prev, [id]: { ...prev[id], apiKey: apiKey ?? AGENT_CLI_CONNECTED, models, enabled: agentCliDefaultEnabled(models) } }));
        // Antigravity gets Nyxs' built-in browser and chat tools in its own MCP config (Grok gets
        // them per session); each turn checks them again with the browser setting.
        if (cli === "antigravity") void syncAntigravityMcp({ browser: true, chatTools: true, video: true, notes: true }).catch(() => undefined);
      }
      markModelsRead(id);
      setAutoCloud(id);
    } catch (err) {
      setErrors((e) => ({ ...e, [id]: localizedError(err) }));
    } finally {
      setLoading((l) => ({ ...l, [id]: false }));
    }
  };

  /** An agent's models read again: its account changed, or it was just signed in. */
  const reloadModels = useCallback(
    async (id: ProviderId, patch?: Partial<Settings[ProviderId]>) => {
      const cfg = { ...settings[id], ...patch };
      setLoading((l) => ({ ...l, [id]: true }));
      setErrors((e) => ({ ...e, [id]: undefined }));
      try {
        const models = await fetchProviderModels(PROVIDERS[id], cfg);
        const valid = new Set(models.map((m) => m.id));
        onChange((prev) => {
          const kept = (prev[id].enabled ?? []).filter((mid) => valid.has(mid));
          // A CLI connected before signing in had only its default: its first real model comes on too.
          const enabled = agentCliOf(id) ? [...new Set([...kept, ...agentCliDefaultEnabled(models)])] : kept;
          return { ...prev, [id]: { ...prev[id], models, enabled } };
        });
      } catch (err) {
        setErrors((e) => ({ ...e, [id]: localizedError(err) }));
      } finally {
        setLoading((l) => ({ ...l, [id]: false }));
      }
    },
    [settings, onChange],
  );

  const connectLocal = async (id: ProviderId) => {
    const baseUrl = settings[id].baseUrl || PROVIDERS[id].defaultBaseUrl;
    setLoading((l) => ({ ...l, [id]: true }));
    setErrors((e) => ({ ...e, [id]: undefined }));
    try {
      const models = await fetchProviderModels(PROVIDERS[id], { ...settings[id], apiKey: "local", baseUrl });
      onChange((prev) => ({ ...prev, [id]: { ...prev[id], apiKey: "local", baseUrl, models, enabled: [] } }));
      setSelected(id);
    } catch {
      setErrors((e) => ({ ...e, [id]: t.localServerOffline.replace("{name}", PROVIDERS[id].name) }));
    } finally {
      setLoading((l) => ({ ...l, [id]: false }));
    }
  };

  const connect = (id: ProviderId) => {
    if (PROVIDERS[id].local) void connectLocal(id);
    else openConnect(id);
  };

  const toggleModel = (id: ProviderId, modelId: string) => {
    onChange((prev) => {
      const set = new Set(prev[id].enabled ?? []);
      if (set.has(modelId)) set.delete(modelId);
      else set.add(modelId);
      return { ...prev, [id]: { ...prev[id], enabled: [...set] } };
    });
  };

  const nameRow = (id: ProviderId, desc: ReactNode, control: ReactNode) => (
    <PaneRow
      key={id}
      label={
        <span className="flex min-w-0 items-center gap-3">
          <ProviderIcon id={id} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate">{nameOf(id)}</span>
            <span className="truncate text-text-300">{desc}</span>
          </span>
        </span>
      }
    >
      {control}
    </PaneRow>
  );

  const modelsOf = (id: ProviderId) => {
    const total = settings[id].models?.length ?? 0;
    return total ? p.modelsCount.replace("{enabled}", String(settings[id].enabled?.length ?? 0)).replace("{total}", String(total)) : undefined;
  };

  const manageButton = (id: ProviderId) => (
    <button type="button" className={paneButtonClass} onClick={() => setSelected(id)} aria-label={t.agents.details.replace("{name}", nameOf(id))}>
      {p.manage}
    </button>
  );

  const connectedRow = (id: ProviderId) =>
    nameRow(
      id,
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="size-1.5 shrink-0 rounded-full bg-green-500" aria-hidden />
        <span className="truncate">{[placeOf(id)?.text, kindOf(id), isConnected(id) && modelsOf(id)].filter(Boolean).join(" · ")}</span>
      </span>,
      manageButton(id),
    );

  const availableRow = (id: ProviderId) =>
    nameRow(
      id,
      descOf(id),
      <>
        <button type="button" className={paneIconButtonClass} onClick={() => setSelected(id)} aria-label={t.agents.details.replace("{name}", nameOf(id))}>
          <ChevronRight className="size-4 text-text-300" />
        </button>
        <button type="button" className={paneButtonClass} onClick={() => connect(id)} disabled={!!loading[id]}>
          {loading[id] && <Loader2 className="size-3.5 animate-spin" />}
          {t.connect}
        </button>
      </>,
    );

  const agentRow = (id: ProviderId) => (
    <AgentRow
      key={id}
      id={id}
      on={isConnected(id)}
      busy={!!loading[id]}
      detail={modelsOf(id)}
      place={placeOf(id)}
      onManage={() => setSelected(id)}
      onConnect={() => {
        void connectAgent(id);
        setSelected(id);
      }}
    />
  );

  const agentDetail = (id: ProviderId) => (
    <AgentDetail
      key={id}
      id={id}
      on={isConnected(id)}
      busy={!!loading[id]}
      refreshing={!!loading[id]}
      firstRead={!!reading[id]}
      error={errors[id]}
      models={settings[id].models ?? []}
      enabled={new Set(settings[id].enabled ?? [])}
      onConnect={() => void connectAgent(id)}
      onDisconnect={() => disconnect(id)}
      onToggleModel={(modelId) => toggleModel(id, modelId)}
      onReloadModels={() => void reloadModels(id)}
      places={(who, signedIn) => placesGroup(id, who, signedIn)}
    />
  );

  /** Where it works, only for the accounts with the cloud. The agents' page gives who is signed in. */
  const placesGroup = (id: ProviderId, who?: string, signedIn: boolean | null = true) => {
    if (id === "nyxs" || sync.available !== true || (!isConnected(id) && reach(id) !== "cloudOnly")) return null;
    return (
      <PlacesGroup
        key={id}
        id={id}
        settings={settings}
        sync={sync}
        on={isConnected(id)}
        who={who}
        auto={autoCloud === id && signedIn !== false}
        onAutoDone={() => setAutoCloud(null)}
      />
    );
  };

  const detail = (id: ProviderId) => {
    if (isAgent(id)) return agentDetail(id);
    const cfg = settings[id];
    const busy = !!loading[id];
    const on = isConnected(id);
    return (
      <>
        <ProviderDetailHeader id={id} name={nameOf(id)} desc={descOf(id)} tag={kindOf(id)}>
          {id === "nyxs" ? null : on ? (
            <button type="button" className={paneButtonClass} onClick={() => disconnect(id)}>{t.disconnect}</button>
          ) : (
            <button type="button" className={paneButtonClass} onClick={() => connect(id)} disabled={busy}>
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {t.connect}
            </button>
          )}
        </ProviderDetailHeader>
        {!on && errors[id] && <p className="text-[13px] text-red-400 break-words">{errors[id]}</p>}
        {placesGroup(id)}
        {on && id === "anthropic" && (
          // An organization-scoped key isn't bound to a workspace, so it names one here.
          <PaneGroup>
            <WorkspaceIdField
              value={cfg.workspaceId ?? ""}
              label={t.workspaceId}
              placeholder={t.workspaceIdPlaceholder}
              hint={t.workspaceIdHint}
              onSave={(workspaceId) => {
                update(id, { workspaceId: workspaceId || undefined });
                void reloadModels(id, { workspaceId });
              }}
            />
          </PaneGroup>
        )}
        {on && (
          <ModelsGroup
            models={cfg.models ?? []}
            enabled={new Set(cfg.enabled ?? [])}
            refreshing={busy}
            firstRead={!!reading[id]}
            error={errors[id]}
            onToggle={(modelId) => toggleModel(id, modelId)}
          />
        )}
      </>
    );
  };

  // The agents: the connected ones first, then the rest in their order; past the first few that
  // aren't connected, the others wait behind "Show more".
  const agentsOn = AGENTS.filter(isConnected);
  const agentsOff = AGENTS.filter((id) => !isConnected(id));
  const agentsShown = showAllAgents ? [...agentsOn, ...agentsOff] : [...agentsOn, ...agentsOff.slice(0, AGENTS_SHOWN)];
  const hiddenAgents = agentsOff.length - AGENTS_SHOWN;
  const q = fold(query.trim());
  const matches = (id: ProviderId) => !q || fold(nameOf(id)).includes(q) || fold(descOf(id) ?? "").includes(q);
  const toAdd = available.filter(matches);

  return (
    <div>
      {/* The pane names its page in the menu, not over the content. */}
      <h2 className="sr-only">{t.providers}</h2>
      {current ? (
        <>
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="-ml-1 mb-4 inline-flex h-[27px] items-center gap-1 rounded-[8px] pl-0.5 pr-2 text-[14px] text-text-300 hover:bg-text-100/[0.05] hover:text-text-100 transition-colors"
          >
            <ChevronLeft className="size-4" />
            {t.providers}
          </button>
          {detail(current)}
        </>
      ) : (
        <>
          <PaneGroup title={isVideoApp() ? tr.videoSettings.agents : p.codingAgents}>
            {agentsShown.map(agentRow)}
            {hiddenAgents > 0 && (
              <div className="py-3">
                <button type="button" onClick={() => setShowAllAgents((v) => !v)} className="text-[14px] leading-5 text-accent hover:underline underline-offset-2">
                  {showAllAgents ? p.showLess : p.showMore.replace("{count}", String(hiddenAgents))}
                </button>
              </div>
            )}
          </PaneGroup>
          {connected.length > 0 && <PaneGroup title={t.connectedProviders}>{connected.map(connectedRow)}</PaneGroup>}
          <PaneGroup
            title={p.addProvider}
            action={
              <label className={`${paneFieldClass} flex w-[220px] items-center gap-1.5`}>
                <Search className="size-3.5 shrink-0 text-text-400" aria-hidden />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={p.searchProviders}
                  aria-label={p.searchProviders}
                  spellCheck={false}
                  className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-text-400"
                />
              </label>
            }
          >
            {toAdd.map(availableRow)}
            {toAdd.length === 0 && <p className="py-3 text-[14px] leading-5 text-text-300">{t.noResults}</p>}
          </PaneGroup>
        </>
      )}

      {connecting && (
        <ProviderApiKeyModal
          providerId={connecting}
          apiKey={connectKey}
          baseUrl={connectBaseUrl}
          reveal={!!reveal[connecting]}
          customProviderLabel={t.customProviderName}
          onApiKeyChange={setConnectKey}
          onBaseUrlChange={setConnectBaseUrl}
          onWorkspaceIdChange={setConnectWorkspace}
          workspaceId={connectWorkspace}
          onRevealToggle={() => setReveal((r) => ({ ...r, [connecting]: !r[connecting] }))}
          cloud={cloudOffered(connecting) ? { on: toCloud, onChange: setToCloud } : undefined}
          onSave={() => saveConnect(connecting)}
          onClose={() => {
            setConnecting(null);
            setConnectKey("");
            setConnectWorkspace("");
          }}
        />
      )}
      {keyFor && (
        <AgentCliConnectModal
          provider={keyFor}
          defaultKey={settings.deepseek?.apiKey ?? ""}
          onConnect={(apiKey) => void connectAgent(keyFor, apiKey)}
          onClose={() => setKeyFor(null)}
        />
      )}
    </div>
  );
}

/** The workspace an organization-scoped Anthropic key acts in. It saves (and re-reads the
 *  models) when it changes, not on every keystroke. */
function WorkspaceIdField({
  value,
  label,
  placeholder,
  hint,
  onSave,
}: {
  value: string;
  label: string;
  placeholder: string;
  hint: string;
  onSave: (value: string) => void;
}) {
  // Saved on blur, Enter or when Settings closes, only if it changed.
  const field = useSavedField(value, onSave);
  return (
    <PaneRow label={<label htmlFor="provider-workspace-id-field">{label}</label>} desc={hint}>
      <input
        id="provider-workspace-id-field"
        type="text"
        {...field}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        placeholder={placeholder}
        spellCheck={false}
        className={`${paneFieldClass} w-[260px] font-mono text-[13px]`}
      />
    </PaneRow>
  );
}
