import { useTranslations } from "@/lib/i18n";
import { SectionHead } from "../home/SectionHead";
import type { PageHost } from "../pageHost";
import { LibraryCards } from "./LibraryCards";
import { SeeAll } from "./SeeAll";

/** The start's library: two rows with something of everything, and the way to the rest. */
export function LibraryPreview({ host }: { host: PageHost }) {
  const t = useTranslations().videoApp;
  return (
    <section aria-labelledby="video-home-library">
      <SectionHead id="video-home-library" title={t.navLibrary} right={<SeeAll of={t.navLibrary} onClick={() => host.goTo("library")} />} />
      <LibraryCards host={host} most={10} />
    </section>
  );
}
