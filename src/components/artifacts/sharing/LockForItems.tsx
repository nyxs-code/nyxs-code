import { LockOpen, Users } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { personName } from "@/lib/artifacts/shareMeta";
import type { ShareLock, ShareMember } from "@/lib/artifacts/sharing";
import { UserAvatar } from "@/components/settings/UserAvatar";
import { MenuHeading, MenuItem, MenuSeparator } from "../CascadeMenu";
import { lockablePeople, nextLock } from "./shareKit";

/** The rows of a "Lock for" menu (an artboard's, a picked part's, a row of the Locks list):
 *  Everyone but you, or the people ticked, and Unlock when it is locked. */
export function LockForItems({
  members,
  lock,
  onChange,
}: {
  members: ShareMember[];
  lock: Pick<ShareLock, "everyone" | "userIds"> | null;
  /** The lock to keep, or null to take it off. */
  onChange: (next: { everyone: boolean; userIds: number[] } | null) => void;
}) {
  const t = useTranslations().artifacts;
  const people = lockablePeople(members);
  return (
    <>
      <MenuHeading>{t.lockFor}</MenuHeading>
      <MenuItem icon={Users} label={t.everyoneButYou} checked={!!lock?.everyone} onSelect={() => onChange(nextLock(lock, "everyone"))} />
      {people.length > 0 && <MenuSeparator />}
      {people.map((m) => (
        <MenuItem
          key={m.id}
          check="box"
          keepOpen
          label={
            <span className="flex min-w-0 items-center gap-2">
              <UserAvatar user={m} own={false} className="size-5 text-[9px]" />
              <span className="truncate">{personName(m)}</span>
            </span>
          }
          checked={!!lock && !lock.everyone && lock.userIds.includes(m.id)}
          onSelect={() => onChange(nextLock(lock, m.id))}
        />
      ))}
      {people.length === 0 && <p className="whitespace-normal px-2 py-1.5 text-[12px] text-text-400">{t.noMembersToLock}</p>}
      {lock && (
        <>
          <MenuSeparator />
          <MenuItem icon={LockOpen} label={t.unlockShare} onSelect={() => onChange(null)} />
        </>
      )}
    </>
  );
}
