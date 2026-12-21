import { useState } from "react";
import { Ellipsis, Lock } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { localizedError } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useDesign } from "@/lib/artifacts/design/designStore";
import type { ArtboardItem } from "@/lib/artifacts/design/model";
import { removeLock, setLock, type ShareLock, type ShareMember } from "@/lib/artifacts/sharing";
import { CascadeMenu, type MenuAnchor } from "../CascadeMenu";
import { LockForItems } from "./LockForItems";
import { lockTargetLabel, lockWho } from "./shareKit";

/** The artifact's locks, each with who it holds back and a "···" to change or take it off; the
 *  owner can also lock the whole artifact from here. Read only for the others. */
export function LocksList({ artifactId, locks, members, canEdit, onError }: { artifactId: string; locks: ShareLock[]; members: ShareMember[]; canEdit: boolean; onError: (text: string | null) => void }) {
  const t = useTranslations().artifacts;
  const design = useDesign();
  const [menu, setMenu] = useState<{ target: string; anchor: MenuAnchor } | null>(null);
  // An artboard's lock says its title when that design is the one open.
  const boardTitle = (id: string) =>
    design.artifactId === artifactId
      ? design.doc?.pages.flatMap((p) => p.items).find((i): i is ArtboardItem => i.kind === "artboard" && (i.id === id || (id === "main" && i.source === "main")))?.title
      : undefined;
  const whole = locks.find((l) => l.target === "artifact") ?? null;
  const open = menu ? (locks.find((l) => l.target === menu.target) ?? null) : null;

  const change = (target: string, next: { everyone: boolean; userIds: number[] } | null) => {
    onError(null);
    const done = next ? setLock(artifactId, { target, ...next }) : removeLock(artifactId, target);
    done.catch((e: unknown) => onError(localizedError(e)));
  };

  return (
    <div>
      {locks.length === 0 ? (
        <p className="px-1 py-1.5 text-[13px] text-text-400">{t.noLocks}</p>
      ) : (
        <ul className="flex flex-col">
          {locks.map((l) => (
            <li key={l.target} className="group flex items-center gap-2.5 rounded-[6px] px-1 py-1.5 hover:bg-bg-200">
              <Lock className="h-4 w-4 shrink-0 text-text-400" strokeWidth={1.75} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-text-100">{lockTargetLabel(t, l.target, boardTitle)}</span>
                <span className="block truncate text-[12px] text-text-400">{lockWho(t, l)}</span>
              </span>
              {canEdit && (
                <button
                  type="button"
                  data-menu-trigger
                  aria-label={t.moreOptions.replace("{name}", lockTargetLabel(t, l.target, boardTitle))}
                  aria-expanded={menu?.target === l.target}
                  onClick={(e) => setMenu(menu?.target === l.target ? null : { target: l.target, anchor: { rect: e.currentTarget.getBoundingClientRect(), align: "end" } })}
                  className={cn("flex h-7 w-7 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-300 hover:text-text-100", menu?.target === l.target ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                >
                  <Ellipsis className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && !whole && (
        <button
          type="button"
          data-menu-trigger
          onClick={(e) => setMenu({ target: "artifact", anchor: { rect: e.currentTarget.getBoundingClientRect(), align: "start" } })}
          className="mt-1 flex h-7 items-center gap-2 rounded-[6px] px-1 text-[13px] text-text-300 hover:bg-bg-200 hover:text-text-100"
        >
          <Lock className="h-3.5 w-3.5" />
          {t.lockWhole}
        </button>
      )}
      {menu && (
        <CascadeMenu anchor={menu.anchor} width={260} onClose={() => setMenu(null)} label={t.lockFor}>
          <LockForItems members={members} lock={open} onChange={(next) => change(menu.target, next)} />
        </CascadeMenu>
      )}
    </div>
  );
}
