import { X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { useInstalledVersion } from "@/lib/useInstalledVersion";
import { closeBanner, useNews } from "./news";
import { NewBadge } from "./NewBadge";

/** What the running version brought to video, three to a row; gone when there is none left. */
export function NewsRow() {
  const t = useTranslations().videoApp;
  const version = useInstalledVersion();
  const items = useNews(version);
  if (!version || !items.length) return null;
  return (
    // Always one row: in a narrow window it scrolls, rather than pushing the composer down.
    <ul aria-label={t.whatsNew} className="flex gap-3 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {items.map((n) => (
        <li key={n.slide} className="group relative h-[104px] min-w-[272px] flex-1 overflow-hidden rounded-[8px] border border-bg-300 bg-bg-100">
          <span
            aria-hidden
            className="absolute inset-y-0 right-0 w-[150px] bg-cover [mask-image:linear-gradient(90deg,transparent,#000_55%)]"
            style={{ backgroundImage: `url(${n.picture})`, backgroundPosition: n.position }}
          />
          <div className="relative flex h-full w-[176px] flex-col py-3 pl-3.5">
            <NewBadge />
            <h3 className="mt-[7px] whitespace-nowrap text-[13.5px] font-semibold leading-[18px] text-text-100">{n.title}</h3>
            <p className="mt-[3px] line-clamp-2 text-[12px] leading-4 text-text-300">{t[n.line]}</p>
          </div>
          <button
            type="button"
            aria-label={t.newsClose.replace("{title}", n.title)}
            onClick={() => closeBanner(version, n.slide)}
            className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-[6px] bg-black/60 text-white opacity-0 transition-opacity hover:bg-black/80 focus-visible:opacity-100 group-hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}
