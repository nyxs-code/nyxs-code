import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bookmark, BookmarkPlus, Ellipsis, Loader2, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useVideoAgentActivity } from "@/lib/video/videoControl";
import type { VideoVersion } from "@/lib/video/videoHistory";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { RenameInput } from "../ProjectPicker";
import { sizeText } from "../templates/words";
import { ContextMenu } from "../timeline/TimelineMenus";
import { bringBack, closeVersions, lookAt, nameVersion, removeVersion, saveNamed, useVersions } from "./versionsStore";
import { capital, changesText, dayText, missingText, timeText, titleOf } from "./words";

const WIDTH = 356;
const EDGE = 8;

/** The video's versions, under the clock of the editor's header. */
export function VersionsPanel({ workspace, slug }: { workspace: string; slug: string }) {
  const t = useTranslations().videoPanel;
  const { at, list, error, busy } = useVersions();
  const ref = useRef<HTMLDivElement>(null);
  const [naming, setNaming] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [deleting, setDeleting] = useState<VideoVersion | null>(null);
  const agent = useVideoAgentActivity(workspace, slug);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !at) return;
    el.style.left = `${Math.max(EDGE, Math.min(at.x, window.innerWidth - el.offsetWidth - EDGE))}px`;
  }, [at]);

  useEffect(() => {
    ref.current?.focus();
    const down = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      // The clock closes it itself; a menu or a question of its own isn't outside.
      if (ref.current?.contains(target) || target.closest?.("[data-versions-toggle], [role=menu], [role=alertdialog]")) return;
      if (!document.querySelector("[role=alertdialog]")) closeVersions();
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, []);

  if (!at) return null;
  const versions = list?.versions ?? [];
  const row = "group flex min-h-[46px] items-center gap-2.5 rounded-[6px] px-2 py-1.5";
  const clock = "min-w-9 shrink-0 whitespace-nowrap text-[11.5px] tabular-nums text-text-400";
  const small = "h-[22px] shrink-0 bg-bg-300 px-2 text-[12px] hover:bg-bg-300/70";

  return createPortal(
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-label={t.verTitle}
      data-mod-menu
      data-webview-hole
      onKeyDown={(e) => {
        // Keys here aren't the editor's.
        e.stopPropagation();
        if (e.key === "Escape") closeVersions();
      }}
      className="fixed z-[60] flex flex-col rounded-[8px] border border-bg-300 bg-bg-100 shadow-lg outline-none"
      style={{ left: at.x, top: at.y, width: `min(${WIDTH}px, calc(100vw - ${EDGE * 2}px))`, maxHeight: `min(560px, calc(100vh - ${at.y + EDGE}px))` }}
    >
      <div className="flex h-11 shrink-0 items-center pl-3.5 pr-2">
        <span className="text-[13.5px] font-semibold text-text-100">{t.verTitle}</span>
        <Button variant="secondary" className="ml-auto h-7 text-[12.5px]" disabled={naming} onClick={() => setNaming(true)}>
          <BookmarkPlus className="h-3.5 w-3.5 text-text-300" />
          {t.verSaveNow}
        </Button>
      </div>
      {naming && <NameField onDone={(name) => { setNaming(false); if (name) void saveNamed(name); }} />}
      {error && <p role="alert" className="mx-3.5 mb-2 break-words rounded-[6px] bg-red-500/10 px-2.5 py-1.5 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5 custom-scrollbar">
        {!list && !error ? (
          <Loader2 className="mx-auto my-6 h-4 w-4 animate-spin text-text-400" />
        ) : versions.length === 0 ? (
          <p className="px-2 py-4 text-[12px] leading-relaxed text-text-400">{t.verNone}</p>
        ) : (
          <>
            <DayLabel text={dayText(now, now)} />
            <div className={row}>
              <span className={clock}>{timeText(now)}</span>
              <span className="min-w-0 flex-1 text-[12.5px] leading-[1.35] text-text-100">
                {t.verNow}
                <small className="block text-[11px] text-text-400">{t.verNowHint}</small>
              </span>
            </div>
            {versions.map((v, i) => {
              const day = dayText(v.at, now);
              const before = i === 0 ? dayText(now, now) : dayText(versions[i - 1].at, now);
              const working = busy?.id === v.id;
              const waiting = working && busy?.restoring && !!agent;
              const active = working || menu?.id === v.id;
              return (
                <div key={v.id}>
                  {day !== before && <DayLabel text={day} />}
                  <div
                    className={cn(row, active ? "bg-bg-200" : "hover:bg-bg-200 focus-within:bg-bg-200")}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({ id: v.id, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <span className={clock}>{timeText(v.at)}</span>
                    {renaming === v.id ? (
                      <RenameInput
                        initial={v.name ?? ""}
                        label={t.verName}
                        className="min-w-0 flex-1"
                        onCancel={() => setRenaming(null)}
                        onCommit={(name) => {
                          setRenaming(null);
                          if (name.trim() && name.trim() !== v.name) void nameVersion(v.id, name.trim());
                        }}
                      />
                    ) : (
                      <span className="min-w-0 flex-1 text-[12.5px] leading-[1.35] text-text-100">
                        <span className="flex min-w-0 gap-[5px]">
                          {v.reason === "named" && <Bookmark className="mt-[2.5px] h-3 w-3 shrink-0 text-accent" />}
                          <span className="line-clamp-2 min-w-0 break-words">{titleOf(v, t)}</span>
                        </span>
                        <span className="flex items-center gap-2">
                          <small className={cn("min-w-0 flex-1 truncate text-[11px]", v.missing.length > 0 && !waiting ? "text-warning" : "text-text-400")}>
                            {waiting ? t.verWaiting : v.missing.length > 0 ? missingText(v.missing, t) : v.reason === "named" ? t.verYours : changesText(v.changes, t)}
                          </small>
                          {working ? (
                            <Loader2 className="mr-1 h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                          ) : (
                            // Beside the small line, never the name, which is what tells one from another; and taller than
                            // their line without making it so (-my), or the list would jump under the pointer.
                            <span className={cn("-my-1.5 shrink-0 items-center gap-1", active ? "flex" : "sr-only group-focus-within:not-sr-only group-focus-within:-my-1.5 group-focus-within:flex group-hover:not-sr-only group-hover:-my-1.5 group-hover:flex")}>
                              <Button variant="secondary" className={small} disabled={!!busy} onClick={() => void lookAt(v)}>{t.verSee}</Button>
                              <Button variant="secondary" className={small} disabled={!!busy} onClick={() => void bringBack(v)}>{t.verRestore}</Button>
                              <button
                                type="button"
                                aria-label={t.verOptions}
                                aria-haspopup="menu"
                                aria-expanded={menu?.id === v.id}
                                onClick={(e) => {
                                  const r = e.currentTarget.getBoundingClientRect();
                                  setMenu({ id: v.id, x: r.right - 200, y: r.bottom + 4 });
                                }}
                                className="flex h-[22px] w-6 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-300 hover:text-text-100"
                              >
                                <Ellipsis className="h-4 w-4" />
                              </button>
                            </span>
                          )}
                        </span>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
      {list && versions.length > 0 && (
        <p className="shrink-0 border-t border-bg-300/50 px-3.5 py-2 text-[11.5px] text-text-400">
          {(versions.length === 1 ? t.verFootOne : t.verFoot).replace("{n}", String(versions.length)).replace("{size}", sizeText(list.bytes))}
        </p>
      )}
      {menu && <VersionMenu version={versions.find((v) => v.id === menu.id)} at={menu} onClose={() => setMenu(null)} onRename={setRenaming} onDelete={setDeleting} />}
      {deleting && (
        <ConfirmDialog
          title={t.verDeleteTitle}
          message={t.verDeleteMessage.replace("{name}", `${titleOf(deleting, t)}, ${timeText(deleting.at)}`)}
          confirmLabel={t.deleteProject}
          cancelLabel={t.cancel}
          danger
          focusCancel
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            void removeVersion(deleting.id);
            setDeleting(null);
          }}
        />
      )}
    </div>,
    document.body,
  );
}

function VersionMenu({ version, at, onClose, onRename, onDelete }: { version?: VideoVersion; at: { x: number; y: number }; onClose: () => void; onRename: (id: string) => void; onDelete: (v: VideoVersion) => void }) {
  const t = useTranslations().videoPanel;
  if (!version) return null;
  return createPortal(
    <ContextMenu
      x={at.x}
      y={at.y}
      onClose={onClose}
      items={[
        { label: version.reason === "named" ? t.renameProject : t.verGiveName, icon: Pencil, onSelect: () => onRename(version.id) },
        null,
        { label: t.deleteProject, icon: Trash2, danger: true, onSelect: () => onDelete(version) },
      ]}
    />,
    document.body,
  );
}

const DayLabel = ({ text }: { text: string }) => <div className="px-2 pb-0.5 pt-2 text-[11.5px] font-medium text-text-400">{capital(text)}</div>;

function NameField({ onDone }: { onDone: (name: string | null) => void }) {
  const t = useTranslations().videoPanel;
  const [name, setName] = useState("");
  return (
    <form
      className="px-3.5 pb-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onDone(name.trim());
      }}
    >
      <div className="flex gap-1.5">
        <input
          autoFocus
          value={name}
          maxLength={80}
          aria-label={t.verName}
          placeholder={t.verNameHint}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            onDone(null);
          }}
          className="h-[30px] min-w-0 flex-1 rounded-[6px] border border-accent bg-bg-0 px-2.5 text-[12.5px] text-text-100 outline-none placeholder:text-text-500"
        />
        <Button type="submit" variant="primary" className="h-[30px]" disabled={!name.trim()}>{t.verSave}</Button>
      </div>
      <p className="mt-1 text-[11px] text-text-400">{t.verGiveNameHint}</p>
    </form>
  );
}
