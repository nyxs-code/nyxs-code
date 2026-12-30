import { useEffect, useState } from "react";
import { Loader2, Plug } from "lucide-react";
import { SettingSelect } from "@/components/settings/SettingSelect";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { localizedError, useTranslations } from "@/lib/i18n";
import type { PluginManifest } from "@/lib/plugins/schema";
import { getPluginConfigForEdit, setPluginConfig, validateUserConfig } from "@/lib/plugins/userConfig";

const field = "w-full rounded-[6px] border bg-bg-0 px-2.5 py-1.5 text-[13px] text-text-100 placeholder:text-text-500 focus:border-accent focus:outline-none";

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
    <Dialog open onClose={onClose} stacked className="max-w-lg">
      <DialogHeader>
        <Plug className="h-4 w-4 text-accent" />
        <DialogTitle>{t.configureTitle.replace("{name}", manifest.name)}</DialogTitle>
      </DialogHeader>
      <div className="min-h-0 space-y-3 overflow-y-auto px-4 pb-2">
        <p className="text-[12px] text-text-400">{t.configureNote}</p>
        {options.map(([key, opt]) => (
          <label key={key} className="block">
            <span className="mb-1 block text-[12.5px] text-text-300">
              {opt.title || key}
              {opt.required && <span className="text-red-500"> *</span>}
            </span>
            {opt.type === "boolean" ? (
              <SettingSelect
                ariaLabel={opt.title || key}
                value={values[key] ?? ""}
                options={[{ id: "", label: "—" }, { id: "true", label: "true" }, { id: "false", label: "false" }]}
                onChange={(id) => setValues((v) => ({ ...v, [key]: id }))}
                align="left"
                field={`${field} flex items-center justify-between border-bg-300`}
              />
            ) : (
              <input
                type={opt.sensitive ? "password" : opt.type === "number" ? "number" : "text"}
                value={values[key] ?? ""}
                placeholder={opt.default !== undefined ? String(opt.default) : ""}
                onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
                className={`${field} ${missing.includes(key) ? "border-red-500" : "border-bg-300"}`}
              />
            )}
            {opt.description && <span className="mt-1 block text-[12px] text-text-400">{opt.description}</span>}
          </label>
        ))}
        {missing.length > 0 && <p role="alert" className="text-[12px] text-red-500">{t.fillRequired}</p>}
        {error && <p role="alert" className="text-[12px] text-red-500">{error}</p>}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>{t.cancel}</Button>
        <Button variant="primary" onClick={() => void save()} disabled={saving}>
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t.save}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
