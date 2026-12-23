import { Loader2 } from "lucide-react";
import { GithubMark } from "@/components/customize/logos";
import { useGithubConnect } from "@/components/projects/useGithubConnect";
import { useTranslations } from "@/lib/i18n";
import { MENU_ROW } from "./folderMenu";

/** A menu's "Connect GitHub" row: it waits for the browser and says what went wrong. */
export function GithubConnectRow({ iconClass }: { iconClass: string }) {
    const t = useTranslations().github;
    const { waiting, error, connect } = useGithubConnect();
    return (
        <>
            <button type="button" role="menuitem" onClick={() => void connect()} className={MENU_ROW}>
                <GithubMark className={`${iconClass} shrink-0 text-text-400`} />
                <span className="flex-1 text-[13px] leading-5 text-text-100">{waiting ? t.waiting : t.connect}</span>
                {waiting && <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-text-400" />}
            </button>
            {error && <p role="alert" className="px-2 py-0.5 text-[12px] text-danger">{error}</p>}
        </>
    );
}
