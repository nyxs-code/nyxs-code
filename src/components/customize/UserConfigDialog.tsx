import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { SettingSelect } from "@/components/settings/SettingSelect";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTitle } from "@/components/ui/dialog";
import { localizedError, useTranslations } from "@/lib/i18n";
import type { PluginManifest } from "@/lib/plugins/schema";
import { getPluginConfigForEdit, setPluginConfig, validateUserConfig } from "@/lib/plugins/userConfig";

/** A plugin's own settings (an API key, a folder…), asked for when it is turned on or configured. */
export function UserConfigDialog({
  pluginId,
  manifest,
  onClose,
  onSaved,
}: {
  pluginId: string;
  manifest: PluginManifest;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const t = useTranslations().pluginsModal;
  const [values, setValues] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getPluginConfigForEdit(pluginId, manifest).then(setValues);
  }, [pluginId, manifest]);

  const options = Object.entries(manifest.userConfig ?? {});

  const save = async () => {
    const miss = validateUserConfig(manifest, values);
    setMissing(miss);
    if (miss.length) return;
    setSaving(true);
    setError(null);
    try {
      await setPluginConfig(pluginId, manifest, values);
      await onSaved();
    } catch (e) {
      setError(localizedError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} stacked className="overflow-y-auto border-zinc-700 bg-zinc-900 p-5 text-zinc-100">
      <DialogTitle className="mb-1 text-sm font-semibold text-zinc-100">
        {t.configureTitle.replace("{name}", manifest.name)}
      </DialogTitle>
      <p className="mb-4 text-xs text-zinc-500">{t.configureNote}</p>
      <div className="flex flex-col gap-3">
        {options.map(([key, opt]) => (
          <label key={key} className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-zinc-300">
              {opt.title || key}
              {opt.required && <span className="text-red-400"> *</span>}
            </span>
            {opt.description && <span className="text-zinc-500">{opt.description}</span>}
            {opt.type === "boolean" ? (
              <SettingSelect
                ariaLabel={opt.title || key}
                value={values[key] ?? ""}
                options={[{ id: "", label: "—" }, { id: "true", label: "true" }, { id: "false", label: "false" }]}
                onChange={(id) => setValues((v) => ({ ...v, [key]: id }))}
                align="left"
                field="flex h-[34px] w-full items-center justify-between rounded-[6px] border border-zinc-700 bg-zinc-800 px-2 text-sm"
              />
            ) : (
              <input
                type={opt.sensitive ? "password" : opt.type === "number" ? "number" : "text"}
                value={values[key] ?? ""}
                placeholder={opt.default !== undefined ? String(opt.default) : ""}
                onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
                className={`rounded-[6px] border bg-zinc-800 px-2 py-1.5 text-sm ${
                  missing.includes(key) ? "border-red-500" : "border-zinc-700"
                }`}
              />
            )}
          </label>
        ))}
      </div>
      {missing.length > 0 && (
        <p className="mt-3 text-xs text-red-400">{t.fillRequired}</p>
      )}
      {error && <p className="mt-3 text-xs text-red-400">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} className="text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
          {t.cancel}
        </Button>
        <Button
          variant="primary"
          onClick={() => void save()}
          disabled={saving}
          className="bg-amber-500 text-zinc-900 hover:bg-amber-400 focus-visible:ring-amber-500"
        >
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t.save}
        </Button>
      </div>
    </Dialog>
  );
}
