import { useCallback, useEffect, useState } from "react";
import { PaneGroup, PaneRow, paneButtonClass } from "@/components/settings/settingsControls";
import { getLanguage, localizedError, useTranslations } from "@/lib/i18n";
import { useConfirm } from "@/lib/useConfirm";
import { freeSpace, storageUsage, type VideoStorageUsage } from "@/lib/video/videoStorage";
import { workspaceName } from "@/lib/workspace";
import { formatBytes } from "@/lib/worktreeCleanup";

/** Settings › Storage: what the open folder's videos take on disk, and deleting the media files
 *  none of them uses any more, after saying how much and asking. */
export function StorageSettingsPage({ workspace }: { workspace: string | null }) {
  const t = useTranslations().videoSettings;
  const lang = getLanguage();
  const size = (bytes: number) => formatBytes(bytes, lang);
  // What was read, and for which folder: another folder shows nothing until its own is read.
  const [shown, setShown] = useState<{ workspace: string; usage: VideoStorageUsage } | null>(null);
  const usage = shown && shown.workspace === workspace ? shown.usage : null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [confirm, confirmElement] = useConfirm();

  const failed = useCallback((e: unknown) => setError(t.storageError.replace("{error}", localizedError(e))), [t]);

  useEffect(() => {
    if (!workspace) return;
    let live = true;
    storageUsage(workspace).then(
      (got) => {
        if (!live) return;
        setShown({ workspace, usage: got });
        setError(null);
      },
      (e: unknown) => live && failed(e),
    );
    return () => {
      live = false;
    };
  }, [workspace, failed]);

  if (!workspace) {
    return <p className="text-[14px] leading-5 text-text-300">{t.noFolder}</p>;
  }

  const free = async () => {
    if (!usage?.unusedFiles) return;
    const ok = await confirm({
      title: t.freeConfirmTitle.replace("{n}", String(usage.unusedFiles)).replace("{size}", size(usage.unusedBytes)),
      message: t.freeConfirmMessage,
      confirmLabel: t.freeConfirm,
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setResult(null);
    try {
      const freed = await freeSpace(workspace);
      setResult(
        [t.freed.replace("{size}", size(freed.bytes)), freed.failed ? t.freeFailed.replace("{n}", String(freed.failed)) : ""].filter(Boolean).join(" "),
      );
      setShown({ workspace, usage: await storageUsage(workspace) });
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  const amount = (bytes: number | undefined) => <span className="text-[14px] tabular-nums text-text-300">{bytes === undefined ? "…" : size(bytes)}</span>;

  return (
    <>
      <PaneGroup title={t.inFolder.replace("{folder}", workspaceName(workspace))}>
        <PaneRow label={t.mediaFiles} desc={usage ? t.mediaFilesDesc.replace("{n}", String(usage.projects)) : undefined}>
          {amount(usage?.mediaBytes)}
        </PaneRow>
        <PaneRow label={t.history} desc={t.historyDesc}>{amount(usage?.historyBytes)}</PaneRow>
        <PaneRow label={t.cache} desc={t.cacheDesc}>{amount(usage?.cacheBytes)}</PaneRow>
      </PaneGroup>
      <PaneGroup title={t.freeSpace}>
        <PaneRow
          label={t.unused}
          desc={
            !usage
              ? undefined
              : usage.unusedFiles
                ? t.unusedDesc.replace("{n}", String(usage.unusedFiles)).replace("{size}", size(usage.unusedBytes))
                : t.unusedNone
          }
        >
          <button type="button" className={paneButtonClass} disabled={busy || !usage?.unusedFiles} onClick={() => void free()}>
            {t.freeSpace}
          </button>
        </PaneRow>
      </PaneGroup>
      {(result || error) && (
        <p role="status" className={error ? "text-[14px] leading-5 text-red-600 dark:text-red-400" : "text-[14px] leading-5 text-text-300"}>
          {error ?? result}
        </p>
      )}
      {confirmElement}
    </>
  );
}
