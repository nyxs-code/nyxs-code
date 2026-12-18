import { Monitor } from "lucide-react";
import { useOpenCloudSession } from "@/lib/cloud/cloudPane";
import { devicesText } from "@/lib/cloud/cloudTexts";
import { useTranslations } from "@/lib/i18n";
import { fillNodes } from "@/lib/fillNodes";

/** After the session's name in the title bar: the other computers that have it open now. */
export function CloudPresence({ id }: { id: string }) {
  const t = useTranslations().cloudSessions;
  const others = useOpenCloudSession(id)?.others ?? [];
  if (!others.length) return null;
  return (
    <span data-tauri-drag-region className="ml-1.5 inline-flex min-w-0 items-center gap-1.5 text-[12px] text-text-400 animate-fade-in">
      <Monitor aria-hidden className="pointer-events-none h-[13px] w-[13px] shrink-0" />
      <span className="pointer-events-none truncate">{fillNodes(t.alsoOpen, { devices: <span className="text-text-300">{devicesText(others, t)}</span> })}</span>
    </span>
  );
}
