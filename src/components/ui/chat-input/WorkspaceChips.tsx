import React, { useState } from "react";
import { Cloud, Server } from "lucide-react";
import type { CloudPlace } from "@/lib/cloud/cloudPlace";
import { useTranslations } from "@/lib/i18n";
import { CLOUD_HOST, machineLabel, remoteHostOf } from "@/lib/remote";
import { MachineSelector } from "./MachineSelector";
import { RemoteFolderDialog } from "./RemoteFolderDialog";
import { WorkspaceSelector } from "./WorkspaceSelector";
import { WorktreeToggle } from "./WorktreeToggle";

/** The composer's "where": the machine (this computer or one over SSH), its folder and the
 *  worktree switch. The folder list shows the chosen machine's folders, and "Choose folder"
 *  opens that machine's picker. */
export const WorkspaceChips: React.FC<{
    workspace?: string | null;
    recentWorkspaces: string[];
    onSelect?: (path: string) => void;
    onClose?: (path: string) => void;
    onPick?: () => void;
    cloud?: CloudPlace;
}> = ({ workspace, recentWorkspaces, onSelect, onClose, onPick, cloud }) => {
    const [picker, setPicker] = useState<{ host: string; start: string | null } | null>(null);
    const host = remoteHostOf(workspace);
    const sameMachine = recentWorkspaces.filter((p) => remoteHostOf(p) === host);
    return (
        <>
            <MachineSelector
                workspace={workspace}
                recentWorkspaces={recentWorkspaces}
                onSelect={onSelect}
                onPickLocal={onPick}
                onPickRemote={(h, start) => setPicker({ host: h, start: start ?? null })}
                cloud={cloud}
            />
            <WorkspaceSelector
                workspace={workspace}
                recentWorkspaces={sameMachine}
                onSelect={onSelect}
                onClose={onClose}
                onPick={host ? () => setPicker({ host, start: workspace ?? null }) : onPick}
            />
            {/* In the cloud each session always works in a branch of its own. */}
            {!host && !cloud?.chosen && <WorktreeToggle workspace={workspace} />}
            {picker && (
                <RemoteFolderDialog
                    host={picker.host}
                    start={picker.start}
                    onClose={() => setPicker(null)}
                    onOpen={(uri) => onSelect?.(uri)}
                />
            )}
        </>
    );
};

/** Once a session has started its folder is fixed; a remote one still says which machine it
 *  works on, since that isn't this computer. */
export const LockedMachineChip: React.FC<{ workspace?: string | null }> = ({ workspace }) => {
    const t = useTranslations().cloudSessions;
    const host = remoteHostOf(workspace);
    if (!host) return null;
    const Icon = host === CLOUD_HOST ? Cloud : Server;
    return (
        <span data-fold-box className="inline-flex items-center gap-1.5 h-6 px-1.5 max-w-[180px] text-[12px] text-text-300 shrink-0">
            <Icon className="w-3.5 h-3.5 shrink-0" />
            <span data-fold="machine" className="truncate">{host === CLOUD_HOST ? t.name : machineLabel(host)}</span>
        </span>
    );
};
