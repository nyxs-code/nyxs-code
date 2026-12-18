import { getLanguage, useTranslations } from "@/lib/i18n";
import { PROVIDERS, type ProviderId } from "@/lib/models";
import type { Settings } from "@/lib/settings";
import { CLI_CLOUD_KEYS, canShareKey, cloudSupport, providerOfCloudKey } from "@/lib/cloud/cloudCredentials";
import type { CloudSyncState } from "@/lib/cloud/keySync";
import { PaneGroup, PaneRow } from "../settingsControls";
import { useKeyPlaces, whereItIs } from "./useKeyPlaces";

/** Settings › provider keys: where each one can be used, and where it is. */
export function KeysGroup({ settings, sync }: { settings: Settings; sync: CloudSyncState }) {
  const t = useTranslations();
  const c = t.cloud;
  const nameOf = (id: ProviderId) => (id === "custom" ? t.settings.customProviderName : PROVIDERS[id].name);
  const locale = getLanguage();
  const [control, confirmElement] = useKeyPlaces(sync);

  const here = (id: ProviderId) => !!settings[id]?.apiKey?.trim();
  const inCloud = new Set((sync.items ?? []).map((i) => providerOfCloudKey(i.key)));
  // The Nyxs model has no key, and the agents sign in their own way.
  const shown = (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => id !== "nyxs" && !(id in CLI_CLOUD_KEYS) && (here(id) || inCloud.has(id)));

  return (
    <PaneGroup title={c.providersHeading}>
      <p className="py-3 text-[14px] leading-5 text-text-300">{c.keysIntro}</p>
      {shown.length === 0 && <p className="py-3 text-[14px] leading-5 text-text-400">{c.noProviders}</p>}
      {shown.map((id) => {
        const support = cloudSupport(id, settings);
        if (!support.ok) return <PaneRow key={id} label={nameOf(id)} desc={support.reason === "local" ? c.localOnly : c.cliOnly} />;
        return (
          <PaneRow key={id} label={nameOf(id)} desc={whereItIs(c, locale, sync, support.key, here(id))}>
            {sync.items && control({ key: support.key, name: nameOf(id), here: here(id), shareable: canShareKey(id, settings) })}
          </PaneRow>
        );
      })}
      {confirmElement}
    </PaneGroup>
  );
}
