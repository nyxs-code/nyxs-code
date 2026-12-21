import { useState } from "react";
import { Lock } from "lucide-react";
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n";
import type { Artifact } from "@/lib/artifacts/types";
import { shareRole, useShareDetails } from "@/lib/artifacts/sharing";
import { LocksList } from "./LocksList";

/** The artifact menu's "Locks (n)": the locks of a shared artifact, to change or take off. */
export function LocksDialog({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const t = useTranslations().artifacts;
  const { details, error } = useShareDetails(artifact.id);
  const [actionError, setActionError] = useState<string | null>(null);
  const owner = shareRole(artifact) === "owner";
  return (
    <Dialog open onClose={onClose} className="flex max-h-[80vh] w-full max-w-[440px] flex-col">
      <DialogHeader>
        <Lock className="h-4 w-4 shrink-0 text-text-300" />
        <DialogTitle className="truncate">
          {t.locks} · {artifact.name}
        </DialogTitle>
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        {(error || actionError) && (
          <p role="alert" className="mb-2 rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12.5px] text-red-500 dark:text-red-400">
            {actionError ?? error}
          </p>
        )}
        {details && <LocksList artifactId={artifact.id} locks={details.locks} members={details.members} canEdit={owner} onError={setActionError} />}
      </div>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>
          {t.close}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
