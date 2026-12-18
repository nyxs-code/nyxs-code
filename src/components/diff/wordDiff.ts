import { useMemo } from "react";
import { MAX_FILE_WORK, pairsByLength, wordRanges, type Ranges, type WorkBudget } from "@/lib/diffLayout";
import type { DiffFile, Row } from "./parse";

export type { Ranges };

/** Pairs each removed line with the added line in the same position of the next block. */
export function pairChanges(rows: Row[]): Map<Row, Ranges> {
  const ranges = new Map<Row, Ranges>();
  const budget: WorkBudget = { left: MAX_FILE_WORK };
  for (const [d, a] of pairsByLength(rows)) {
    const r = wordRanges(rows[d].text, rows[a].text, budget);
    // A line rewritten end to end is clearer without word marks.
    if (r && r.del.length + r.add.length > 0 && r.del.length < 12) {
      ranges.set(rows[d], r.del);
      ranges.set(rows[a], r.add);
    }
  }
  return ranges;
}

export function useWordMarks(file: DiffFile, on: boolean): Map<Row, Ranges> {
  return useMemo(() => (on ? pairChanges(file.hunks.flatMap((h) => h.rows)) : new Map<Row, Ranges>()), [file, on]);
}
