import { useEffect, useState, type ReactNode } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ChevronDown, Copy, CopyPlus, Download, History, LayoutGrid, Link, Lock, LogOut, Pencil, Share, SquareDashedMousePointer, Trash2, Users, X, Eye } from "lucide-react";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { relativeTime, useMinuteClock } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useUserTheme } from "@/lib/theme";
import { artifactVersions, exportArtifact, restoreArtifactVersion, useArtifacts, type ArtifactVersion } from "@/lib/artifacts/artifactStore";
import { setPanelVisual } from "@/lib/visualPanel";
import { artifactVisual, OPEN_ARTIFACTS_PAGE_EVENT } from "@/lib/artifacts/artifactPanel";
import { DESIGN_EXPORT_EVENT, type DesignExportRequest } from "@/lib/artifacts/design/exportEvent";
import { personName, shareMetaOf } from "@/lib/artifacts/shareMeta";
import { shareRole, useShareLocks, useShareSyncError } from "@/lib/artifacts/sharing";
import { ArtifactBadge } from "./ArtifactBadge";
import { PresenceStack } from "./sharing/PresenceStack";
import { isReadOnlyArtifact } from "./sharing/useArtifactReadOnly";
import { LOCK_PART_EVENT } from "./sharing/shareKit";
import { CascadeMenu, MenuItem, MenuSeparator, MenuSub, type MenuAnchor } from "./CascadeMenu";
import { useArtifactActions } from "./useArtifactActions";

/**
 * An artifact's header in the side panel: its name with a menu (rename, duplicate,
 * copy link, download, versions, all artifacts, delete) and Share; the panel's own buttons go
 * after it (`children`). Viewing an older version shows a bar to restore it or go back.
 */
export function ArtifactPanelHeader({ artifactId, version, live, children }: { artifactId: string; version: number; /** Always the current version (the design editor, whose saves make new ones). */ live?: boolean; children?: ReactNode }) {
  const t = useTranslations().artifacts;
  const td = useTranslations().design;
  const { artifacts } = useArtifacts();
  const a = artifacts.find((x) => x.id === artifactId);
  const actions = useArtifactActions();
  const { mode } = useUserTheme();
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const [versions, setVersions] = useState<ArtifactVersion[]>([]);
  const now = useMinuteClock();
  const locale = getLanguage();
  const role = a ? shareRole(a) : null;
  const locks = useShareLocks(role ? artifactId : null);
  const syncError = useShareSyncError(role ? artifactId : null);

  useEffect(() => {
    if (!menu) return;
    let alive = true;
    void artifactVersions(artifactId).then((v) => {
      if (alive) setVersions([...v].reverse());
    }, () => {});
    return () => {
      alive = false;
    };
  }, [menu, artifactId]);

  if (!a) return <div className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2">{children}</div>;

  const mine = role === null || role === "owner";
  const meta = shareMetaOf(a);
  const show = (v: number) => setPanelVisual(artifactVisual(a, v));
  const old = !live && version !== a.version;
  const download = async () => {
    const slug = a.name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const path = await saveDialog({ defaultPath: `${slug || "artifact"}.html`, filters: [{ name: "HTML", extensions: ["html"] }] }).catch(() => null);
    if (path) await exportArtifact(a.id, path).then(() => actions.flash(t.exported), () => actions.flash(t.exportFailed));
  };

  return (
    <>
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          data-menu-trigger
          aria-expanded={!!menu}
          onClick={(e) => setMenu(menu ? null : { rect: e.currentTarget.getBoundingClientRect(), align: "start" })}
          className={cn("flex min-w-0 items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-[13px] font-medium text-text-100 hover:bg-bg-200", menu && "bg-bg-200")}
        >
          <ArtifactBadge type={a.type} size={18} mode={mode} />
          <span className="truncate">{a.name}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-400" />
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {isReadOnlyArtifact(a) && (
            <span className="mr-2 inline-flex h-5 items-center gap-1 rounded-[6px] bg-bg-200 px-1.5 text-[11.5px] text-text-300">
              <Eye className="h-3 w-3" />
              {t.readOnly}
            </span>
          )}
          {role && (
            <div className="mr-2">
              <PresenceStack artifactId={artifactId} />
            </div>
          )}
          <button type="button" onClick={() => void actions.run(a, mine ? "share" : "seeAccess")} className="mr-1 flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[13px] text-text-200 hover:bg-bg-200 hover:text-text-100">
            <Share className="h-4 w-4" />
            {t.share}
          </button>
          {children}
        </div>
      </div>
      {syncError.error && (
        <div role="alert" className="mx-3 mb-2 flex items-center gap-2 rounded-[8px] bg-red-500/10 px-3 py-1.5 text-[13px] text-red-500 dark:text-red-400">
          <span className="min-w-0 flex-1">{syncError.error}</span>
          <button type="button" aria-label={t.close} onClick={syncError.dismiss} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] hover:bg-red-500/10">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {meta?.deletedAt && (
        <div role="status" className="mx-3 mb-2 flex items-center gap-2 rounded-[8px] bg-bg-200 px-3 py-1.5 text-[13px] text-text-200">
          <Trash2 className="h-4 w-4 shrink-0 text-text-400" />
          <span className="min-w-0 flex-1 truncate">{t.deletedBy.replace("{owner}", personName(meta.owner, t.someone))}</span>
        </div>
      )}
      {old && (
        <div className="mx-3 mb-2 flex items-center gap-2 rounded-[8px] bg-bg-200 px-3 py-1.5 text-[13px] text-text-200">
          <History className="h-4 w-4 shrink-0 text-text-400" />
          <span className="min-w-0 flex-1 truncate">{t.viewingVersion.replace("{n}", String(version))}</span>
          <button type="button" onClick={() => show(a.version)} className="rounded-[6px] px-2 py-0.5 text-text-300 hover:bg-bg-300 hover:text-text-100">
            {t.backToCurrent}
          </button>
          {/* A viewer can look at older versions but not bring one back. */}
          {role !== "viewer" && !meta?.deletedAt && (
            <button
              type="button"
              onClick={() => void restoreArtifactVersion(a.id, version).then((next) => setPanelVisual(artifactVisual(next)))}
              className="rounded-[6px] bg-text-100 px-2 py-0.5 text-bg-0 hover:opacity-90"
            >
              {t.restore}
            </button>
          )}
        </div>
      )}
      {menu && (
        <CascadeMenu anchor={menu} width={240} onClose={() => setMenu(null)}>
          {mine && <MenuItem icon={Pencil} label={t.rename} onSelect={() => void actions.run(a, "rename")} />}
          {mine ? <MenuItem icon={Copy} label={t.duplicate} onSelect={() => void actions.run(a, "duplicate")} /> : <MenuItem icon={CopyPlus} label={t.duplicateAsMine} onSelect={() => void actions.run(a, "duplicateAsMine")} />}
          <MenuItem icon={Link} label={t.copyLink} onSelect={() => void actions.run(a, "copyLink")} />
          {mine ? <MenuItem icon={Share} label={t.shareEllipsis} onSelect={() => void actions.run(a, "share")} /> : <MenuItem icon={Users} label={t.seeAccess} onSelect={() => void actions.run(a, "seeAccess")} />}
          {role === "owner" && <MenuItem icon={Lock} label={t.locksN.replace("{n}", String(locks.length))} onSelect={() => void actions.run(a, "locks")} />}
          {/* A page's part is locked by picking it; a design locks its artboards from their menu. */}
          {mine && a.type !== "design" && <MenuItem icon={SquareDashedMousePointer} label={t.lockPart} onSelect={() => window.dispatchEvent(new CustomEvent<string>(LOCK_PART_EVENT, { detail: a.id }))} />}
          <MenuItem icon={Download} label={t.downloadHtml} onSelect={() => void download()} />
          {/* A design also exports its artboards from here, the editor asking which ones. */}
          {a.type === "design" &&
            (["png", "pdf", "project"] as const).map((format) => (
              <MenuItem
                key={format}
                label={format === "png" ? td.exportAsPngMenu : format === "pdf" ? td.exportAsPdfMenu : td.exportProject}
                onSelect={() => window.dispatchEvent(new CustomEvent<DesignExportRequest>(DESIGN_EXPORT_EVENT, { detail: { artifactId: a.id, format } }))}
              />
            ))}
          <MenuSub id="versions" icon={History} label={t.versions} value={String(a.version)} width={240}>
            <div className="max-h-72 overflow-y-auto custom-scrollbar">
              {versions.map((v) => (
                <MenuItem key={v.version} label={t.versionN.replace("{n}", String(v.version))} hint={v.version === a.version ? t.current : v.at ? relativeTime(v.at, locale, now) : undefined} checked={v.version === version} onSelect={() => show(v.version)} />
              ))}
            </div>
          </MenuSub>
          <MenuSeparator />
          <MenuItem icon={LayoutGrid} label={t.openArtifacts} onSelect={() => window.dispatchEvent(new Event(OPEN_ARTIFACTS_PAGE_EVENT))} />
          <MenuSeparator />
          {mine ? <MenuItem icon={Trash2} label={t.delete} danger onSelect={() => void actions.run(a, "delete")} /> : <MenuItem icon={LogOut} label={t.leave} danger onSelect={() => void actions.run(a, "leave")} />}
        </CascadeMenu>
      )}
      {actions.element}
    </>
  );
}
