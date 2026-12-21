import { useState, type Dispatch, type SetStateAction } from "react";
import { type Settings } from "@/lib/settings";
import { type PermissionRule } from "@/lib/permissions";
import { requestSettingHighlight } from "@/lib/settingsHighlight";
import { ConnectorDirectory, McpServersSection } from "./settings/ConnectorDirectory";
import { useTranslations } from "@/lib/i18n";
import { PluginsPanel } from "@/components/PluginsPanel";
import { AccountSection } from "./settings/AccountSection";
import { AppearanceSettingsSection } from "./settings/AppearanceSettingsSection";
import { YourNyxsSection } from "./settings/YourNyxsSection";
import { CapabilitiesSection } from "./settings/CapabilitiesSection";
import { NotificationsSection } from "./settings/NotificationsSection";
import { PrivacySection } from "./settings/PrivacySection";
import { CodeSettingsSection } from "./settings/CodeSettingsSection";
import { DesktopAppSection } from "./settings/DesktopAppSection";
import { ProvidersSection } from "./settings/ProvidersSection";
import { UsageSection } from "./settings/usage/UsageSection";
import { NAV, SECTION_LABEL_KEY, resolveSection, type SectionId } from "./settings/settingsNav";
import { SettingsNavIcon } from "./settings/settingsNavIcons";
import { SettingsShell } from "./settings/SettingsShell";

interface SettingsPanelProps {
  open: boolean;
  settings: Settings;
  onClose: () => void;
  onChange: Dispatch<SetStateAction<Settings>>;
  onWhatsNew?: () => void;
  rules?: PermissionRule[];
  onDeleteRule?: (index: number) => void;
  onClearRules?: () => void;
  workspace?: string | null;

  /** A section id, or one from before the menu was regrouped (see LEGACY_SECTIONS). */
  initialSection?: string;

  onSectionChange?: (sectionId: string) => void;
}

export function SettingsPanel({
  open,
  settings,
  onClose,
  onChange,
  rules = [],
  onDeleteRule,
  onClearRules,
  onWhatsNew,
  workspace,
  initialSection,
  onSectionChange,
}: SettingsPanelProps) {
  const t = useTranslations().settings;
  const [active, setActive] = useState<SectionId>("providers");
  const selectSection = (id: SectionId) => {
    setActive(id);
    onSectionChange?.(id);
  };
  // Opening on a given section picks it (again on every open), set while rendering, not in an effect.
  const wanted = open ? initialSection : undefined;
  // Starts empty, not at `wanted`: mounted already open (App loads it on first open), it still
  // picks the section it was opened on.
  const [shownFor, setShownFor] = useState<string | undefined>(undefined);
  if (wanted !== shownFor) {
    setShownFor(wanted);
    if (wanted) {
      const { section, anchor } = resolveSection(wanted);
      // The group an old link pointed at (Cloud, Music, Voice) scrolls into view once its page mounts.
      if (anchor) requestSettingHighlight(anchor);
      setActive(section);
    }
  }

  if (!open) return null;

  const content = () => {
    switch (active) {
      case "cuenta":
        return <AccountSection title={t.account} />;
      case "providers":
        return <ProvidersSection settings={settings} onChange={onChange} />;
      case "uso":
        return <UsageSection settings={settings} />;
      case "apariencia":
        return <AppearanceSettingsSection />;
      case "tunyxs":
        return <YourNyxsSection />;
      case "capacidades":
        return <CapabilitiesSection />;
      case "notificaciones":
        return <NotificationsSection />;
      case "privacidad":
        return <PrivacySection title={t.privacy} workspace={workspace} />;
      case "extensiones":
        return <PluginsPanel workspace={workspace} />;
      case "code":
        return (
          <CodeSettingsSection
            providerSettings={settings}
            rules={rules}
            onDeleteRule={onDeleteRule}
            onClearRules={onClearRules}
            onOpenSection={selectSection}
          />
        );
      case "escritorio":
        return <DesktopAppSection onWhatsNew={onWhatsNew} onOpenSection={selectSection} />;
      default:
        return null;
    }
  };

  return (
    <SettingsShell
      title={t.title}
      groups={NAV.map((g) => ({
        items: g.items.map((it) => ({
          id: it.id,
          label: t[SECTION_LABEL_KEY[it.id]] as string,
          icon: <SettingsNavIcon section={it.id} className="size-5 shrink-0" />,
          badge: it.badge,
        })),
      }))}
      active={active}
      onSelect={selectSection}
      onClose={onClose}
    >
      {content()}
    </SettingsShell>
  );
}

export default SettingsPanel;

export { ConnectorDirectory, McpServersSection };
