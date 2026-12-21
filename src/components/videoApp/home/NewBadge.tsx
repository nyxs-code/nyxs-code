import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** "New", on a banner or over a card's picture. */
export function NewBadge({ onPicture = false }: { onPicture?: boolean }) {
  return (
    <span
      className={cn(
        "self-start rounded-[4px] px-1.5 text-[10.5px] font-semibold uppercase leading-4 tracking-[.025em] text-accent",
        onPicture ? "absolute right-1.5 top-1.5 bg-bg-0/80 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent)_35%,transparent)]" : "bg-accent/15",
      )}
    >
      {useTranslations().videoApp.badgeNew}
    </span>
  );
}
