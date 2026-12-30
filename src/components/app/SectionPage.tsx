import { lazyDialog } from "@/lib/lazyRetry";
import { sectionLabel } from "@/lib/sections";
import { cloudSessions } from "@/lib/cloud/cloudAccount";
import * as sessionActions from "@/lib/sessionActions";
import { listDeletedSessions, type SessionSummary } from "@/lib/sessionStorage";
import { loadRecentWorkspaces } from "@/lib/workspace";
import type { AppScope } from "@/lib/app/appScope";

const CustomizePanel = lazyDialog(() => import("@/components/CustomizePanel").then((m) => ({ default: m.CustomizePanel })));
const RoutinesPanel = lazyDialog(() => import("@/components/RoutinesPanel").then((m) => ({ default: m.RoutinesPanel })));
const SessionsPage = lazyDialog(() => import("@/components/SessionsPage").then((m) => ({ default: m.SessionsPage })));
const ArtifactsPage = lazyDialog(() => import("@/components/artifacts/ArtifactsPage").then((m) => ({ default: m.ArtifactsPage })));
const ProjectsPage = lazyDialog(() => import("@/components/projects/ProjectsPage").then((m) => ({ default: m.ProjectsPage })));

/** The full page of a section other than the chats. */
export function SectionPage({
  section, workspace, startChatWithPrompt, projectsApi, modelOptions, effectiveModel, recentsSessions, recentsArchived, resumeSession,
  refreshSessions, newSession, navToCode, sidebarHandlers, artifactNav, runRoutine, streamingIds, blockedIds, sessionActionsEnv, t, tApp,
}: Pick<AppScope, "section" | "workspace" | "startChatWithPrompt" | "projectsApi" | "modelOptions" | "effectiveModel" | "recentsSessions" | "recentsArchived" | "resumeSession" | "refreshSessions" | "newSession" | "navToCode" | "sidebarHandlers" | "artifactNav" | "runRoutine" | "streamingIds" | "blockedIds" | "sessionActionsEnv" | "t" | "tApp">) {
  const unarchive = async (s: SessionSummary) => {
    if (s.cloud) cloudSessions().archive(s.id, false);
    else await sessionActions.unarchiveSession(s, { refreshSessions });
  };
  return (
    <>
      {section !== "code" && (section === "customize" ? (
        <CustomizePanel workspace={workspace} onStartChat={startChatWithPrompt} />
      ) : section === "projects" ? (
        <ProjectsPage
          loaded={projectsApi.loaded}
          models={modelOptions}
          defaultModel={effectiveModel}
          onOpen={projectsApi.openProject}
          onCreate={projectsApi.createProject}
          onSave={projectsApi.updateProject}
          onDelete={projectsApi.removeProject}
        />
      ) : section === "sessions" ? (
        <SessionsPage
          sessions={recentsSessions}
          archived={recentsArchived}
          onOpen={(s) => { void resumeSession(s.id, s.workspace); }}
          // One that goes on elsewhere is only opened to read it: it stays where it is.
          onOpenArchived={(s) => { void (s.cloudLink?.to || s.cloud?.gone ? Promise.resolve() : unarchive(s)).then(() => resumeSession(s.id, s.workspace)); }}
          onNewSession={() => { newSession(); navToCode(); }}
          onRename={sidebarHandlers.onRenameSession}
          onFork={sidebarHandlers.onForkSession}
          onArchive={sidebarHandlers.onArchiveSession}
          onUnarchive={(s) => { void unarchive(s); }}
          onDelete={(id) => sidebarHandlers.onDeleteSession(id, false)}
          onArchiveMany={sidebarHandlers.onArchiveSessions}
          // One after the other, as archiving: each writes its session and lists them again.
          onUnarchiveMany={(list) => { void (async () => { for (const s of list) await unarchive(s); })(); }}
          onDeleteMany={sidebarHandlers.onDeleteSessions}
          loadDeleted={() => listDeletedSessions([workspace, ...loadRecentWorkspaces()])}
          onRestore={(s) => sessionActions.restoreDeleted(s, sessionActionsEnv())}
        />
      ) : section === "artifacts" ? (
        <ArtifactsPage
          onOpen={(a) => { void artifactNav.open(a); }}
          onStartType={(k) => { void artifactNav.startType(k); }}
          onPromptType={artifactNav.startPrompt}
          onNewChat={() => { newSession(); navToCode(); }}
        />
      ) : section === "routines" ? (
        <RoutinesPanel
          onRun={runRoutine}
          onStartChat={startChatWithPrompt}
          models={modelOptions}
          defaultModel={effectiveModel}
          workingIds={streamingIds}
          blockedIds={blockedIds}
          hasSession={(id) => streamingIds.has(id) || recentsSessions.some((s) => s.id === id) || recentsArchived.some((s) => s.id === id)}
          onOpenSession={(id, ws) => { void resumeSession(id, ws); }}
        />
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-4">
          <h2 className="text-2xl font-serif font-light text-text-200 mb-2">
            {(t.sidebarMenu as Record<string, string>)[section] ?? sectionLabel(section)}{" "}
            <span className="text-accent">·</span> {tApp.comingSoon}
          </h2>
          <p className="text-sm text-text-400">{tApp.sectionReserved}</p>
        </div>
      ))}
    </>
  );
}
