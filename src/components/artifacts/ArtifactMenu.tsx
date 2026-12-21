import { useState } from "react";
import { Box, Copy, CopyPlus, CornerUpRight, Folder, FolderPlus, Link, Lock, LogOut, Pencil, Pin, PinOff, Share, Trash2, Users } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { letterKeys } from "@/components/projects/projectMenuKit";
import { useArtifacts } from "@/lib/artifacts/artifactStore";
import { useProjectHubs } from "@/lib/projects/projectStore";
import type { Artifact } from "@/lib/artifacts/types";
import { shareRole, useShareLocks } from "@/lib/artifacts/sharing";
import { CascadeMenu, MenuItem, MenuSearch, MenuSeparator, MenuSub, type MenuAnchor } from "./CascadeMenu";
import { ARTIFACT_KEYS, type ArtifactActions } from "./useArtifactActions";

/** An artifact's menu: Pin to sidebar (P), Rename (R), Duplicate, Copy link (C),
 *  Share…, Locks (n), Move to › Folder / Project, Delete. Opened from its "···" or a right click.
 *  Someone else's shared artifact has no Rename or Delete: Duplicate as mine, See who has access
 *  and Leave artifact instead. */
export function ArtifactMenu({ artifact, anchor, actions, onClose }: { artifact: Artifact; anchor: MenuAnchor; actions: ArtifactActions; onClose: () => void }) {
  const t = useTranslations().artifacts;
  const role = shareRole(artifact);
  const mine = role === null || role === "owner";
  const locks = useShareLocks(role ? artifact.id : null);
  const run = (a: Parameters<ArtifactActions["run"]>[1]) => {
    onClose();
    void actions.run(artifact, a);
  };
  return (
    <CascadeMenu anchor={anchor} width={236} onClose={onClose} label={t.moreOptions.replace("{name}", artifact.name)} onKey={letterKeys(mine ? ARTIFACT_KEYS : { pin: ARTIFACT_KEYS.pin, copyLink: ARTIFACT_KEYS.copyLink }, run)}>
      <MenuItem icon={artifact.pinned ? PinOff : Pin} label={artifact.pinned ? t.unpinFromSidebar : t.pinToSidebar} hint={ARTIFACT_KEYS.pin} onSelect={() => run("pin")} />
      {mine && <MenuItem icon={Pencil} label={t.rename} hint={ARTIFACT_KEYS.rename} onSelect={() => run("rename")} />}
      {mine ? <MenuItem icon={Copy} label={t.duplicate} onSelect={() => run("duplicate")} /> : <MenuItem icon={CopyPlus} label={t.duplicateAsMine} onSelect={() => run("duplicateAsMine")} />}
      <MenuItem icon={Link} label={t.copyLink} hint={ARTIFACT_KEYS.copyLink} onSelect={() => run("copyLink")} />
      {mine ? <MenuItem icon={Share} label={t.shareEllipsis} onSelect={() => run("share")} /> : <MenuItem icon={Users} label={t.seeAccess} onSelect={() => run("seeAccess")} />}
      {role === "owner" && <MenuItem icon={Lock} label={t.locksN.replace("{n}", String(locks.length))} onSelect={() => run("locks")} />}
      <MenuSub id="move" icon={CornerUpRight} label={t.moveTo} width={168}>
        <MenuSub id="folder" icon={Folder} label={t.folder} width={260}>
          <FolderPicker artifact={artifact} actions={actions} onClose={onClose} />
        </MenuSub>
        <MenuSub id="project" icon={Box} label={t.project} width={240}>
          <ProjectPicker artifact={artifact} actions={actions} />
        </MenuSub>
      </MenuSub>
      <MenuSeparator />
      {mine ? <MenuItem icon={Trash2} label={t.delete} danger onSelect={() => run("delete")} /> : <MenuItem icon={LogOut} label={t.leave} danger onSelect={() => run("leave")} />}
    </CascadeMenu>
  );
}

/** Move to › Folder: a search that also names a new folder, No folder, the folders, New folder. */
function FolderPicker({ artifact, actions, onClose }: { artifact: Artifact; actions: ArtifactActions; onClose: () => void }) {
  const t = useTranslations().artifacts;
  const { folders } = useArtifacts();
  const [q, setQ] = useState("");
  const query = q.trim();
  const shown = folders.filter((f) => f.name.toLowerCase().includes(query.toLowerCase()));
  const exact = folders.some((f) => f.name.toLowerCase() === query.toLowerCase());
  const create = () => {
    onClose();
    actions.newFolder(artifact.id, query);
  };
  // Enter moves it to the folder typed, or makes that folder.
  const enter = () => {
    if (!query) return;
    const match = folders.find((f) => f.name.toLowerCase() === query.toLowerCase());
    if (!match) return create();
    onClose();
    void actions.moveToFolder(artifact, match.id);
  };
  return (
    <>
      <MenuSearch value={q} onChange={setQ} placeholder={t.folderSearch} onEnter={enter} />
      <MenuItem label={t.noFolder} checked={!artifact.folderId} onSelect={() => void actions.moveToFolder(artifact, null)}>
        {t.noFolderHint}
      </MenuItem>
      {folders.length === 0 && !query && <p className="px-2 py-1.5 text-[12px] text-text-400">{t.noFolders}</p>}
      {shown.map((f) => (
        <MenuItem key={f.id} icon={Folder} label={f.name} checked={artifact.folderId === f.id} onSelect={() => void actions.moveToFolder(artifact, f.id)} />
      ))}
      <MenuSeparator />
      <MenuItem icon={FolderPlus} label={query && !exact ? t.createFolderNamed.replace("{name}", query) : t.newFolderTitle} onSelect={create} />
    </>
  );
}

/** Move to › Project: a search and the user's projects. */
function ProjectPicker({ artifact, actions }: { artifact: Artifact; actions: ArtifactActions }) {
  const t = useTranslations().artifacts;
  const { projects } = useProjectHubs();
  const [q, setQ] = useState("");
  const live = projects.filter((p) => !p.archivedAt);
  const shown = live.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <MenuSearch value={q} onChange={setQ} placeholder={t.projectSearch} />
      {artifact.projectId && (
        <MenuItem label={t.noProject} onSelect={() => void actions.moveToProject(artifact, null)}>
          {t.noProjectHint}
        </MenuItem>
      )}
      {live.length === 0 && <p className="px-2 py-1.5 text-[12px] text-text-400">{t.noProjects}</p>}
      {shown.map((p) => (
        <MenuItem key={p.id} label={p.name} checked={artifact.projectId === p.id} onSelect={() => void actions.moveToProject(artifact, p.id)} />
      ))}
    </>
  );
}
