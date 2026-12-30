import React from "react";
import { X } from "lucide-react";

/** Something the user added to the session besides what it works in (a folder, a repository), beside
 *  that one's chip; its × takes it away. */
export const AddedChip: React.FC<{
    icon: React.ComponentType<{ className?: string }>;
    iconClass?: string;
    name: string;
    /** Missing for one that can't be taken away any more. */
    onRemove?: () => void;
    removeLabel?: string;
}> = ({ icon: Icon, iconClass = "", name, onRemove, removeLabel }) => (
    <span data-fold-box className={`group inline-flex items-center gap-1.5 max-w-[160px] h-6 pl-1.5 rounded-[5px] text-[12px] text-text-300 transition-colors ${onRemove ? "pr-1 hover:text-text-100 hover:bg-bg-200" : "pr-1.5"}`}>
        <Icon className={`w-3.5 h-3.5 shrink-0 ${iconClass}`} />
        <span data-fold="added" className="truncate">{name}</span>
        {onRemove && (
            <button
                type="button"
                onClick={onRemove}
                aria-label={removeLabel}
                className="shrink-0 p-0.5 rounded-[4px] text-text-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-text-100 hover:bg-bg-300 transition-all"
            >
                <X className="w-3 h-3" />
            </button>
        )}
    </span>
);
