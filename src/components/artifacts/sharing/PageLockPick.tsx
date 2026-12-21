import { Lock, X } from "lucide-react";
import { localizedError, useTranslations } from "@/lib/i18n";
import { lockPickedElement, removeLock, setLock, useShareDetails } from "@/lib/artifacts/sharing";
import { CascadeMenu } from "../CascadeMenu";
import { LockForItems } from "./LockForItems";
import type { PageLockPick } from "./usePageLockPick";

/** While locking a part: the hint over the page, then the "Lock for" menu at the element picked. */
export function PageLockPickLayer({ artifactId, lock, onNotice }: { artifactId: string; lock: PageLockPick; onNotice: (text: string) => void }) {
  const t = useTranslations().artifacts;
  const { details } = useShareDetails(lock.pending ? artifactId : null);
  if (!lock.active) return null;
  if (!lock.pending) {
    return (
      <div className="absolute bottom-3 left-1/2 z-40 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-2 rounded-[8px] border border-bg-300 bg-bg-100 py-1 pl-3 pr-1 text-[13px] text-text-200 shadow-xl">
        <Lock className="h-3.5 w-3.5 shrink-0 text-text-400" />
        <span className="truncate">{t.lockPartHint}</span>
        <button type="button" aria-label={t.cancel} onClick={lock.stop} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-text-400 hover:bg-bg-200 hover:text-text-100">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }
  const point = lock.point ?? { x: 16, y: 16 };
  const el = lock.pending;
  const change = (next: { everyone: boolean; userIds: number[] } | null) => {
    const made = lock.created;
    const done: Promise<unknown> = made
      ? next
        ? setLock(artifactId, { target: made.target, ...next }).then(() => lock.setCreated({ target: made.target, ...next }))
        : removeLock(artifactId, made.target).then(() => lock.setCreated(null))
      : next
        ? lockPickedElement(artifactId, el, next).then((l) => {
            lock.setCreated(l);
            onNotice(t.partLocked);
          })
        : Promise.resolve();
    done.catch((e: unknown) => onNotice(localizedError(e)));
    if (!next) lock.stop();
  };
  return (
    <CascadeMenu anchor={{ point }} width={260} onClose={lock.stop} label={t.lockFor}>
      <LockForItems members={details?.members ?? []} lock={lock.created} onChange={change} />
    </CascadeMenu>
  );
}
