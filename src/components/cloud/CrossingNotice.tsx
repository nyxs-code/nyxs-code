import { Cloud, Monitor } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TextShimmer } from "@/components/ui/text-shimmer";
import { Orb } from "@/components/ui/thinking-orbs";
import type { CloudLink } from "@/lib/chatStore";
import { useCrossing } from "@/lib/cloud/away";
import { useCloudList } from "@/lib/cloud/cloudAccount";
import { cancelMove, openMoved } from "@/lib/cloud/cloudMoves";
import type { CloudSessionRow } from "@/lib/cloud/cloudSessionsApi";
import { crossingText } from "@/lib/cloud/cloudTexts";
import type { Crossing } from "@/lib/cloud/crossings";
import { useTranslations } from "@/lib/i18n";
import { CloudNotice } from "./CloudNotice";

/** In the place of the message box while the session changes sides: nothing can be asked of it.
 *  Without `crossing`, it is about to: its turn is being stopped. */
export function CrossingLine({ crossing }: { crossing?: Crossing }) {
  const tr = useTranslations();
  const p = crossing?.passage;
  const done = p && (p.kind === "out" ? !!p.passed : !!(p.ready || p.mine));
  return (
    <div role="status" className="mb-2 flex min-h-11 items-center gap-2 px-1 text-[12px] text-text-400 animate-fade-in">
      <span className="inline-flex h-5 w-5 shrink-0 text-text-300">
        <Orb state="background" size={20} dotSize={1.6} />
      </span>
      <TextShimmer>{crossing ? crossingText(crossing, tr.cloudSessions) : tr.cloudSessions.passing}</TextShimmer>
      {p && !done && !crossing.cancelling && (
        <Button variant="ghost" className="ml-auto" onClick={() => cancelMove(p.kind === "out" ? p.local : p.session)}>
          {tr.modals.cancel}
        </Button>
      )}
    </div>
  );
}

/** Instead of the message box of a local session that goes on in the cloud, or is on its way. */
export function LocalAway({ id, link }: { id: string; link?: CloudLink }) {
  const t = useTranslations().cloudSessions;
  const crossing = useCrossing(id);
  const { rows } = useCloudList();
  const to = link?.to;
  if (!to || crossing) return <CrossingLine crossing={crossing} />;
  const there = rows.some((r) => r.id === to);
  return <CloudNotice icon={Cloud} text={t.goesOnInCloud} action={there && <Button onClick={() => openMoved(to)}>{t.openIt}</Button>} />;
}

/** The same for one of the cloud that a device has, or is taking. `openHere`: opens the one it is
 *  now, when this PC has it. */
export function CloudAway({ row, openHere }: { row: CloudSessionRow; openHere?: () => void }) {
  const t = useTranslations().cloudSessions;
  const { handoff, readOnly, movedTo } = row;
  if (handoff && !readOnly) return <CloudNotice icon={Monitor} text={t.takingIt} values={{ device: handoff.device }} />;
  return <CloudNotice icon={Monitor} text={t.goesOnIn} values={{ device: movedTo ?? "?" }} action={openHere && <Button onClick={openHere}>{t.openIt}</Button>} />;
}
