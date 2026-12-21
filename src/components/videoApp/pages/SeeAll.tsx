import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n";

/** At the right of a section's heading: the rest of it. `of` tells one from another to a screen reader. */
export function SeeAll({ of, onClick }: { of: string; onClick: () => void }) {
  const t = useTranslations().videoApp;
  return (
    <Button variant="ghost" className="h-7 gap-1 px-2 text-[12px]" aria-label={`${t.seeAll}: ${of}`} onClick={onClick}>
      {t.seeAll}
      <ChevronRight className="h-3.5 w-3.5" />
    </Button>
  );
}
