import { PROVIDERS } from "@/lib/models";
import type { Translations } from "@/locales/types";
import { MAX_REPOS } from "./cloudPlace";
import type { CloudSendFailure } from "./cloudSend";
import type { CloudOpenSession } from "./cloudSessions";
import type { Crossing, CrossingFailure } from "./crossings";
import { repoKey } from "./repoKey";

type Texts = Translations["cloudSessions"];

/** Why the server didn't take a message, in the user's words. */
export function refusalText(code: string, t: Texts, limit?: number): string {
  switch (code) {
    case "daily_limit":
      return t.dailyLimit.replace("{n}", String(limit ?? 300));
    case "queue_full":
      return t.queueFull;
    case "files_full":
      return t.filesFull;
    case "disk_full":
      return t.diskFull;
    case "files_too_large":
    case "invalid_files":
      return t.filesTooLarge;
    case "conversations_full":
      return t.conversationsFull;
    case "too_many_sessions":
      return t.tooManySessions;
    case "cloud_disabled":
    case "not_allowed":
      return t.notForYou;
    case "too_many_repos":
      return t.tooManyRepos.replace("{n}", String(limit ?? MAX_REPOS));
    case "read_only":
      return t.wiped;
    case "github_private":
      return t.githubPrivate;
    case "no_remote":
      return t.noRemote;
    case "not_signed_in":
      return t.signIn;
    default:
      return t.refusedOther.replace("{code}", code);
  }
}

/** Fills a text with where the repository is and its name. */
function inRepo(url: string): (text: string) => string {
  const [host, ...path] = repoKey(url).split("/");
  const at = host === "github.com" ? "GitHub" : host;
  return (text) => text.replace("{host}", at).replace("{repo}", path.join("/"));
}

/** `acme/app`. */
export const repoName = (url: string): string => inRepo(url)("{repo}");

/** Why git couldn't push, in the user's words. */
function pushText(said: string, url: string, t: Texts): string {
  const fill = inRepo(url);
  if (/could not resolve|failed to connect|connection (timed out|refused|reset)|network is unreachable|timed out|couldn't connect/i.test(said)) return fill(t.carryOffline);
  if (/authentication failed|could not read (username|password)|prompts disabled|permission denied \(publickey|invalid (username|credentials)|host key verification/i.test(said)) return fill(t.carrySignIn);
  if (/push protection|GH013|contains? secrets?/i.test(said)) return fill(t.carryHasKeys);
  if (/GH001|file size limit|exceeds.*size|too large/i.test(said)) return fill(t.carryTooBig);
  if (/\b403\b|denied|not allowed|repository not found|permission|protected branch/i.test(said)) return fill(t.carryDenied);
  return t.carryOther;
}

/** The dialog for a message that didn't go: its title, what there is to know and what git said. */
export function failureText(why: CloudSendFailure, t: Texts): { title: string; message: string; detail?: string } {
  if (why.kind === "carry") return { title: t.carryFailed, message: pushText(why.message, why.url, t), detail: why.message };
  if (why.kind === "model") return { title: t.sendFailed, message: t.notInCloud.replace("{provider}", PROVIDERS[why.provider].name) };
  if (why.kind === "command") return { title: t.noCommand.replace("{name}", why.name), message: "" };
  return { title: t.sendFailed, message: refusalText(why.code, t, why.limit) };
}

function crossingReason({ code, detail, url = "", device }: CrossingFailure, t: Texts): string {
  if (code === "push") return pushText(detail, url, t);
  if (code === "fetch") return t.fetchFailed;
  if (code === "failed") return t.cloudSaveFailed;
  if (code === "secrets") return inRepo(url)(t.keysInBranch);
  if (code !== "refused") return inRepo(url)({ rejected: t.cloudRejected, denied: t.cloudDenied, offline: t.cloudOffline }[code]);
  switch (detail) {
    case "handing_off":
      return t.takingIt.replace("{device}", device ?? t.name);
    case "moved_on":
      return t.movedOn;
    case "history_too_large":
      return t.tooLong;
    case "read_only":
      return t.elsewhere;
    case "deleted":
    case "not_found":
      return t.wasDeleted;
    default:
      return refusalText(detail, t);
  }
}

const NAMED = 20;
/** Names of files, one per line, and how many more there are. */
export function fileList(files: string[], total = files.length): string {
  const named = files.slice(0, NAMED);
  return [...named, ...(total > named.length ? [`+${total - named.length}`] : [])].join("\n");
}

/** What is asked before the user's commits, which have `files` with keys, are pushed. */
export const keysQuestion = (files: string[], url: string, t: Texts) => ({
  title: t.keysAsk,
  message: inRepo(url)(t.keysInCommits),
  detail: fileList(files),
  confirmLabel: t.uploadAnyway,
  focusCancel: true,
});

/** The dialog for a session that couldn't change sides: it is where it was, unless it is gone. */
export function crossingFailureText(why: CrossingFailure, t: Texts): { title: string; message: string; detail?: string } {
  const reason = crossingReason(why, t);
  if (why.code === "secrets") return { title: t.keysAsk, message: reason, detail: fileList(why.detail.split("\n"), why.total) };
  const gone = why.kind === "in" && why.code === "refused" && ["read_only", "deleted", "not_found"].includes(why.detail);
  return {
    title: why.kind === "out" ? t.toCloudFailed : t.bringFailed,
    message: gone ? reason : `${reason} ${t.stillThere}`,
    ...(why.code === "refused" ? {} : { detail: why.detail }),
  };
}

/** What a session that changes sides is at. */
export const crossingText = ({ step, cancelling }: Crossing, t: Texts): string =>
  cancelling ? t.givingUp : { carrying: t.carrying, passing: t.passing, cloning: t.cloningHere, saving: t.saving, fetching: t.fetching }[step];

/** A failure of the session itself. Null for one its conversation already tells. */
export function brokenText(detail: string | null | undefined, t: Texts): string | null {
  switch (detail) {
    case "stopped":
    case "computer_stopped":
      return t.computerStopped;
    case "time_limit":
      return t.timeLimit;
    case "conversations_full":
      return t.conversationsFull;
    case "disk_missing":
      return t.diskMissing;
    case "disk_full":
      return t.diskFull;
    case "start_failed":
    case "restore_failed":
      return t.cantWake;
    default:
      return null;
  }
}

/** The line under the conversation about the computer: what a message waits for, or why the session
 *  stopped. `busy`: something is on its way. Null when there is nothing to say, or the reply being
 *  written says it. `late`: the first message has waited for a while. */
export function cloudStatusLine(s: CloudOpenSession, t: Texts, { late, working }: { late: boolean; working: string }): { text: string; busy: boolean } | null {
  const { machine, waiting, row } = s;
  if (waiting.some((w) => w.preparing)) return { text: t.carrying, busy: true };
  // Taken, and the reply hasn't begun: the repository may have to come first.
  if (s.working && s.view.messages.at(-1)?.role === "user") return { text: s.view.detail === "cloning" ? t.cloning : working, busy: true };
  const asked = waiting.filter((w) => !w.refused);
  // One just written is another try: what went wrong before isn't the news.
  const trying = asked.some((w) => w.unsent);
  if (!s.working && !trying && row && (row.status === "failed" || row.status === "stopped")) {
    const broken = brokenText(row.detail, t);
    if (broken) return { text: broken, busy: false };
  }
  if (!asked.length || s.working || !machine) return null;
  if (machine.detail === "box_full") return { text: t.full, busy: true };
  if (machine.state === "restoring") return { text: t.restoring.replace("{n}", String(machine.progress ?? 0)), busy: true };
  if (machine.state !== "awake") return { text: t.waking, busy: true };
  // Awake and it doesn't take it: the account's two turns at once are taken.
  return late && row?.status === "queued" ? { text: t.waitingTurn, busy: true } : null;
}

/** "Trabajo", "Trabajo y Portátil" or "otros 3 equipos". */
export function devicesText(devices: readonly string[], t: Texts): string {
  if (devices.length > 2) return t.moreDevices.replace("{n}", String(devices.length));
  return devices.length === 2 ? t.twoDevices.replace("{a}", devices[0]).replace("{b}", devices[1]) : (devices[0] ?? "");
}
