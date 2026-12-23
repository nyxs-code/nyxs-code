import { useTranslations } from "@/lib/i18n";
import { addCacheMisses, CACHE_MISS_CAUSES, type CacheMissCause, type CacheMisses, type CacheMissTotals } from "@/lib/cacheMisses";
import { PaneGroup, PaneRow } from "../settingsControls";
import { useUsageFormat } from "./usageFormat";

/** Settings › Usage › Prompt cache misses: what the range's requests paid again for text the
 *  provider should have had cached, in all and by cause. */
export function UsageCacheMisses({ misses }: { misses: CacheMisses | undefined }) {
  const t = useTranslations().usage;
  const f = useUsageFormat();
  const texts: Record<CacheMissCause, { label: string; desc: string }> = {
    idle: { label: t.cacheMissIdle, desc: t.cacheMissIdleDesc },
    model: { label: t.cacheMissModel, desc: t.cacheMissModelDesc },
    other: { label: t.cacheMissOther, desc: t.cacheMissOtherDesc },
  };
  const causes = CACHE_MISS_CAUSES.flatMap((cause) => (misses?.[cause] ? [{ cause, totals: misses[cause] }] : []));
  // Every cause under one key, so the shared sum adds them up.
  const total = causes.reduce<CacheMisses | undefined>((sum, c) => addCacheMisses(sum, { other: c.totals }), undefined)?.other;
  const figures = (m: CacheMissTotals) => (
    <span className="text-[14px] leading-5 tabular-nums text-text-100">
      {/* Under a cent it would read as free. */}
      {m.costUsd <= 0 ? "—" : m.costUsd < 0.01 ? `< ${f.usd(0.01)}` : f.usd(m.costUsd)}
      <span className="text-text-300"> · {t.dayTokens.replace("{tokens}", f.tokens(m.tokens))}</span>
    </span>
  );
  return (
    <PaneGroup title={t.cacheMisses}>
      {total ? <PaneRow label={t.cacheMissCost}>{figures(total)}</PaneRow> : <p className="py-3 text-[14px] leading-5 text-text-300">{t.cacheMissNone}</p>}
      {causes.map(({ cause, totals }) => (
        <PaneRow key={cause} label={texts[cause].label} desc={texts[cause].desc}>
          {figures(totals)}
        </PaneRow>
      ))}
      <p className="py-3 text-[13px] leading-5 text-text-300">{t.cacheMissNote}</p>
    </PaneGroup>
  );
}
