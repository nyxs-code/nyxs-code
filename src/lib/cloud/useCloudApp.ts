import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Chat } from "@/lib/chatStore";
import { originUrls } from "@/lib/gitRemotes";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { notifyQuestion, notifyTurnDone, notifyTurnError } from "@/lib/notify";
import { isRemotePath } from "@/lib/remote";
import { setUnread } from "@/lib/sessionMarks";
import type { SessionSummary } from "@/lib/sessionStorage";
import { useStableSet } from "@/lib/stableProps";
import { cloudSessions, useCloudList, useCloudSessionsStart } from "./cloudAccount";
import { cloudChatOf, cloudStubOf, cloudSummaryOf } from "./cloudChat";
import type { CloudList, CloudOpenSession } from "./cloudSessions";
import type { CloudSessionRow } from "./cloudSessionsApi";
import { brokenText } from "./cloudTexts";
import { deviceName } from "./deviceName";
import { repoKey } from "./repoKey";

// The sessions in the cloud, for App: the open one as a chat to look at, and all of them for
// Recents. What is being written goes to their pane alone (cloudPane.ts).

/** What App looks at of the open session: not its words, or it would be drawn with each one. */
function shellKey(s: CloudOpenSession | null): string {
  if (!s) return "";
  const { view, row } = s;
  return JSON.stringify([s.id, row?.title, view.messages.length, s.working, view.model, view.permissionMode, view.effort, view.worktree, view.repos, view.plan]);
}

function useCloudShell(id: string | null): { chat: Chat; working: boolean } | null {
  const sessions = cloudSessions();
  // Open for as long as it is on screen, also while its pane is being drawn.
  useEffect(() => (id ? sessions.watch(id) : undefined), [sessions, id]);
  const key = useSyncExternalStore(
    (fn) => (id ? sessions.subscribe(id, fn) : () => {}),
    () => shellKey(id ? sessions.getSession(id) : null),
  );
  return useMemo(() => {
    if (!id) return null;
    const open = sessions.getSession(id);
    if (open) return { chat: cloudChatOf(open), working: open.working };
    return { chat: cloudStubOf(id, sessions.getList().rows.find((r) => r.id === id)), working: false };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by what App looks at
  }, [sessions, id, key]);
}

/** A `repoKey` with a host and an owner: not a path, nor a shorthand. */
const HOSTED = /^[\w-]+(?:\.[\w-]+)+\/.+\/./;

/** This PC's folder of each repository, to list its cloud sessions under it. Read once each. */
function useRepoFolders(workspaces: string[], needed: boolean): ReadonlyMap<string, string> {
  const [folders, setFolders] = useState<ReadonlyMap<string, string>>(new Map());
  const asked = useRef(new Set<string>());
  const list = workspaces.filter((w) => !isRemotePath(w)).join("\n");
  useEffect(() => {
    if (!needed || !list) return;
    const fresh = list.split("\n").filter((w) => !asked.current.has(w));
    for (const workspace of fresh) asked.current.add(workspace);
    void originUrls(fresh, (url) => HOSTED.test(repoKey(url))).then((urls) => {
      const found = urls.flatMap((url, i): [string, string][] => (url && repoKey(url) ? [[repoKey(url), fresh[i]]] : []));
      // The first one is the folder used last.
      if (found.length) setFolders((was) => new Map([...found.reverse(), ...was]));
    });
  }, [list, needed]);
  return folders;
}

const ENDED = new Set<CloudSessionRow["status"]>(["done", "failed", "needs_input"]);

/** What a change of the list asks for: the user is told on the device they wrote from, as of a local
 *  session; the others only mark it unread, and so does this one for what it missed while closed. */
export function cloudNews(was: CloudList, now: CloudList, device: string): { row: CloudSessionRow; tell: boolean }[] {
  if (!was.loaded || now.access !== "yes") return [];
  const before = new Map(was.rows.map((r) => [r.id, r]));
  return now.rows.flatMap((row) => {
    const old = before.get(row.id);
    if (!ENDED.has(row.status) || !old || old.status === row.status || row.archived) return [];
    return [{ row, tell: was.fresh && row.lastDevice === device }];
  });
}

function useCloudNews(list: CloudList, activeId: string | null): void {
  const was = useRef(list);
  const active = useRef(activeId);
  useEffect(() => {
    active.current = activeId;
  }, [activeId]);
  useEffect(() => {
    const before = was.current;
    was.current = list;
    for (const { row, tell } of cloudNews(before, list, deviceName())) {
      if (!tell) {
        if (row.id !== active.current) setUnread(row.id, true);
      } else if (row.status === "needs_input") void notifyQuestion("", row.id);
      else if (row.status === "failed") void notifyTurnError(brokenText(row.detail, getTranslations(getLanguage()).cloudSessions) ?? row.detail ?? "", row.id);
      else void notifyTurnDone(row.id);
    }
  }, [list]);
}

export interface CloudApp {
  /** The open session, when it is one of the cloud's. */
  chat: Chat | null;
  working: boolean;
  recents: SessionSummary[];
  archived: SessionSummary[];
  workingIds: ReadonlySet<string>;
  askingIds: ReadonlySet<string>;
  /** This PC's folder of a repository, by its `repoKey`. */
  folderOf: (key: string) => string | undefined;
}

const NONE: SessionSummary[] = [];

/** Each row's summary, with this PC's folder it was made with: only the row that changed gets a new
 *  one, and the sidebar draws only that one again. */
const summaries = new WeakMap<CloudSessionRow, { folder: string | undefined; summary: SessionSummary }>();

export function summaryOf(row: CloudSessionRow, folderOf: (key: string) => string | undefined): SessionSummary {
  let folder: string | undefined;
  const summary = cloudSummaryOf(row, (key) => (folder = folderOf(key)));
  const last = summaries.get(row);
  if (last && last.folder === folder) return last.summary;
  summaries.set(row, { folder, summary });
  return summary;
}

/** `leave`: the open session was deleted, here or on another device. */
export function useCloudApp(activeId: string | null, workspaces: string[], leave: () => void): CloudApp {
  useCloudSessionsStart();
  const list = useCloudList();
  const sessions = cloudSessions();
  const open = !!activeId && sessions.exists(activeId) ? activeId : null;
  const lost = !!activeId && !open && sessions.has(activeId);
  const leaveRef = useRef(leave);
  useEffect(() => {
    leaveRef.current = leave;
  }, [leave]);
  useEffect(() => {
    if (lost) leaveRef.current();
  }, [lost]);
  const shell = useCloudShell(open);
  useCloudNews(list, activeId);
  const folders = useRepoFolders(workspaces, list.rows.length > 0);
  const [recents, archived] = useMemo(() => {
    if (!list.rows.length) return [NONE, NONE];
    const all = list.rows.map((r) => summaryOf(r, (key) => folders.get(key)));
    return [all.filter((s) => !s.archived), all.filter((s) => s.archived)];
  }, [list.rows, folders]);
  const workingIds = useStableSet(list.rows.filter((r) => r.status === "working" || r.status === "queued").map((r) => r.id));
  const askingIds = useStableSet(list.rows.filter((r) => r.status === "needs_input" && r.questions.length).map((r) => r.id));
  return { chat: shell?.chat ?? null, working: shell?.working ?? false, recents, archived, workingIds, askingIds, folderOf: (key) => folders.get(key) };
}
