import { useTranslations } from "@/lib/i18n";
import { SectionHead } from "../home/SectionHead";
import type { PageHost } from "../pageHost";
import { SeeAll } from "./SeeAll";
import { TemplateCards } from "./TemplateCards";

/** The start's templates: two rows of them, and the way to the rest. */
export function TemplatesPreview({ host }: { host: PageHost }) {
  const t = useTranslations().videoApp;
  return (
    <section aria-labelledby="video-home-templates">
      <SectionHead id="video-home-templates" title={t.navTemplates} right={<SeeAll of={t.navTemplates} onClick={() => host.goTo("templates")} />} />
      <TemplateCards host={host} most={10} />
    </section>
  );
}
