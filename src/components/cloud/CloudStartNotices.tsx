import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Check, CloudUpload, TriangleAlert } from "lucide-react";
import { MascotPerch } from "@/components/NyxsMascot";
import { ProviderApiKeyModal } from "@/components/settings/ProviderApiKeyModal";
import { Button } from "@/components/ui/button";
import { setCarrying, useCarrying, type CloudPlace } from "@/lib/cloud/cloudPlace";
import { cloudSupport } from "@/lib/cloud/cloudCredentials";
import { cloudHasGithub, shareKey } from "@/lib/cloud/keySync";
import { lacksCredential, usePlaceNotes } from "@/lib/cloud/places";
import { isGithub, useRepoIsPublic } from "@/lib/cloud/repoAccess";
import { useCloudSyncState } from "@/lib/cloud/useCloudSync";
import { useTranslations } from "@/lib/i18n";
import { getModel, PROVIDERS, type ProviderId } from "@/lib/models";
import type { Settings } from "@/lib/settings";
import { CloudNotice } from "./CloudNotice";

interface Props {
  workspace: string | null;
  place: CloudPlace;
  model: string;
  settings: Settings;
  setSettings: Dispatch<SetStateAction<Settings>>;
  /** Opens the provider's page in Settings, to connect its cloud. */
  onConnectProvider: (id: ProviderId) => void;
  /** Settings, on the field of the cloud's GitHub token. */
  onAddGithubToken: (url?: string) => void;
  /** The message box. `covered`: there is a notice over it, and the mascot stands on that one. */
  children: (covered: boolean) => ReactNode;
}

/** What to know before sending a session to the cloud: what it won't see of this folder, and
 *  whether it can use the chosen model. Nothing is uploaded from here: that is when the message goes,
 *  and only if the user asked for it. */
export function CloudStartNotices({ workspace, place, model, settings, setSettings, onConnectProvider, onAddGithubToken, children }: Props) {
  const { cloudSessions: t, cloud: tc } = useTranslations();
  const carrying = useCarrying(workspace);
  const sync = useCloudSyncState();
  const [adding, setAdding] = useState<ProviderId | null>(null);
  const { start } = place;
  const provider = getModel(model, settings)?.provider;
  const support = provider && cloudSupport(provider, settings);
  const name = provider ? PROVIDERS[provider].name : "";
  const notes = usePlaceNotes();
  const lacksKey = !!provider && lacksCredential(provider, settings, sync, notes);
  const count = (one: string, many: string, n: number) => (n === 1 ? one : many.replace("{n}", String(n)));

  const github = !!start && isGithub(start.url);
  const noGithub = place.chosen && github && cloudHasGithub(sync) === false;
  const open = useRepoIsPublic(noGithub ? start!.url : null);
  const addToken = <Button onClick={() => onAddGithubToken(start?.url)}>{tc.addToken}</Button>;

  /** One at a time: first what keeps the session from working there, then what it won't have. */
  const notice = (): ReactNode => {
    if (!place.chosen) return null;
    if (provider && support && !support.ok) return <CloudNotice icon={TriangleAlert} iconClass="text-warning" text={t.notInCloud} values={{ provider: name }} />;
    if (provider && lacksKey) {
      const add = () => (isApiKey(provider) ? setAdding(provider) : onConnectProvider(provider));
      return <CloudNotice icon={TriangleAlert} iconClass="text-warning" text={isApiKey(provider) ? t.noKey : t.agentNotInCloud} values={{ provider: name }} action={<Button onClick={add}>{isApiKey(provider) ? t.addKey : tc.connect}</Button>} />;
    }
    // A folder of that computer is there already, with what it has.
    if (!start) return null;
    if (noGithub && open === false) return <CloudNotice icon={TriangleAlert} iconClass="text-warning" text={t.githubPrivate} action={addToken} />;
    if (start.unsent && carrying) {
      return (
        <CloudNotice
          icon={Check}
          iconClass="text-success"
          text={count(t.carryingOne, t.carryingMany, start.unsent)}
          values={{ branch: <code className="font-mono text-[12px] text-text-100">nyxs/wip-…</code> }}
          after={start.secrets ? count(t.secretsOne, t.secretsMany, start.secrets) : undefined}
          action={<Button variant="ghost" onClick={() => setCarrying(null)}>{t.undo}</Button>}
        />
      );
    }
    if (start.unsent) {
      return (
        <CloudNotice
          icon={CloudUpload}
          text={t.unsent.replace("{place}", github ? t.githubHere : t.remoteHere)}
          values={{ files: count(t.unsentOne, t.unsentMany, start.unsent) }}
          action={<Button onClick={() => setCarrying(workspace)}>{t.carry}</Button>}
        />
      );
    }
    return noGithub && open ? <CloudNotice icon={TriangleAlert} iconClass="text-warning" text={t.githubPublic} action={addToken} /> : null;
  };
  const shown = notice();

  return (
    <>
      {shown && (
        <div className="relative">
          <MascotPerch mood="intro" />
          {shown}
        </div>
      )}
      {children(!!shown)}
      {adding && <AddKey key={adding} provider={adding} settings={settings} setSettings={setSettings} onClose={() => setAdding(null)} />}
    </>
  );
}

const isApiKey = (id: ProviderId) => PROVIDERS[id].kind !== "agent-cli" && PROVIDERS[id].kind !== "claude-code";

/** The key's dialog, as in Settings, with the one this PC has. Saved here, it goes to the cloud too. */
function AddKey({ provider, settings, setSettings, onClose }: { provider: ProviderId; settings: Settings; setSettings: Dispatch<SetStateAction<Settings>>; onClose: () => void }) {
  const t = useTranslations().settings;
  const had = settings[provider];
  const [apiKey, setApiKey] = useState(had?.apiKey ?? "");
  const [baseUrl, setBaseUrl] = useState(had?.baseUrl ?? "");
  const [workspaceId, setWorkspaceId] = useState(had?.workspaceId ?? "");
  const [reveal, setReveal] = useState(false);
  const save = () => {
    const key = apiKey.trim();
    if (!key) return;
    const next = { ...had, apiKey: key, ...(baseUrl ? { baseUrl } : {}), ...(workspaceId ? { workspaceId } : {}) };
    setSettings((prev) => ({ ...prev, [provider]: next }));
    onClose();
    void shareKey(provider, "cloud");
  };
  return (
    <ProviderApiKeyModal
      providerId={provider}
      apiKey={apiKey}
      baseUrl={baseUrl}
      workspaceId={workspaceId}
      reveal={reveal}
      customProviderLabel={t.customProviderName}
      onApiKeyChange={setApiKey}
      onBaseUrlChange={setBaseUrl}
      onWorkspaceIdChange={setWorkspaceId}
      onRevealToggle={() => setReveal((r) => !r)}
      onSave={save}
      onClose={onClose}
      cloud={{ on: true }}
    />
  );
}
