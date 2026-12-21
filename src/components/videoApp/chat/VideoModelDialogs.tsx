import { useSyncExternalStore } from "react";
import { lazyDialog } from "@/lib/lazyRetry";
import { useWindowSettings } from "@/lib/windowSettings";
import { modelDialogOpen, onModelDialog, openVideoProviders, setModelDialog } from "./modelDialogs";

const ProvidersDialog = lazyDialog(() => import("./ProvidersDialog"));
const ManageModelsModal = lazyDialog(() => import("@/components/ManageModelsModal").then((m) => ({ default: m.ManageModelsModal })));

/** Where the model menus' dialogs show (openVideoProviders, openVideoManageModels): mounted once in
 *  Nyxs Video's window. Their code loads the first time one opens. */
export function VideoModelDialogs() {
  const which = useSyncExternalStore(onModelDialog, modelDialogOpen);
  const [settings, setSettings] = useWindowSettings();
  const close = () => setModelDialog(null);
  if (which === "providers") return <ProvidersDialog onClose={close} />;
  if (which === "models") return <ManageModelsModal open settings={settings} onChange={setSettings} onClose={close} onConnectProvider={openVideoProviders} />;
  return null;
}
