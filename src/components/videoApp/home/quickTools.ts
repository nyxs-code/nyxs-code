import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { EditorTool } from "@/components/video/editorOpening";
import type { Translations } from "@/lib/i18n";
import cover from "./pictures/cover.jpg";
import cutout from "./pictures/cutout.jpg";
import interview from "./pictures/interview.jpg";
import musica from "./pictures/musica.jpg";
import orch from "./pictures/orch.jpg";
import singer from "./pictures/singer.jpg";
import talk from "./pictures/talk.jpg";
import talk2 from "./pictures/talk2.jpg";
import trio from "./pictures/trio.jpg";

type Texts = Translations["videoApp"];

const VIDEO = ["mp4", "mov", "webm", "mkv", "avi", "m4v"];
const PHOTO = ["png", "jpg", "jpeg", "webp", "gif"];
const AUDIO = ["mp3", "wav", "m4a", "aac", "ogg", "flac"];

/** One file picker, with what it asks for as its title. */
interface Ask {
  title: keyof Texts;
  extensions: string[];
  many?: boolean;
}

export interface QuickAction {
  tool: EditorTool;
  name: keyof Texts;
  line: keyof Texts;
  /** The files it needs, one picker after another; none makes an empty video. */
  asks: Ask[];
  picture: string;
  /** A picture framed closer, on the face. */
  closer?: boolean;
  /** What is drawn over the picture, to say what the action does. */
  over?: "crop" | "recording" | "captions" | "voice" | "beats" | "search" | "silence";
  /** Came with v0.9.20. */
  isNew: boolean;
}

const oneVideo: Ask[] = [{ title: "pickVideo", extensions: VIDEO }];
const onePicture: Ask[] = [{ title: "pickPicture", extensions: [...VIDEO, ...PHOTO] }];

export const QUICK_ACTIONS: QuickAction[] = [
  { tool: "shorts", name: "qaShorts", line: "qaShortsLine", asks: oneVideo, picture: talk2, over: "crop", isNew: true },
  { tool: "cutout", name: "qaCutout", line: "qaCutoutLine", asks: onePicture, picture: cutout, isNew: true },
  { tool: "record", name: "qaRecord", line: "qaRecordLine", asks: [], picture: interview, closer: true, over: "recording", isNew: true },
  { tool: "captions", name: "qaCaptions", line: "qaCaptionsLine", asks: oneVideo, picture: talk, over: "captions", isNew: true },
  { tool: "voice", name: "qaVoice", line: "qaVoiceLine", asks: [{ title: "pickVoice", extensions: [...VIDEO, ...AUDIO] }], picture: singer, over: "voice", isNew: true },
  {
    tool: "beat",
    name: "qaBeat",
    line: "qaBeatLine",
    asks: [{ title: "pickClips", extensions: [...VIDEO, ...PHOTO], many: true }, { title: "pickSong", extensions: AUDIO }],
    picture: trio,
    over: "beats",
    isNew: true,
  },
  { tool: "search", name: "qaFind", line: "qaFindLine", asks: oneVideo, picture: orch, over: "search", isNew: true },
  { tool: "silence", name: "qaSilence", line: "qaSilenceLine", asks: oneVideo, picture: interview, closer: true, over: "silence", isNew: false },
  { tool: "shots", name: "qaShots", line: "qaShotsLine", asks: oneVideo, picture: musica, isNew: true },
  { tool: "cover", name: "qaCover", line: "qaCoverLine", asks: onePicture, picture: cover, isNew: false },
];

/** Asks for the action's files, one picker after another. Null when any of them is cancelled. */
export async function pickFilesFor(action: QuickAction, t: Texts): Promise<string[] | null> {
  const paths: string[] = [];
  for (const { title, extensions, many } of action.asks) {
    const picked = await openDialog({ multiple: !!many, title: t[title], filters: [{ name: t[title], extensions }] }).catch(() => null);
    const chosen: string[] = !picked ? [] : Array.isArray(picked) ? picked : [picked];
    if (!chosen.length) return null;
    paths.push(...chosen);
  }
  return paths;
}

const SEEN_KEY = "nyxs.video.quickSeen";
const WEEK_MS = 7 * 86_400_000;

/** Whether the new actions still wear their badge: the first week they are seen on this computer. */
export function actionsAreNew(now = Date.now()): boolean {
  try {
    const since = Number(localStorage.getItem(SEEN_KEY));
    if (since > 0) return now - since < WEEK_MS;
    localStorage.setItem(SEEN_KEY, String(now));
  } catch {
    /* storage unavailable: shown as new */
  }
  return true;
}
