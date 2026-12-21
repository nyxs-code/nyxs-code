import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { useSideScroll } from "@/components/ui/useSideScroll";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { getTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useComposition, useSelection, useTimelineStore } from "@/lib/video/timelineStore";
import { OLD_TRANSITION_PRESETS, TRANSITION_PRESETS, type TransitionPreset } from "@/lib/video/transitionPresets";
import { catalogCategories, catalogFileUrl, catalogPage, libraryDragId, loadInstalled, useInstalls, type CatalogCard, type CatalogCategory } from "@/lib/video/transitionCatalog";
import { setTransitionDragData } from "../timeline/dnd";
import { FilterChip, PanelHeader, PanelSearch } from "./PanelChrome";
import { TransitionPicture } from "./TransitionPicture";
import { applyTransition, clearTransitionNotice, selectedTransitionClips, useTransitionNotice } from "./transitionActions";

/** A part of the list: a category, or what a search found. */
interface Section {
  id: string;
  title: string;
  items: CatalogCard[];
  /** Where its next page starts; null once it has them all. */
  next: number | null;
  started: boolean;
  loading: boolean;
}

/** The arrows over the ends of the categories' strip, on the panel's own colour so the chips fade under them. */
const CHIP_ARROW = "absolute top-0 flex h-[26px] w-[22px] items-center justify-center rounded-[6px] bg-bg-100 text-text-300 hover:bg-bg-200 hover:text-text-100";

/** How long typing rests before a search goes out. */
const TYPING_MS = 300;
const errText = (e: unknown) => describeError(e, getTranslations(getLanguage()));

/** The Transitions tab: the library on nyxs.dev, one category after another, loaded as it scrolls. */
export function TransitionsPanel() {
  const t = useTranslations().videoLibrary;
  const lang = getLanguage();
  const [query, setQuery] = useState("");
  const [words, setWords] = useState("");
  const [attempt, setAttempt] = useState(0);
  // The categories, for the language and attempt they were asked with: a new one shows nothing old.
  const [loaded, setLoaded] = useState<{ asked: string; categories: CatalogCategory[] | null; failed: string | null } | null>(null);
  const asked = `${lang}\n${attempt}`;
  const categories = loaded?.asked === asked ? loaded.categories : null;
  const [pageFailed, setPageFailed] = useState<string | null>(null);
  const failed = (loaded?.asked === asked ? loaded.failed : null) ?? pageFailed;
  // The list belongs to what it shows (a search, or the categories): another one starts fresh, in render.
  const listKey = `${words}\n${categories?.map((c) => c.id).join(",") ?? ""}`;
  const [store, setStore] = useState<{ key: string; sections: Section[]; active: string | null }>({ key: "", sections: [], active: null });
  const fresh = useCallback(
    (): Section[] =>
      !categories ? [] : (words ? [{ id: "", title: "" }] : categories.map((c) => ({ id: c.id, title: c.name }))).map((s) => ({ ...s, items: [], next: 0, started: false, loading: false })),
    [categories, words],
  );
  const mine = store.key === listKey;
  const sections = mine ? store.sections : fresh();
  const active = mine ? store.active : null;
  const update = useCallback(
    (f: (s: { sections: Section[]; active: string | null }) => { sections: Section[]; active: string | null }) =>
      setStore((st) => ({ key: listKey, ...f(st.key === listKey ? st : { sections: fresh(), active: null }) })),
    [listKey, fresh],
  );
  const setActive = (id: string | null) => update((s) => ({ ...s, active: id }));
  const notice = useTransitionNotice();
  const project = useTimelineStore((s) => s.project);
  const listRef = useRef<HTMLDivElement>(null);
  const chips = useSideScroll<HTMLDivElement>({ step: 120, fadePx: 36 });
  const sectionsRef = useRef(sections);
  const keyRef = useRef(listKey);
  useEffect(() => {
    sectionsRef.current = sections;
    keyRef.current = listKey;
  });
  useEffect(() => () => clearTransitionNotice(), []);

  useEffect(() => {
    if (project) void loadInstalled(project.workspace, project.slug);
  }, [project]);

  useEffect(() => {
    const timer = setTimeout(() => setWords(query.trim()), query.trim() ? TYPING_MS : 0);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let live = true;
    catalogCategories(lang).then(
      (r) => live && setLoaded({ asked, categories: r.categories, failed: null }),
      (e) => live && setLoaded({ asked, categories: null, failed: errText(e) }),
    );
    return () => {
      live = false;
    };
  }, [lang, asked]);

  // The chip of the section on screen stays in sight in its strip.
  const reveal = chips.reveal;
  useEffect(() => reveal('[aria-pressed="true"]'), [active, reveal]);

  // A new list starts at its top.
  useEffect(() => {
    listRef.current?.scrollTo?.({ top: 0 });
  }, [listKey]);

  const loadMore = useCallback(
    (id: string) => {
      const s = sectionsRef.current.find((x) => x.id === id);
      if (!s || s.loading || s.next === null) return;
      const offset = s.next;
      const key = keyRef.current;
      // A page that comes back after the list changed (another search, another language) is dropped.
      const patch = (f: (x: Section) => Section) => keyRef.current === key && update((st) => ({ ...st, sections: st.sections.map((x) => (x.id === id ? f(x) : x)) }));
      patch((x) => ({ ...x, started: true, loading: true }));
      catalogPage({ category: id || null, q: words || undefined, offset, lang }).then(
        (page) => {
          setPageFailed(null);
          patch((x) => (x.next === offset ? { ...x, items: [...x.items, ...page.items], next: page.nextOffset, loading: false } : x));
        },
        (e) => {
          patch((x) => ({ ...x, loading: false }));
          setPageFailed(errText(e));
        },
      );
    },
    [words, lang, update],
  );

  // The first section starts by itself; each one's end, seen, brings its next page or starts the next one.
  useEffect(() => {
    const first = sections[0];
    if (first && !first.started && !first.loading) loadMore(first.id);
  }, [sections, loadMore]);

  const jump = (id: string | null) => {
    setActive(id);
    if (id === null) return listRef.current?.scrollTo?.({ top: 0 });
    const s = sections.find((x) => x.id === id);
    if (s && !s.started) loadMore(id);
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-section="${id}"]`)?.scrollIntoView({ block: "start", behavior: "instant" }));
  };

  // The chip of the section at the top of the list follows the scroll; at the very top, "All".
  const onScroll = () => {
    const list = listRef.current;
    if (!list || words) return;
    if (list.scrollTop < 8) {
      if (active !== null) setActive(null);
      return;
    }
    const top = list.getBoundingClientRect().top;
    let current: string | null = null;
    for (const el of list.querySelectorAll<HTMLElement>("[data-section]")) {
      if (el.getBoundingClientRect().top - top <= 24) current = el.dataset.section ?? null;
    }
    if (current && current !== active) setActive(current);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t.transitions} />
      <div className="shrink-0 px-3 pb-2.5">
        <PanelSearch value={query} onChange={setQuery} placeholder={t.searchTransitions} clearLabel={t.dismiss} />
        {categories && !words && (
          // The chips scroll sideways, by the wheel or by the arrows that show where there are more.
          <div className="relative mt-1.5">
            <div ref={chips.ref} className="flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ maskImage: chips.fade }}>
              <span className="shrink-0">
                <FilterChip on={active === null} label={t.allCategories} onClick={() => jump(null)} />
              </span>
              {categories.map((c) => (
                <span key={c.id} className="shrink-0">
                  <FilterChip on={active === c.id} label={c.name} onClick={() => jump(c.id)} />
                </span>
              ))}
            </div>
            {chips.more.left && (
              <button type="button" aria-label={t.transitionsPrev} onClick={() => chips.move(-1)} className={cn(CHIP_ARROW, "left-0")}>
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
            )}
            {chips.more.right && (
              <button type="button" aria-label={t.transitionsNext} onClick={() => chips.move(1)} className={cn(CHIP_ARROW, "right-0")}>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
      {notice && (
        <div role="alert" className="mx-2 mb-2 flex items-start gap-1 rounded-[6px] bg-red-500/10 px-2 py-1.5 text-[11.5px] leading-snug text-red-600 dark:text-red-400">
          <span className="min-w-0 flex-1 break-words">{notice.kind === "no-clip" ? t.transitionNoClip : t.transitionFailed.replace("{error}", notice.message)}</span>
          <button type="button" onClick={clearTransitionNotice} aria-label={t.dismiss} className="shrink-0 rounded-[4px] p-0.5 hover:bg-red-500/10">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      <div ref={listRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-3 pb-2.5 custom-scrollbar">
        {failed && (
          <div role="alert" className="mb-2 rounded-[6px] bg-bg-200 px-2 py-1.5 text-[11.5px] leading-snug text-text-300">
            {t.transitionsLoadFailed.replace("{error}", failed)}{" "}
            <button
              type="button"
              onClick={() => {
                setPageFailed(null);
                setAttempt((n) => n + 1);
              }}
              className="font-medium text-text-100 underline-offset-2 hover:underline">
              {t.transitionsRetry}
            </button>
          </div>
        )}
        {failed && !categories ? (
          <BuiltIn title={t.transitionsBuiltIn} />
        ) : (
          sections.map((s, i) => <SectionView key={s.id || "search"} section={s} first={i === 0} emptyLabel={t.noTransition} onEnd={() => (s.next !== null ? loadMore(s.id) : sections[i + 1] && !sections[i + 1].started && loadMore(sections[i + 1].id))} />)
        )}
        <p className="mx-0.5 mt-2 text-[11px] leading-[1.35] text-text-400">{t.transitionHint}</p>
      </div>
    </div>
  );
}

function SectionView({ section, first, emptyLabel, onEnd }: { section: Section; first: boolean; emptyLabel: string; onEnd: () => void }) {
  const endRef = useRef<HTMLDivElement>(null);
  const onEndRef = useRef(onEnd);
  // Whether its end is on screen: the observer only says when that changes, so a page that comes back while
  // it still is would otherwise leave the list waiting there.
  const inView = useRef(false);
  useEffect(() => {
    onEndRef.current = onEnd;
  });
  useEffect(() => {
    const el = endRef.current;
    // Without an observer (tests), only the first page shows.
    if (!el || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver(
      (entries) => {
        inView.current = entries.some((e) => e.isIntersecting);
        if (inView.current) onEndRef.current();
      },
      { rootMargin: "240px 0px" },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  useEffect(() => {
    if (inView.current && !section.loading) onEndRef.current();
  }, [section.loading, section.next, section.started]);
  const waiting = section.loading || (!section.started && section.next !== null);
  return (
    <div data-section={section.id}>
      {section.title && <div className={cn("mx-0.5 mb-1.5 text-[11.5px] font-medium text-text-300", !first && "mt-3")}>{section.title}</div>}
      {section.started && !section.loading && section.items.length === 0 && section.next === null ? (
        <p className="px-0.5 py-2 text-[11.5px] text-text-400">{emptyLabel}</p>
      ) : (
        <div className="grid grid-cols-3 gap-x-1.5 gap-y-2">
          {section.items.map((c) => (
            <LibraryCard key={c.id} card={c} />
          ))}
          {waiting && Array.from({ length: section.items.length ? 3 : 6 }, (_, k) => <Placeholder key={`wait-${k}`} />)}
        </div>
      )}
      <div ref={endRef} aria-hidden className="h-px" />
    </div>
  );
}

function Placeholder() {
  return (
    <div aria-hidden className="min-w-0">
      <div className="aspect-square rounded-[6px] bg-bg-200" />
      <div className="mt-[7px] h-2 w-[70%] rounded-[4px] bg-bg-200" />
    </div>
  );
}

/** The program of the transition into the selected clip, if it is one of the library. */
function useAppliedProgram(): string | null {
  const comp = useComposition();
  const selection = useSelection();
  if (!comp || selection.clipIds.length !== 1) return null;
  const clip = comp.tracks.flatMap((t) => t.clips).find((c) => c.id === selection.clipIds[0]);
  return clip?.transitionIn?.kind === "shader" ? (clip.transitionIn.program ?? null) : null;
}

function LibraryCard({ card }: { card: CatalogCard }) {
  const t = useTranslations().videoLibrary;
  const [hovered, setHovered] = useState(false);
  const { installed, busy } = useInstalls();
  const applied = useAppliedProgram() === card.id;
  const downloading = busy.has(card.id);
  const here = installed.has(card.id);
  return (
    <div
      draggable
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragStart={(e) => setTransitionDragData(e.dataTransfer, libraryDragId(card.id))}
      onDoubleClick={() => applyTransition(libraryDragId(card.id), selectedTransitionClips())}
      className="min-w-0 cursor-grab active:cursor-grabbing"
    >
      <div className={cn("relative aspect-square overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-0))]", applied ? "ring-2 ring-accent" : hovered && "ring-1 ring-text-400")}>
        {/* The still, and over it while hovered the preview, which plays as a picture from its start. */}
        <img src={catalogFileUrl(card.thumb)} alt="" draggable={false} loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
        {hovered && <img src={catalogFileUrl(card.preview)} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />}
        {downloading ? (
          <span role="status" aria-label={t.transitionDownloading} className="absolute inset-0 flex items-center justify-center bg-black/35">
            <svg viewBox="0 0 22 22" className="h-[22px] w-[22px] animate-spin" aria-hidden>
              <circle cx="11" cy="11" r="9" fill="none" stroke="rgba(255,255,255,.25)" strokeWidth="2.5" />
              <circle cx="11" cy="11" r="9" fill="none" stroke="#fff" strokeWidth="2.5" strokeDasharray="56.5" strokeDashoffset="38" strokeLinecap="round" />
            </svg>
          </span>
        ) : (
          !here && (
            <span aria-label={t.transitionToDownload} className="absolute bottom-1 right-1 flex h-[18px] w-[18px] items-center justify-center rounded-[4px] bg-black/60 text-white">
              <Download className="h-[11px] w-[11px]" strokeWidth={2.25} aria-hidden />
            </span>
          )
        )}
      </div>
      <div className="mt-1 truncate px-px text-[11px] text-text-200">{card.name}</div>
    </div>
  );
}

/** The transitions that come with the app, for when the library can't be reached. */
function BuiltIn({ title }: { title: string }) {
  const t = useTranslations().videoLibrary;
  return (
    <>
      <div className="mx-0.5 mb-1.5 text-[11.5px] font-medium text-text-300">{title}</div>
      <div className="grid grid-cols-2 gap-2">
        {TRANSITION_PRESETS.map((p) => (
          <BuiltInCard key={p.id} preset={p} label={t.transitionCards[p.id]} badge={OLD_TRANSITION_PRESETS.includes(p.id) ? null : t.newBadge} />
        ))}
      </div>
    </>
  );
}

function BuiltInCard({ preset, label, badge }: { preset: TransitionPreset; label: string; badge: string | null }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      draggable
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragStart={(e) => setTransitionDragData(e.dataTransfer, preset.id)}
      onDoubleClick={() => applyTransition(preset.id, selectedTransitionClips())}
      className={cn("cursor-grab overflow-hidden rounded-[6px] bg-[var(--studio-well,var(--bg-0))] active:cursor-grabbing", hovered && "ring-1 ring-text-400")}
    >
      <TransitionPicture preset={preset} playing={hovered} />
      <div className="flex items-center gap-1 px-1.5 py-1 text-[11.5px] text-text-200">
        <span className="min-w-0 truncate">{label}</span>
        {badge && <span className="shrink-0 text-[10.5px] text-accent">{badge}</span>}
      </div>
    </div>
  );
}
