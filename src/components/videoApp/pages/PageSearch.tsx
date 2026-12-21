import { Search, X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";

/** The search box at the right of a page's chips. Escape empties it. */
export function PageSearch({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const clear = useTranslations().videoPanel.searchClear;
  return (
    <div className="relative w-[220px] max-w-full">
      <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-400" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !value) return;
          e.preventDefault();
          e.stopPropagation();
          onChange("");
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-7 w-full rounded-[6px] border border-bg-300 bg-bg-100 pl-8 pr-7 text-[12px] text-text-100 outline-none placeholder:text-text-400 focus:border-accent/70"
      />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label={clear} className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-[4px] text-text-400 hover:bg-bg-200 hover:text-text-100">
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}
