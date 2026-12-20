import { useEffect, useMemo, useState } from "react";
import { isWhole, readAssetTranscript, type AssetTranscript } from "@/lib/video/assetTranscript";
import { captionLines, transcriptLines, type SaidLine } from "@/lib/video/footageSearch";
import { useUnreadableSounds } from "@/lib/video/soundFormat";
import type { Asset, Composition } from "@/lib/video/timelineSchema";

export interface FootageIndex {
  /** Null while the transcripts are being read. */
  lines: SaidLine[] | null;
  /** The files nobody listened to whole. */
  unheard: Asset[];
}

const NONE: FootageIndex = { lines: null, unheard: [] };
const speaks = (a: Asset) => a.kind === "video" || a.kind === "audio";

/** What is known to be said in the project's files. Read when a search starts (the results mount) and again
 *  when `heard` or the files change: a transcript is kept by its file, so a replaced one has none. */
export function useFootageIndex(workspace: string, slug: string, assets: readonly Asset[], comp: Composition | null, heard: number): FootageIndex {
  const wanted = JSON.stringify(assets.filter(speaks).map((a) => [a.id, a.src]));
  const [read, setRead] = useState<{ wanted: string; by: [string, AssetTranscript | null][] } | null>(null);
  useEffect(() => {
    let alive = true;
    const ids = (JSON.parse(wanted) as [string, string][]).map(([id]) => id);
    void Promise.all(ids.map(async (id): Promise<[string, AssetTranscript | null]> => [id, await readAssetTranscript(workspace, slug, id).catch(() => null)])).then((by) => {
      if (alive) setRead({ wanted, by });
    });
    return () => {
      alive = false;
    };
  }, [workspace, slug, wanted, heard]);

  // There is nothing to listen to in a file whose sound can't be read.
  const unreadable = useUnreadableSounds(workspace, slug);
  const by = read?.wanted === wanted ? read.by : null;
  // Cutting the words into sentences takes longer than searching them: once for each reading.
  const said = useMemo(() => by?.flatMap(([id, t]) => (t ? transcriptLines(id, t) : [])) ?? null, [by]);
  const captions = useMemo(() => (comp ? captionLines(comp) : []), [comp]);
  return useMemo(() => {
    if (!by || !said) return NONE;
    const whole = new Set(by.filter(([, t]) => isWhole(t)).map(([id]) => id));
    return { lines: [...said, ...captions], unheard: assets.filter((a) => speaks(a) && !whole.has(a.id) && !unreadable[a.id]) };
  }, [by, said, captions, assets, unreadable]);
}
