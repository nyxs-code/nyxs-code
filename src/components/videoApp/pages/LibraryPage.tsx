import { useTranslations } from "@/lib/i18n";
import type { PageHost } from "../pageHost";
import { LibraryCards } from "./LibraryCards";
import { PageColumn } from "./PageColumn";

/** "Library": everything ready made the editor has, to use in a project without opening it first. */
export function LibraryPage({ host }: { host: PageHost }) {
  const t = useTranslations().videoApp;
  return (
    <PageColumn title={t.navLibrary}>
      <LibraryCards host={host} />
    </PageColumn>
  );
}
