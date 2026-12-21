// What the user has in front of them: the page or the project, which parts are open and what the window says.

import { getLibraryTab } from "@/components/video/library/libraryTab";
import { getRecordPanel } from "@/components/video/record/recordPanelState";
import { getOpenShots } from "@/components/video/search/shotsPanel";
import { shortsOnScreen } from "@/components/video/shorts/shortsActions";
import { workUnderWay } from "@/components/video/workUnderWay";
import { getCompare } from "@/lib/video/compare";
import { getFrameEdit } from "@/lib/video/frameTarget";
import { getInspectorTab } from "@/lib/video/inspectorFocus";
import { lightCopiesEnabled } from "@/lib/video/lightCopies";
import { isPlayerFullscreen } from "@/lib/video/playerView";
import { currentReview } from "@/lib/video/publishReview";
import { getRecorder, isRecording } from "@/lib/video/recorder";
import { getSilencePreview } from "@/lib/video/silencePreview";
import { originalClip } from "@/lib/video/soundJobs";
import { timelineScroll } from "@/lib/video/timelineScroll";
import { getTimelineState } from "@/lib/video/timelineStore";
import { getTranscriptSelectionFrames } from "@/lib/video/transcriptSelection";
import { shellOf, type EditorShell, type LivePlayer, type VideoTarget } from "@/lib/video/videoControl";
import { SETTINGS_PAGES, windowShell } from "@/lib/video/windowShell";
import type { Composition } from "@/lib/video/timelineSchema";

/** The parts of the window that speak: a notice, an error, a dialog or a popover with something to decide. Whatever
 *  shows one of those says it with its role, which screen readers need too, and so the agent reads it. */
const SPEAKS = "[role=status], [role=alert], [role=dialog], [role=alertdialog]";
/** The chat, which the agent has already, and what `snapshot` says in its own words. */
const KNOWN = "[data-video-chat], [data-agent-knows], [hidden], [aria-hidden=true]";
const MOST = 12;
const LONGEST = 700;

/** The texts of the notices, errors and dialogs the window shows now, in the user's language. */
export function saidOnScreen(root: ParentNode = document): string[] {
  // Settings has the account's e-mail and what the providers are called: which page it's on is enough.
  const settings = windowShell()?.settings() != null;
  const told: HTMLElement[] = [];
  const said: string[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(SPEAKS)) {
    const dialog = /dialog$/.test(el.getAttribute("role") ?? "");
    if (el.closest(KNOWN) || told.some((t) => t.contains(el)) || el.checkVisibility?.() === false) continue;
    if (settings && (dialog || el.closest("[role=dialog]"))) continue;
    const text = (el.innerText ?? el.textContent ?? "").replace(/\s*\n\s*/g, " / ").replace(/[^\S\n]+/g, " ").trim();
    if (!text) continue;
    told.push(el);
    said.push(`${el.getAttribute("role") === "alert" ? "error or warning" : dialog ? "dialog" : "notice"}: "${text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text}"`);
    if (said.length === MOST) break;
  }
  return said;
}

/** The window around the project: its page, its folder, its Settings, and what is said in it. */
export function windowText(): string[] {
  const w = windowShell();
  const { project } = getTimelineState();
  const settings = w?.settings();
  const review = currentReview();
  const said = typeof document === "undefined" ? [] : saidOnScreen();
  return [
    w ? `Window: ${project ? `project videos/${project.slug} is open (over the ${w.page()} page)` : `the ${w.page()} page`}, folder ${w.folder() ?? "none chosen yet"}.` : "",
    settings ? `Settings is open, on its ${Object.keys(SETTINGS_PAGES).find((k) => SETTINGS_PAGES[k] === settings) ?? settings} page.` : "",
    review ? `The publish dialog is open${review.id ? ` on ${review.id}` : ""}: the user decides there.` : "",
    said.length ? `Said on screen now, in the user's language:\n${said.map((s) => `  ${s}`).join("\n")}` : "",
  ].filter(Boolean);
}

const spans = (list: readonly (readonly [number, number])[]) => list.slice(0, 20).map(([a, b]) => `${a}–${b}`).join(", ") + (list.length > 20 ? ` and ${list.length - 20} more` : "");

function panelsLine(shell: EditorShell): string {
  const p = shell.panels();
  const tab = getLibraryTab();
  const recorder = getRecordPanel().open;
  return `Panels: media ${p.bin ? `shown, on its ${tab === "media" && recorder ? "recorder" : `${tab} tab`}` : "hidden"}, inspector ${p.inspector ? `shown, on its ${getInspectorTab()} tab` : "hidden"}.`;
}

/** What of the editor only shows on screen: an old version being looked at, what is being adjusted, compared,
 *  recorded or about to be cut. `player` is null while the project has none. */
export function editorText(t: VideoTarget, comp: Composition, player: LivePlayer | null): string[] {
  const s = getTimelineState();
  const shell = shellOf(t);
  const frame = getFrameEdit();
  const compare = getCompare();
  const heard = originalClip();
  const words = getTranscriptSelectionFrames();
  const silences = getSilencePreview();
  const shots = getOpenShots();
  const shorts = shortsOnScreen();
  const work = workUnderWay(t.workspace, t.slug);
  const rec = getRecorder();
  const track = s.selection.trackId && comp.tracks.find((x) => x.id === s.selection.trackId);
  const st = player?.state();
  const seen = shell?.visible() ? timelineScroll()?.shown() : undefined;
  const view = st ? [isPlayerFullscreen() && "full screen", st.safeAreas && "safe areas", st.grid && "grid", !lightCopiesEnabled() && "the original footage instead of its light copies"].filter(Boolean) : [];
  return [
    s.viewing ? `The user is LOOKING AT AN OLD VERSION (${s.viewing.id}): the player and the timeline on screen show that one, not what this text says. versions with action leave goes back.` : "",
    s.externalError ? `timeline.json was changed outside and can't be used, so the editor goes on with what it had: ${s.externalError.split("\n").slice(0, 4).join("; ")}. editor project.repair puts right what it can.` : "",
    shell ? panelsLine(shell) : "",
    seen ? `Frames in sight on the timeline: ${seen[0]}–${seen[1]}.` : "",
    track ? `Track selected by its header: ${track.id} "${track.name}".` : "",
    view.length ? `On the player: ${view.join(", ")}.` : "",
    frame ? `The user has handles over the video on ${typeof frame.target === "object" ? `covered area ${frame.target.cover} (its place among the effects)` : `the ${frame.target}`} of ${frame.clipId}.` : "",
    compare ? `The before/after curtain is on ${compare.clipId}, at ${Math.round(compare.split * 100)}%.` : "",
    heard ? `The user is hearing ${heard} with its original sound (editor sound.original).` : "",
    words.length ? `Words selected in the Transcript tab, which its Cut button would take out: frames ${spans(words)}.` : "",
    silences.length ? `The Silences panel is open and would cut frames ${spans(silences)}.` : "",
    shots ? `The Split into shots panel is open on ${shots.clipId}.` : "",
    shorts,
    work.length ? `The user has under way: ${work.map((w) => `${w.text} [${w.kind}]`).join("; ")}. editor app.stopWork stops one.` : "",
    isRecording(rec) ? `RECORDING ${rec.kind} (${rec.phase}${rec.phase === "recording" ? `, ${Math.round((Date.now() - rec.since) / 1000)} s` : ""}): don't play, seek or close the project meanwhile.` : "",
    !isRecording(rec) && rec.thrown ? `A ${rec.kind} recording was just thrown away and can still be taken back with editor record.recover.` : "",
  ].filter(Boolean);
}
