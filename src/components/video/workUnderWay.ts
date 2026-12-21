import { cancelSearch, songSearches } from "@/lib/video/beatStore";
import { cancelImprove, soundJobsNow } from "@/lib/video/soundJobs";
import { translationNow } from "./library/captionLanguageActions";
import { searchJobsNow, stopHearing, stopLooking } from "./search/searchJobs";
import { shortsUnderWay, stopShorts } from "./shorts/shortsActions";

/** Something slow the user started in the editor, which goes on with its panel closed. */
export interface Work {
  kind: "sound" | "beats" | "listening" | "looking" | "translation" | "shorts";
  text: string;
  /** As its own Stop or Cancel button. */
  stop: () => void;
}

const percent = (p: number | null | undefined) => (typeof p === "number" ? ` ${Math.round(p * 100)}%` : "");

/** The user's work under way in a project, for the agent to know of and stop. Renders have their queue, and
 *  what the agent itself runs stops with its turn. */
export function workUnderWay(workspace: string, slug: string): Work[] {
  const work: Work[] = soundJobsNow().map((j) => ({ kind: "sound", text: `improving the sound of ${j.clipIds.join(", ")} (${j.progress.stage}${percent(j.progress.progress)})`, stop: () => cancelImprove(j.id) }));
  for (const s of songSearches(workspace, slug)) work.push({ kind: "beats", text: `finding the beats of ${s.assetId}${percent(s.search.progress)}`, stop: () => cancelSearch(workspace, slug, s.assetId) });
  const { hearing, looking } = searchJobsNow(workspace, slug);
  if (hearing) work.push({ kind: "listening", text: `transcribing files for the search, ${hearing.at + 1} of ${hearing.ids.length}`, stop: () => stopHearing(workspace, slug) });
  if (looking) work.push({ kind: "looking", text: `looking at the footage for the search by picture${percent(looking.progress)}`, stop: () => stopLooking(workspace, slug) });
  const translation = translationNow(workspace, slug);
  if (translation) work.push({ kind: "translation", text: `translating the captions into ${translation.language}, ${translation.done} of ${translation.total}`, stop: translation.stop });
  for (const s of shortsUnderWay(workspace, slug)) work.push({ kind: "shorts", text: `${s.step === "making" ? "making the shorts" : "looking for the moments"} of ${s.asset.id}${s.progress ? `, ${s.progress[0]} of ${s.progress[1]}` : ""}`, stop: () => stopShorts(s.key) });
  return work;
}
