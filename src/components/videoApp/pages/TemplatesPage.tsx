import { useTranslations } from "@/lib/i18n";
import type { PageHost } from "../pageHost";
import { PageColumn } from "./PageColumn";
import { TemplateCards } from "./TemplateCards";

/** "Templates": the user's own, to make a video from, and the ideas to start with. */
export function TemplatesPage({ host }: { host: PageHost }) {
  const t = useTranslations().videoApp;
  return (
    <PageColumn title={t.navTemplates}>
      <TemplateCards host={host} />
    </PageColumn>
  );
}
