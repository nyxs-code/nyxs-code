import React from "react";
import { FolderPlus } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { removeSessionFolder, useSessionFolders } from "@/lib/sessionFolders";
import { AddedChip } from "./AddedChip";

const nameOf = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** The folders added to the session with the + menu's "Add folder", beside the folder chip. */
export const SessionFolderChips: React.FC<{ sessionKey: string }> = ({ sessionKey }) => {
    const t = useTranslations().chatInput;
    return (
        <>
            {useSessionFolders(sessionKey).map((f) => (
                <AddedChip key={f} icon={FolderPlus} name={nameOf(f)} removeLabel={t.removeFolder.replace("{name}", nameOf(f))} onRemove={() => removeSessionFolder(sessionKey, f)} />
            ))}
        </>
    );
};
