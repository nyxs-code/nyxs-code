import { useState } from "react";
import { Eye, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/settings/UserAvatar";
import { getLanguage, localizedError, useTranslations } from "@/lib/i18n";
import { relativeTime, useMinuteClock } from "@/lib/time";
import { personName } from "@/lib/artifacts/shareMeta";
import type { Artifact } from "@/lib/artifacts/types";
import { acceptInvite, declineInvite, type IncomingInvite } from "@/lib/artifacts/sharing";
import { kindName } from "../artifactKinds";
import { ArtifactBadge } from "../ArtifactBadge";
import { InvitePreviewDialog } from "./InvitePreviewDialog";
import { isoMs, roleLabel } from "./shareKit";

/** "Invitations" at the top of Shared with you: each one's sender, artifact, kind, role, time and
 *  how many parts are locked for the user, with Preview (when it has one), Decline and Accept. */
export function InvitationsSection({ invites, onAccepted, onChanged }: { invites: IncomingInvite[]; /** Opens what was accepted beside a chat. */ onAccepted: (a: Artifact) => void; onChanged: () => void }) {
  const t = useTranslations().artifacts;
  const locale = getLanguage();
  const now = useMinuteClock();
  const [previewing, setPreviewing] = useState<IncomingInvite | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);

  if (!invites.length) return null;

  const act = async (inv: IncomingInvite, how: "accept" | "decline") => {
    setBusy(inv.id);
    setError(null);
    try {
      if (how === "accept") {
        const a = await acceptInvite(inv.id);
        setPreviewing(null);
        onAccepted(a);
      } else {
        await declineInvite(inv.id);
        setPreviewing(null);
      }
      onChanged();
    } catch (e) {
      setError({ id: inv.id, text: localizedError(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="mb-8" aria-label={t.invitations}>
      <h2 className="mb-3 text-[12px] font-medium text-text-300">{t.invitations}</h2>
      <ul className="flex flex-col gap-2">
        {invites.map((inv) => {
          const from = personName(inv.from, t.someone);
          return (
            <li key={inv.id} className="rounded-[8px] border border-bg-300 px-3 py-2.5">
              <div className="flex items-center gap-3">
                <UserAvatar user={inv.from} own={false} className="size-8 text-[12px]" />
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-center gap-1.5 text-[14px] text-text-100">
                    <ArtifactBadge type={inv.artifact.kind} size={18} />
                    <span className="truncate">{inv.artifact.name}</span>
                  </p>
                  <p className="truncate text-[12px] text-text-400">
                    {t.invitedYouAs.replace("{name}", from).replace("{role}", roleLabel(t, inv.role))} · {kindName(t, inv.artifact.kind)} · {relativeTime(isoMs(inv.createdAt), locale, now)}
                    {inv.lockedForYou > 0 && (
                      <span className="ml-1 inline-flex items-center gap-0.5">
                        · <Lock className="h-3 w-3" />
                        <span>{t.lockedForYou.replace("{n}", String(inv.lockedForYou))}</span>
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {inv.preview && (
                    <Button variant="ghost" disabled={busy === inv.id} onClick={() => setPreviewing(inv)}>
                      <Eye className="h-3.5 w-3.5" />
                      {t.preview}
                    </Button>
                  )}
                  <Button variant="secondary" disabled={busy === inv.id} onClick={() => void act(inv, "decline")}>
                    {t.decline}
                  </Button>
                  <Button variant="primary" disabled={busy === inv.id} onClick={() => void act(inv, "accept")}>
                    {t.accept}
                  </Button>
                </div>
              </div>
              {inv.message && <p className="mt-2 whitespace-pre-wrap break-words border-l-2 border-bg-300 pl-2.5 text-[13px] text-text-200">{inv.message}</p>}
              {error?.id === inv.id && (
                <p role="alert" className="mt-2 text-[12.5px] text-red-500 dark:text-red-400">
                  {error.text}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {previewing && <InvitePreviewDialog invite={previewing} onClose={() => setPreviewing(null)} onAccept={() => void act(previewing, "accept")} onDecline={() => void act(previewing, "decline")} />}
    </section>
  );
}
