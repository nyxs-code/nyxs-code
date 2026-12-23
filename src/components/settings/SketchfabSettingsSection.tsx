import { useTranslations } from "@/lib/i18n";
import { connectSketchfab, disconnectSketchfab, SKETCHFAB_TOKEN_URL, sketchfabConnected } from "@/lib/sketchfabKey";
import { ServiceKeysGroup } from "./ServiceKeysGroup";

const connected = async () => ((await sketchfabConnected()) ? ["sketchfab" as const] : []);

/** Where the 3D models of a video come from with the user's own account: Sketchfab's API token. */
export function SketchfabSettingsSection({ title }: { title?: string }) {
  const t = useTranslations().videoSettings;
  return (
    <ServiceKeysGroup
      title={title}
      services={[{ id: "sketchfab", name: "Sketchfab", keysUrl: SKETCHFAB_TOKEN_URL, desc: t.sketchfabDesc, tip: t.sketchfabTip }]}
      connectedServices={connected}
      connect={(_id, token) => connectSketchfab(token)}
      disconnect={() => disconnectSketchfab()}
    />
  );
}
