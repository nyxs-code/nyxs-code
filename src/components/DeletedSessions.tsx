import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { relativeTimeFormat } from "@/lib/intl";
import { projectById } from "@/lib/projects/projectStore";
import type { DeletedSession, SessionSummary } from "@/lib/sessionStorage";
import { useMinuteClock } from "@/lib/time";
import { workspaceName } from "@/lib/workspace";

const HOUR_MS = 3_600_000;

/** How long until `ms`, to the closest: "in 5 days", "in 3 hours". Not rounded up: the page's clock runs
 *  up to a minute behind, and a session just deleted had 8 days left. */
function timeUntil(ms: number, now: number, locale: string): string {
  const hours = Math.max(1, Math.round((ms - now) / HOUR_MS));
  const rtf = relativeTimeFormat(locale, { numeric: "always" });
  return hours < 24 ? rtf.format(hours, "hour") : rtf.format(Math.round(hours / 24), "day");
}

/** The Sessions page's Deleted tab: the sessions whose files are still kept, each with when they go
 *  for good and the button that brings it back. Read when the tab opens and when the other
 *  sessions change: one can come back from the "Undo" of its notice. */
export function DeletedSessions({ query, sessions, archived, load, onRestore }: {
  /** What the page's search has, in lower case. */
  query: string;
  sessions: SessionSummary[];
  archived: SessionSummary[];
  load: () => Promise<DeletedSession[]>;
  onRestore: (session: DeletedSession) => Promise<boolean>;
}) {
  const t = useTranslations().sessionsPage;
  const locale = getLanguage();
  const now = useMinuteClock();
  const [rows, setRows] = useState<DeletedSession[] | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [failed, setFailed] = useState<DeletedSession | null>(null);

  const loadRef = useRef(load);
  useLayoutEffect(() => { loadRef.current = load; }, [load]);
  useEffect(() => {
    let alive = true;
    void loadRef.current().then((found) => { if (alive) setRows(found); });
    return () => { alive = false; };
  }, [sessions, archived]);

  const restore = async (s: DeletedSession) => {
    setRestoring(true);
    setFailed(null);
    const back = await onRestore(s).catch((e: unknown) => {
      console.warn("restoring a deleted session failed", e);
      return false;
    });
    setRestoring(false);
    if (back) setRows((prev) => prev && prev.filter((r) => r !== s));
    else setFailed(s);
  };

  // Reading them takes a moment: "none" is only said once it's known.
  if (!rows) return null;
  const shown = query ? rows.filter((s) => `${s.title} ${s.workspace}`.toLowerCase().includes(query)) : rows;
  if (!shown.length) return <p className="py-12 text-center text-[13px] text-text-400">{query ? t.noMatches : t.emptyDeleted}</p>;
  return (
    <>
      {failed && <p role="alert" className="mb-3 px-3 text-[13px] text-red-400">{t.restoreFailed.replace("{title}", failed.title || t.untitled)}</p>}
      <ul className="flex flex-col">
        {shown.map((s) => (
          <li key={`${s.workspace}:${s.id}`} className="flex items-center gap-4 border-b border-bg-300/50 px-3 py-2 last:border-b-0">
            <span className="min-w-0 flex-1 truncate text-[14px] text-text-200">{s.title || t.untitled}</span>
            <span className="flex shrink-0 items-center gap-3 text-[12px] text-text-400">
              <span className="max-w-[220px] truncate">{projectById(s.projectId)?.name ?? workspaceName(s.workspace)}</span>
              <span className="tabular-nums">{t.goneIn.replace("{when}", timeUntil(s.goneAt, now, locale))}</span>
            </span>
            <Button disabled={restoring} onClick={() => void restore(s)}>{t.restore}</Button>
          </li>
        ))}
      </ul>
    </>
  );
}
