import { useMemo } from "react";
import { useTranslations } from "@/lib/i18n";
import { useArtifacts } from "@/lib/artifacts/artifactStore";
import { personName, shareLockedCopy, shareMetaOf } from "@/lib/artifacts/shareMeta";
import { currentUserId, useShareLocks, type ShareLock } from "@/lib/artifacts/sharing";
import type { ArtboardItem, Page } from "@/lib/artifacts/design/model";
import { boardTarget, lockWho } from "./shareKit";

const boardKeyOf = (b: Pick<ArtboardItem, "id" | "source">) => (b.source === "main" ? "main" : b.id);

/** How a shared design's locks apply here: the artifact's role, its locks, and which lock (if
 *  any) holds this user back from an artboard. */
function useDesignShare(artifactId: string | null) {
  const { artifacts } = useArtifacts();
  const a = artifactId ? artifacts.find((x) => x.id === artifactId) : undefined;
  const meta = a ? shareMetaOf(a) : undefined;
  const locks = useShareLocks(meta && artifactId ? artifactId : null);
  const me = currentUserId();
  const holds = (l: ShareLock) => meta?.role !== "owner" && (l.everyone || (me !== null && l.userIds.includes(me)));
  const whole = locks.find((l) => l.target === "artifact" && holds(l));
  /** Nothing of it can be changed here: a viewer's, one its owner deleted, or locked whole. */
  const readOnly = !!meta && meta.role !== "owner" && (meta.role === "viewer" || !!meta.deletedAt || !!whole);
  const lockOf = (b: Pick<ArtboardItem, "id" | "source">) => locks.find((l) => l.target === boardTarget(boardKeyOf(b))) ?? null;
  return { meta, locks, holds, readOnly, lockOf };
}

/**
 * The page the design editor works on, with what this user can't change reading as `locked`
 * (`shareLockedCopy`: on the piece's prototype, so it is never saved, duplicated or copied): every piece for a viewer or a design locked whole, else the
 * artboards locked for them. The editor already keeps locked artboards from being edited, moved
 * or deleted. The owner's page is left as it is. The server enforces the same rules.
 */
export function useShareLockedPage<P extends Page | undefined>(artifactId: string, page: P): P {
  const t = useTranslations().artifacts;
  const { meta, locks, holds, readOnly } = useDesignShare(artifactId);
  const reason = t.onlyOwnerEdits.replace("{owner}", personName(meta?.owner, t.someone));
  const others = !!meta && meta.role !== "owner";
  // The artboards (by their part's key) locked for this user, as one string the memo can compare.
  const lockedKeys = others
    ? locks
        .filter(holds)
        .map((l) => /^part:board:(.+)$/.exec(l.target)?.[1])
        .filter(Boolean)
        .sort()
        .join("\n")
    : "";
  return useMemo(() => {
    if (!page || !others || (!readOnly && !lockedKeys)) return page;
    const keys = new Set(lockedKeys.split("\n"));
    const lockedHere = (i: Page["items"][number]) => readOnly || (i.kind === "artboard" && keys.has(boardKeyOf(i)));
    if (!page.items.some((i) => !i.locked && lockedHere(i))) return page;
    return { ...page, items: page.items.map((i) => (!i.locked && lockedHere(i) ? shareLockedCopy(i, reason) : i)) } as P;
  }, [page, others, readOnly, lockedKeys, reason]);
}

/** An artboard's share lock, for its title's badge and its menu: the lock, whether it holds this
 *  user back, and the words for it ("Only Ana can edit this part" / "Locked for 2 people"). */
export function useBoardShareLocks(artifactId: string | null) {
  const t = useTranslations().artifacts;
  const { meta, holds, lockOf, readOnly } = useDesignShare(artifactId);
  const owner = !!meta && meta.role === "owner";
  const onlyOwner = t.onlyOwnerEdits.replace("{owner}", personName(meta?.owner, t.someone));
  return {
    /** Shared, and this user owns it: they can lock its artboards. */
    canLock: owner,
    shared: !!meta,
    lockOf,
    /** The badge's words, or undefined when the artboard isn't locked by sharing. */
    label: (b: ArtboardItem): string | undefined => {
      const l = lockOf(b);
      if (owner) return l ? lockWho(t, l) : undefined;
      return readOnly || (l && holds(l)) ? onlyOwner : undefined;
    },
  };
}

/** The design opens read only here: a viewer's, one its owner deleted, or locked whole. Gives the
 *  reason to show, or undefined when it can be edited. */
export function useDesignReadOnly(artifactId: string | null): string | undefined {
  const t = useTranslations().artifacts;
  const { meta, readOnly } = useDesignShare(artifactId);
  if (!readOnly) return undefined;
  return meta?.deletedAt ? t.deletedBy.replace("{owner}", personName(meta.owner, t.someone)) : t.onlyOwnerEdits.replace("{owner}", personName(meta?.owner, t.someone));
}
