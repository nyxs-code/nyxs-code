import { FilterChip } from "./PanelChrome";

/** The filter chips over a library tab: "All" first, then each category with how many it holds. */
export function CategoryChips<C extends string>({
  categories,
  counts,
  total,
  allLabel,
  labels,
  value,
  onChange,
}: {
  categories: readonly C[];
  counts: Record<C, number>;
  total: number;
  allLabel: string;
  labels: Record<C, string>;
  value: C | null;
  onChange: (next: C | null) => void;
}) {
  const chips: { id: C | null; label: string; n: number }[] = [{ id: null, label: allLabel, n: total }, ...categories.map((c) => ({ id: c, label: labels[c], n: counts[c] }))];
  return (
    <div className="flex flex-wrap gap-1">
      {chips.map((f) => (
        <FilterChip key={f.id ?? "all"} on={value === f.id} label={f.label} count={f.n} onClick={() => onChange(f.id)} />
      ))}
    </div>
  );
}
