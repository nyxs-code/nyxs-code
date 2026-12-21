import { useId, useState, type ReactNode } from "react";
import { Loader2, Mail, Share, X } from "lucide-react";
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SettingSelect } from "@/components/settings/SettingSelect";
import { SettingsToggle } from "@/components/settings/settingsControls";
import { UserAvatar } from "@/components/settings/UserAvatar";
import { getLanguage, localizedError, useTranslations } from "@/lib/i18n";
import { relativeTime, useMinuteClock } from "@/lib/time";
import { knownSignedInUser } from "@/lib/auth";
import { personName } from "@/lib/artifacts/shareMeta";
import type { Artifact } from "@/lib/artifacts/types";
import {
  currentUserId,
  removeMember,
  resendInvite,
  revokeInvite,
  setMemberRole,
  shareArtifact,
  shareRole,
  useShareDetails,
  type ShareInvite,
  type ShareMember,
} from "@/lib/artifacts/sharing";
import { EmailChipsInput } from "./EmailChipsInput";
import { LocksList } from "./LocksList";
import { isEmail, isoMs, roleLabel } from "./shareKit";

type InviteRole = "editor" | "viewer";

/**
 * Share «name»: the owner invites people by email (role, an optional message, whether the
 * invitation shows a preview) and manages who has access, pending invitations and locks. Anyone
 * else sees the same list read only ("See who has access").
 */
export function ShareDialog({ artifact, onClose, onNotice }: { artifact: Artifact; onClose: () => void; /** A short confirmation after the dialog is done (sent, resent). */ onNotice?: (text: string) => void }) {
  const t = useTranslations().artifacts;
  const locale = getLanguage();
  const now = useMinuteClock();
  const role = shareRole(artifact);
  const owner = role === null || role === "owner";
  const { details, loading, error, refresh } = useShareDetails(artifact.id);
  const [emails, setEmails] = useState<string[]>([]);
  const [inviteRole, setInviteRole] = useState<InviteRole>("editor");
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState(true);
  const [sending, setSending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notMailed, setNotMailed] = useState(false);
  const messageId = useId();
  const emailsId = useId();

  const me = currentUserId();
  const meUser = knownSignedInUser();
  const valid = emails.length > 0 && emails.every(isEmail);
  const roleOptions = [
    { id: "editor" as const, label: t.roleEditor, description: t.roleEditorHint },
    { id: "viewer" as const, label: t.roleViewer, description: t.roleViewerHint },
  ];

  const run = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await action();
      refresh();
      return true;
    } catch (e) {
      setActionError(localizedError(e));
      return false;
    }
  };

  const send = async () => {
    if (!valid || sending) return;
    setSending(true);
    setNotMailed(false);
    let mailed = true;
    const ok = await run(async () => {
      mailed = (await shareArtifact(artifact.id, { emails, role: inviteRole, message: message.trim() || undefined, preview })).mailed;
    });
    setSending(false);
    if (!ok) return;
    setEmails([]);
    setMessage("");
    if (mailed) onNotice?.(t.inviteSent);
    else setNotMailed(true);
  };

  const ownerUser = details?.owner ?? (owner && meUser ? { id: me ?? -1, email: meUser.email, name: meUser.name, picture: meUser.picture } : null);
  const ownerName = personName(ownerUser, t.someone);
  const members = (details?.members ?? []).filter((m) => m.id !== ownerUser?.id);
  const invites = owner ? (details?.invites ?? []) : [];
  const locks = details?.locks ?? [];
  const shownName = (u: { id: number; name?: string; email?: string }) => (u.id === me ? t.nameYou.replace("{name}", personName(u, t.someone)) : personName(u, t.someone));

  return (
    <Dialog open onClose={onClose} className="flex max-h-[min(86vh,720px)] w-full max-w-[520px] flex-col">
      <DialogHeader>
        <Share className="h-4 w-4 shrink-0 text-text-300" />
        <DialogTitle className="truncate">{(owner ? t.shareTitle : t.accessTitle).replace("{name}", artifact.name)}</DialogTitle>
      </DialogHeader>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-1">
        {owner ? (
          <form
            className="flex flex-col gap-3 pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <label htmlFor={emailsId} className="sr-only">
                  {t.emailsLabel}
                </label>
                <EmailChipsInput id={emailsId} emails={emails} onChange={setEmails} disabled={sending} />
              </div>
              <div className="shrink-0 pt-0.5">
                <SettingSelect<InviteRole> ariaLabel={t.roleLabel} value={inviteRole} options={roleOptions} onChange={setInviteRole} />
              </div>
            </div>
            <div>
              <label htmlFor={messageId} className="mb-1 block text-[12px] text-text-400">
                {t.messageLabel}
              </label>
              <textarea
                id={messageId}
                value={message}
                maxLength={1000}
                rows={2}
                disabled={sending}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={t.messagePlaceholder}
                className="w-full resize-none rounded-[6px] border border-bg-300 bg-bg-0 px-2.5 py-1.5 text-[13px] text-text-100 outline-none placeholder:text-text-400 focus:border-accent"
              />
            </div>
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-text-100">{t.previewSwitch}</p>
                <p className="text-[12px] text-text-400">{t.previewSwitchHint}</p>
              </div>
              <SettingsToggle checked={preview} onChange={setPreview} label={t.previewSwitch} disabled={sending} />
            </div>
            {notMailed && (
              <p role="status" className="flex items-start gap-2 rounded-[6px] bg-bg-200 px-2.5 py-2 text-[12.5px] text-text-200">
                <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-text-400" />
                {t.inviteNotMailed}
              </p>
            )}
          </form>
        ) : (
          <p className="pb-3 text-[13px] text-text-300">{t.onlyOwnerManages.replace("{owner}", ownerName)}</p>
        )}

        {(error || actionError) && (
          <p role="alert" className="mb-3 rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12.5px] text-red-500 dark:text-red-400">
            {actionError ?? error}
          </p>
        )}

        <section aria-label={t.withAccess}>
          <h3 className="mb-1 flex items-center gap-2 text-[12px] font-medium text-text-300">
            {t.withAccess}
            {loading && <Loader2 className="h-3 w-3 animate-spin text-text-400" />}
          </h3>
          <ul className="flex flex-col">
            {ownerUser && (
              <PersonRow user={ownerUser} name={shownName(ownerUser)} trailing={<span className="text-[12.5px] text-text-400">{t.roleOwner}</span>} />
            )}
            {members.map((m) => (
              <MemberRow key={m.id} member={m} name={shownName(m)} canEdit={owner} onRole={(r) => void run(() => setMemberRole(artifact.id, m.id, r))} onRemove={() => void run(() => removeMember(artifact.id, m.id))} />
            ))}
            {invites.map((inv) => (
              <InviteRow
                key={inv.id}
                invite={inv}
                sent={relativeTime(isoMs(inv.createdAt), locale, now)}
                onResend={() => void run(() => resendInvite(artifact.id, inv.id)).then((ok) => ok && onNotice?.(t.inviteResent))}
                onRevoke={() => void run(() => revokeInvite(artifact.id, inv.id))}
              />
            ))}
          </ul>
        </section>

        {(owner || locks.length > 0) && details && (
          <section aria-label={t.locks} className="mt-4 pb-2">
            <h3 className="mb-1 text-[12px] font-medium text-text-300">{t.locks}</h3>
            <LocksList artifactId={artifact.id} locks={locks} members={details.members} canEdit={owner} onError={setActionError} />
          </section>
        )}
      </div>

      <DialogFooter className="border-t border-bg-300">
        {owner ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t.cancel}
            </Button>
            <Button variant="primary" disabled={!valid || sending} onClick={() => void send()}>
              {sending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t.sendInvite}
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            {t.close}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}

function PersonRow({ user, name, sub, trailing }: { user: { email: string; name?: string; picture?: string }; name: string; sub?: string; trailing?: ReactNode }) {
  return (
    <li className="flex items-center gap-2.5 rounded-[6px] px-1 py-1.5">
      <UserAvatar user={user} own={false} className="size-7 text-[11px]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-text-100">{name}</span>
        <span className="block truncate text-[12px] text-text-400">{sub ?? user.email}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">{trailing}</span>
    </li>
  );
}

function MemberRow({ member, name, canEdit, onRole, onRemove }: { member: ShareMember; name: string; canEdit: boolean; onRole: (r: InviteRole) => void; onRemove: () => void }) {
  const t = useTranslations().artifacts;
  const role: InviteRole = member.role === "viewer" ? "viewer" : "editor";
  return (
    <PersonRow
      user={member}
      name={name}
      trailing={
        canEdit ? (
          <>
            <SettingSelect<InviteRole>
              ariaLabel={t.roleOf.replace("{name}", name)}
              value={role}
              options={[
                { id: "editor", label: t.roleEditor },
                { id: "viewer", label: t.roleViewer },
              ]}
              onChange={onRole}
            />
            <Button variant="ghost" icon aria-label={t.removeAccess} data-tooltip={t.removeAccess} onClick={onRemove}>
              <X className="h-3.5 w-3.5" />
            </Button>
          </>
        ) : (
          <span className="text-[12.5px] text-text-400">{roleLabel(t, member.role)}</span>
        )
      }
    />
  );
}

function InviteRow({ invite, sent, onResend, onRevoke }: { invite: ShareInvite; sent: string; onResend: () => void; onRevoke: () => void }) {
  const t = useTranslations().artifacts;
  return (
    <PersonRow
      user={{ email: invite.email }}
      name={invite.email}
      sub={`${t.pendingSent.replace("{time}", sent)} · ${roleLabel(t, invite.role)}`}
      trailing={
        <>
          <button type="button" onClick={onResend} className="h-7 rounded-[6px] px-2 text-[12.5px] text-text-300 hover:bg-bg-200 hover:text-text-100">
            {t.resend}
          </button>
          <button type="button" onClick={onRevoke} className="h-7 rounded-[6px] px-2 text-[12.5px] text-red-500 hover:bg-red-500/10 dark:text-red-400">
            {t.revoke}
          </button>
        </>
      }
    />
  );
}
