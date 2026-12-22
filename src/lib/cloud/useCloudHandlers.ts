import type { SidebarHandlers } from "@/components/app/handlerTypes";
import { sessionMarkdown } from "@/lib/sessionExport";
import { forgetSessions } from "@/lib/sessionMarks";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { useStableHandlers } from "@/lib/stableProps";
import { cloudSessions, isCloudSession } from "./cloudAccount";

/** What a row's menu does when its session is in the cloud: there is nothing of it on this PC's
 *  disk, so none of the local actions may get it. */
export function useCloudHandlers(local: SidebarHandlers, { activeId, open, close }: { activeId: string | null; open: (id: string) => void; close: () => void }): SidebarHandlers {
  "use no memo"; // Called from App, which isn't compiled either.
  const remove = (ids: string[]) => {
    const cloud = ids.filter(isCloudSession);
    if (activeId && cloud.includes(activeId)) close();
    for (const id of cloud) cloudSessions().remove(id);
    forgetSessions(cloud);
    return ids.filter((id) => !cloud.includes(id));
  };
  const archive = (ids: string[]) => {
    for (const id of ids) if (isCloudSession(id)) cloudSessions().archive(id, true);
    return ids.filter((id) => !isCloudSession(id));
  };
  /** For what a session in the cloud doesn't have. */
  const only = <A extends unknown[]>(run: (id: string, ...rest: A) => void) => (id: string, ...rest: A) => {
    if (!isCloudSession(id)) run(id, ...rest);
  };
  return useStableHandlers<SidebarHandlers>({
    ...local,
    onSelectSession: (id) => (isCloudSession(id) ? open(id) : local.onSelectSession(id)),
    onRenameSession: (id, title) => {
      if (!isCloudSession(id)) local.onRenameSession(id, title);
      else if (title.trim()) cloudSessions().rename(id, title.trim());
    },
    onRenameChat: only(local.onRenameChat),
    onDeleteChat: only(local.onDeleteChat),
    onDeleteSession: (id, withNested) => {
      if (remove([id]).length) local.onDeleteSession(id, withNested);
    },
    onDeleteSessions: (ids) => {
      const rest = remove(ids);
      if (rest.length) local.onDeleteSessions(rest);
    },
    onArchiveSession: (id) => {
      if (archive([id]).length) local.onArchiveSession(id);
    },
    onArchiveSessions: (ids) => {
      const rest = archive(ids);
      if (rest.length) local.onArchiveSessions(rest);
    },
    onCopySession: (id, what) => {
      if (!isCloudSession(id)) return local.onCopySession(id, what);
      if (what === "id") void navigator.clipboard.writeText(id);
      const session = what === "markdown" ? cloudSessions().getSession(id) : null;
      const tm = getTranslations(getLanguage()).sidebarMenu;
      const labels = { user: tm.mdUser, assistant: tm.mdAssistant, handoffIntro: tm.handoffIntro, handoffProject: tm.handoffProject };
      if (session) void navigator.clipboard.writeText(sessionMarkdown(session.row?.title ?? "", session.view.messages, labels));
    },
    onRewindSession: only(local.onRewindSession),
    onStepClear: only(local.onStepClear),
    onNewSideChat: only(local.onNewSideChat),
    onForkSession: only(local.onForkSession),
    onScheduleSession: only(local.onScheduleSession),
    onSkillFromSession: only(local.onSkillFromSession),
    onMoveSession: only(local.onMoveSession),
    uncommittedFilesOf: (id) => (isCloudSession(id) ? Promise.resolve([]) : local.uncommittedFilesOf(id)),
  });
}
