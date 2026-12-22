import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@/lib/ipc";
import type { Written } from "@/tools/context";
import { tokenize, langFromPath, type Token } from "@/lib/highlight";
import { localizedError, useTranslations } from "@/lib/i18n";
import { indentLines, indentUnit, toLines } from "@/lib/fileEditing";
import { autoSaveFiles } from "@/lib/featureSettings";
import { subscribeSettings } from "@/lib/settingsRuntime";
import { fileActivity } from "@/lib/fileActivity";
import { noteUserAction } from "@/lib/remote";
import { CODE_TEXT } from "@/lib/appearance";
import { placeDiffComments, sendDiffReview, startDiffComment, useDiffComments, type DiffComment } from "@/lib/diffComments";
import { FileLooseComments, ReviewBar } from "@/components/diff/DiffComments";
import { LineNotes } from "./LineNotes";

const LINE = `leading-[1.54] font-mono ${CODE_TEXT}`;
const AUTO_SAVE_MS = 800;
const CHANGED_ON_DISK = /changed on disk/i;

type Status = { kind: "idle" } | { kind: "saving" } | { kind: "conflict" } | { kind: "error"; message: string };

const sameTokens = (a: Token[], b: Token[]) => a.length === b.length && a.every((t, i) => t.text === b[i].text && t.cls === b[i].cls);

/** One row of the highlighted code under the text box. Memoized by what it shows: a keystroke
 *  tokenizes the file again, and only the rows whose tokens changed are drawn again. */
const CodeLine = memo(
  function CodeLine({ n, tokens, hovered, notes, workspace, onComment }: {
    n: number;
    tokens: Token[];
    hovered: boolean;
    notes: DiffComment[] | undefined;
    workspace: string | null;
    onComment: (n: number) => void;
  }) {
    return (
      <div className="group/line relative">
        <span aria-hidden className="absolute right-full w-12 select-none pr-4 text-right tabular-nums text-text-500">{n}</span>
        {workspace && <LineNotes workspace={workspace} notes={notes} hovered={hovered} onAdd={() => onComment(n)} />}
        <span aria-hidden>{tokens.length === 0 ? " " : tokens.map((tok, j) => <span key={j} className={tok.cls}>{tok.text}</span>)}</span>
      </div>
    );
  },
  (a, b) =>
    a.n === b.n && a.hovered === b.hovered && a.notes === b.notes && a.workspace === b.workspace && a.onComment === b.onComment && sameTokens(a.tokens, b.tokens),
);

/** The row at `y`, from the top of the code. Rows are in order and as tall as their text wraps. */
function rowAt(rows: HTMLCollection, y: number): number {
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((rows[mid] as HTMLElement).offsetTop <= y) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** What the Files panel needs to ask before leaving the file: changes that would be lost (auto
 *  save off), and a save that says whether it landed. */
export interface LeaveGuard {
  unsaved: boolean;
  save: () => Promise<boolean>;
}

/** A file in the Files panel, editable: a transparent text
 *  box over the highlighted code. Saves on its own after a pause (or with Save, when auto save is
 *  off in Settings), and never overwrites a change made on disk meanwhile without asking. */
export function FileEditor({ path, rel, workspace = null, diskText, diskMtime, readOnly, onLeaveGuard }: {
  path: string;
  /** Its path in the project, as its comments name it. */
  rel?: string;
  /** The project its line comments go with; without one, lines can't be commented. */
  workspace?: string | null;
  diskText: string;
  diskMtime: number | null;
  readOnly: boolean;
  /** Gets the editor's guard while it's mounted, and `null` when it goes. */
  onLeaveGuard?: (guard: LeaveGuard | null) => void;
}) {
  const t = useTranslations().fileEditor;
  const [text, setText] = useState(diskText);
  const [saved, setSaved] = useState(diskText);
  const [mtime, setMtime] = useState(diskMtime);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [seenDisk, setSeenDisk] = useState({ text: diskText, mtime: diskMtime });
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dirty = text !== saved;
  // Subscribed, not read during render: the React Compiler would keep the first value.
  const autoSave = useSyncExternalStore(subscribeSettings, autoSaveFiles);

  // The file changed on disk (the agent, another editor): taken in when nothing is unsaved,
  // otherwise the user chooses.
  if (seenDisk.text !== diskText || seenDisk.mtime !== diskMtime) {
    setSeenDisk({ text: diskText, mtime: diskMtime });
    if (!dirty) {
      setText(diskText);
      setSaved(diskText);
      setMtime(diskMtime);
    } else if (diskMtime !== mtime && diskText !== saved) {
      setStatus({ kind: "conflict" });
    }
  }

  // The mtime the next save expects, set as soon as a save lands: a save still on its way when
  // the editor closes finishes after the last render.
  const mtimeRef = useRef(diskMtime);
  useEffect(() => { mtimeRef.current = mtime; }, [mtime]);
  // Saves run one after another, each against the file the one before left; otherwise a save made
  // while another is on its way takes that one for a change on disk.
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());

  /** Resolves to whether the file was written. */
  const save = (force = false): Promise<boolean> => {
    if (readOnly) return Promise.resolve(false);
    const content = text;
    // Also the auto save: it only runs after the user typed.
    noteUserAction(path);
    setStatus({ kind: "saving" });
    const write = async () => {
      const { mtime: next } = await invoke<Written>("agent_write_file", { path, content, expectedMtime: force ? null : mtimeRef.current });
      // So "Revertir" never takes this save for what an agent's command did meanwhile.
      fileActivity.wrote("user", path);
      setSaved(content);
      mtimeRef.current = next;
      setMtime(next);
      setStatus({ kind: "idle" });
      return true;
    };
    // A promise's catch, not try/catch: the React Compiler can't compile conditionals inside one.
    const run = queueRef.current.then(() =>
      write().catch((e: unknown) => {
        const message = localizedError(e);
        setStatus(CHANGED_ON_DISK.test(message) ? { kind: "conflict" } : { kind: "error", message });
        return false;
      }),
    );
    queueRef.current = run;
    return run;
  };
  const canAutoSave = autoSave && dirty && !readOnly && status.kind !== "conflict";
  const latest = useRef({ save, canAutoSave });
  useEffect(() => { latest.current = { save, canAutoSave }; });

  useEffect(() => {
    if (!canAutoSave) return;
    const timer = setTimeout(() => void latest.current.save(), AUTO_SAVE_MS);
    return () => clearTimeout(timer);
  }, [text, canAutoSave]);

  // Opening another file or closing the panel unmounts the editor before the pause is over:
  // what was typed last is saved then, as the auto save would have.
  useEffect(() => {
    const live = latest;
    return () => {
      if (live.current.canAutoSave) void live.current.save();
    };
  }, []);

  // With auto save off, changes the user hasn't saved are theirs to keep or drop before leaving.
  const unsaved = !autoSave && dirty && !readOnly;
  useEffect(() => {
    if (!onLeaveGuard) return;
    onLeaveGuard({ unsaved, save: () => latest.current.save() });
    return () => onLeaveGuard(null);
  }, [onLeaveGuard, unsaved]);

  const discard = async () => {
    const fresh = await invoke<string | null>("agent_read_text", { path }).catch(() => null);
    const next = (fresh ?? saved).replace(/\r\n?/g, "\n");
    setText(next);
    setSaved(next);
    setMtime(await invoke<number | null>("agent_file_mtime", { path }).catch(() => null));
    setStatus({ kind: "idle" });
  };

  // Highlighted a step behind the typing: a keystroke in a long file shows at once, and the
  // colours follow when React has time.
  const shownText = useDeferredValue(text);
  const lines = useMemo(() => toLines(tokenize(shownText, langFromPath(path))), [shownText, path]);

  // Comments on lines, the same ones as in Changes: written here they are sent together with those.
  const commentable = rel && workspace ? workspace : null;
  const tComments = useTranslations().diffComments;
  const allNotes = useDiffComments(commentable);
  const notesByLine = useMemo(() => {
    const out = new Map<number, DiffComment[]>();
    for (const c of allNotes) if (c.path === rel && c.side === "new" && c.line !== null) out.set(c.line, [...(out.get(c.line) ?? []), c]);
    return out;
  }, [allNotes, rel]);
  const [hovered, setHovered] = useState<number | null>(null);
  const textRef = useRef(text);
  useEffect(() => { textRef.current = text; }, [text]);
  const comment = useCallback(
    (n: number) => {
      if (commentable && rel) startDiffComment(commentable, { path: rel, side: "new", line: n, code: textRef.current.split("\n")[n - 1] ?? "", onFile: true });
    },
    [commentable, rel],
  );
  // The lines moved, here or on disk: the comments go with them.
  useEffect(() => {
    if (commentable) void placeDiffComments(commentable);
  }, [commentable, diskText, saved]);

  // The text box is as tall as the file and the panel scrolls, so the panel follows the caret.
  const scrollRef = useRef<HTMLDivElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const followCaret = () => {
    const el = areaRef.current;
    const box = scrollRef.current;
    if (!el || !box) return;
    const line = el.value.slice(0, el.selectionStart).split("\n").length - 1;
    // A wrapped line is taller than 20px, so the caret's row is measured, not counted.
    const row = preRef.current?.children[line] as HTMLElement | undefined;
    const top = row?.offsetTop ?? line * 20;
    const bottom = top + Math.min(row?.offsetHeight ?? 20, box.clientHeight - 8) + 8;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  };
  const unit = useMemo(() => indentUnit(saved), [saved]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
      return;
    }
    // As in Changes: every comment goes to the agent.
    if (commentable && e.key === "Enter" && (e.ctrlKey || e.metaKey) && sendDiffReview(commentable, tComments)) {
      e.preventDefault();
      return;
    }
    if (readOnly || e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const el = e.currentTarget;
    const { selectionStart: start, selectionEnd: end } = el;
    let next: { text: string; start: number; end: number };
    if (start === end && !e.shiftKey) {
      next = { text: text.slice(0, start) + unit + text.slice(end), start: start + unit.length, end: start + unit.length };
    } else {
      next = indentLines(text, start, end, unit, e.shiftKey);
    }
    setText(next.text);
    requestAnimationFrame(() => {
      el.selectionStart = next.start;
      el.selectionEnd = next.end;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {(status.kind === "conflict" || status.kind === "error" || (!autoSave && dirty)) && (
        <div className="flex shrink-0 items-center gap-2 border-b border-bg-300 bg-bg-100 px-4 py-1.5 text-[12.5px]">
          <span className={status.kind === "error" ? "min-w-0 flex-1 truncate text-red-500" : "min-w-0 flex-1 truncate text-text-200"}>
            {status.kind === "conflict" ? t.conflict : status.kind === "error" ? status.message : t.unsaved}
          </span>
          {status.kind === "conflict" ? (
            <>
              <button type="button" onClick={() => void discard()} className="px-2.5 py-0.5 rounded-[6px] border border-bg-300 bg-bg-0 text-text-200 hover:bg-bg-200">{t.discard}</button>
              <button type="button" onClick={() => void save(true)} className="px-2.5 py-0.5 rounded-[6px] bg-text-100 font-medium text-bg-0 hover:opacity-90">{t.overwrite}</button>
            </>
          ) : status.kind !== "error" ? (
            <>
              <button type="button" onClick={() => setText(saved)} className="px-2.5 py-0.5 rounded-[6px] border border-bg-300 bg-bg-0 text-text-200 hover:bg-bg-200">{t.cancel}</button>
              <button type="button" onClick={() => void save()} className="px-2.5 py-0.5 rounded-[6px] bg-text-100 font-medium text-bg-0 hover:opacity-90">{t.save}</button>
            </>
          ) : null}
        </div>
      )}
      {commentable && <ReviewBar workspace={commentable} />}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden custom-scrollbar">
        {commentable && rel && (
          <FileLooseComments workspace={commentable} path={rel} isDrawn={(side, line) => side === "old" || line <= lines.length} />
        )}
        <div
          className="pb-4 pl-12"
          onMouseMove={(e) => {
            const rows = preRef.current?.children;
            if (!commentable || !rows?.length) return;
            const n = rowAt(rows, e.clientY - preRef.current!.getBoundingClientRect().top) + 1;
            if (n !== hovered) setHovered(n);
          }}
          onMouseLeave={() => setHovered(null)}
        >
          <div className="relative">
            {/* Long lines wrap, like the chat, so there is no sideways scroll. The text box wraps
                the same way over it, and each number sits beside its row, however tall it gets. */}
            <pre ref={preRef} className={`m-0 whitespace-pre-wrap break-words pr-6 ${LINE}`}>
              {lines.map((line, i) => (
                <CodeLine key={i} n={i + 1} tokens={line} hovered={hovered === i + 1} notes={notesByLine.get(i + 1)} workspace={commentable} onComment={comment} />
              ))}
            </pre>
            <textarea
              ref={areaRef}
              value={text}
              onChange={(e) => { setText(e.target.value); requestAnimationFrame(followCaret); }}
              onKeyDown={onKeyDown}
              onKeyUp={followCaret}
              onClick={followCaret}
              readOnly={readOnly}
              spellCheck={false}
              wrap="soft"
              aria-label={path}
              className={`absolute inset-0 h-full w-full resize-none overflow-hidden whitespace-pre-wrap break-words border-0 bg-transparent p-0 pr-6 text-transparent outline-none selection:bg-accent/25 ${LINE} ${readOnly ? "cursor-default" : ""}`}
              style={{ caretColor: "var(--text-100)" }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
