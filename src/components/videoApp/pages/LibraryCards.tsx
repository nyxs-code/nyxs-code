import { useCallback, useEffect, useMemo, useState } from "react";
import { FilterChip } from "@/components/video/library/PanelChrome";
import { loadLibrary, stopPreview, type Library } from "@/components/video/library/soundActions";
import { useTranslations } from "@/lib/i18n";
import { assetLibrary, type AssetLine } from "@/lib/video/assetLibraryTool";
import { SectionHead } from "../home/SectionHead";
import type { PageHost } from "../pageHost";
import { CardGrid } from "./cards";
import { LibraryTile, type SoundSource } from "./LibraryTile";
import { FEATURED, findEntries, libraryEntries, LIBRARY_SECTIONS, sectionNames, type LibraryEntry, type LibrarySection } from "./libraryCatalog";
import { PageSearch } from "./PageSearch";
import { SeeAll } from "./SeeAll";
import { useUseIn } from "./useUseIn";

/** A row of the column: what each section shows of itself under "All". */
const ROW = 5;

/** The library with its chips and its search. With `most`, that many cards of whatever is chosen, and a
 *  bit of everything to begin with (the start); without it, every section and then all of the chosen one. */
export function LibraryCards({ host, most }: { host: PageHost; most?: number }) {
  const all = useTranslations();
  const t = all.videoApp;
  const [section, setSection] = useState<LibrarySection | null>(null);
  const [query, setQuery] = useState("");
  const [models, setModels] = useState<AssetLine[]>([]);
  const [library, setLibrary] = useState<Library | null>(null);
  const use = useUseIn(host);

  // Without them the rest is there all the same: no takes to hear, no models.
  const reload = useCallback(() => void loadLibrary(true).then(setLibrary, () => {}), []);
  useEffect(() => {
    void loadLibrary().then(setLibrary, () => {});
    void assetLibrary({ action: "list", kind: "model" }).then((r) => setModels((r?.assets as AssetLine[] | undefined) ?? []), () => {});
    return () => stopPreview();
  }, []);

  const entries = useMemo(() => libraryEntries(all, models), [all, models]);
  const names = sectionNames(all);
  const found = findEntries(entries, query);
  const inSection = section ? found.filter((e) => e.card.type === section) : found;
  const plain = !section && !query.trim();
  const newest = host.projects?.[0];
  const sounds: SoundSource = { library, project: host.workspace && newest ? { workspace: host.workspace, slug: newest.slug } : null, reload };

  const grid = (list: LibraryEntry[]) => (
    <CardGrid>
      {list.map((e) => (
        <LibraryTile key={e.key} entry={e} open={use.openFor === e.key} sounds={sounds} onUse={use.open} />
      ))}
    </CardGrid>
  );
  const featured = () => FEATURED.flatMap((key) => entries.find((e) => e.key === key) ?? []);
  const empty = query.trim() ? t.libNone.replace("{query}", query.trim()) : t.libNoModels;

  return (
    <>
      <div className="mb-2.5 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap gap-1">
          <FilterChip on={!section} label={t.libAll} onClick={() => setSection(null)} />
          {LIBRARY_SECTIONS.map((id) => (
            <FilterChip key={id} on={section === id} label={names[id]} onClick={() => setSection(id)} />
          ))}
        </div>
        <PageSearch value={query} onChange={setQuery} placeholder={t.libSearch} />
      </div>
      {plain && most !== undefined ? (
        grid(featured().slice(0, most))
      ) : plain ? (
        LIBRARY_SECTIONS.map((id) => ({ id, list: entries.filter((e) => e.card.type === id) }))
          .filter(({ list }) => list.length > 0)
          .map(({ id, list }) => (
            <section key={id} aria-labelledby={`video-library-${id}`} className="mt-7 first-of-type:mt-5">
              <SectionHead id={`video-library-${id}`} title={names[id]} right={list.length > ROW && <SeeAll of={names[id]} onClick={() => setSection(id)} />} />
              {grid(list.slice(0, ROW))}
            </section>
          ))
      ) : inSection.length ? (
        grid(inSection.slice(0, most))
      ) : (
        <p className="py-10 text-center text-[13px] text-text-400">{empty}</p>
      )}
      {use.overlay}
    </>
  );
}
