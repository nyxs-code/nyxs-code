import { Lock } from "lucide-react";
import { localizedError, useTranslations } from "@/lib/i18n";
import type { ArtboardItem } from "@/lib/artifacts/design/model";
import { removeLock, setLock, useShareDetails } from "@/lib/artifacts/sharing";
import { MenuSub } from "../CascadeMenu";
import { LockForItems } from "./LockForItems";
import { boardTarget, lockWho } from "./shareKit";
import type { useBoardShareLocks } from "./useDesignShareLocks";

/** An artboard's "Lock for…" in the design editor's menu, for the owner of a shared design:
 *  everyone but them, or some of the people with access. */
export function BoardShareLockMenu({ artifactId, board, share, onError }: { artifactId: string; board: ArtboardItem; share: ReturnType<typeof useBoardShareLocks>; onError: (text: string) => void }) {
  const t = useTranslations().artifacts;
  const { details } = useShareDetails(artifactId);
  const lock = share.lockOf(board);
  const target = boardTarget(board.source === "main" ? "main" : board.id);
  return (
    <MenuSub id="share-lock" icon={Lock} label={t.lockForEllipsis} value={lock ? lockWho(t, lock) : undefined} changed={!!lock} width={260}>
      <LockForItems
        members={details?.members ?? []}
        lock={lock}
        onChange={(next) => {
          const done = next ? setLock(artifactId, { target, ...next }) : removeLock(artifactId, target);
          done.catch((e: unknown) => onError(localizedError(e)));
        }}
      />
    </MenuSub>
  );
}
