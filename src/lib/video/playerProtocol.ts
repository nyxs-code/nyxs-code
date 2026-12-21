// postMessage protocol between Nyxs and the video player iframe (nyxs/player.tsx in each
// video project). The player keeps its own copy of these types; keep both in sync with
// docs/video-editor-spec.md.

import type { CutoutUrls } from "./cutoutJobs";
import type { FrameEdit } from "./frameTarget";
import type { MarkPoint } from "./marks";
import type { SoundLevels } from "./motionLook";
import type { ScenePreviewStatus } from "./scenePreview";
import type { SoundUrls } from "./soundSources";
import type { Timeline, Transform } from "./timelineSchema";

export const PLAYER_MESSAGE_SOURCE = "nyxs-video";

/** The smooth preview of one clip, as the player gets it. */
export type PlayerScenePreview = Pick<ScenePreviewStatus, "key" | "segments" | "transparent">;

/** Where the composition is in the player's page, in the page's pixels. */
export interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A clip's box as it is drawn, in the composition's pixels: its top-left, top-right and bottom-left corners. */
export interface ClipQuad {
  id: string;
  quad: [MarkPoint, MarkPoint, MarkPoint];
  /** The box's own size, before it is scaled or turned. */
  width: number;
  height: number;
  /** For a scene, which of the points asked about have nothing of it. */
  empty?: number[];
}

/** What the player answers about some points: the frame it was on and the clips drawn in it. */
export interface UnderAnswer {
  frame: number;
  clips: ClipQuad[];
}

/** Messages Nyxs sends to the player iframe. */
export type ToPlayerMessage =
  | { type: "load"; timeline: Timeline; compositionId: string }
  /** The sounds the app made for the clips, as URLs the page can play: whole each time. `original` is a
   *  clip to play as it came, to compare. */
  | { type: "setSounds"; map: SoundUrls; original: string | null }
  /** The light copies of heavy footage that are ready, by asset id, as URLs the page can play: whole each time. */
  | { type: "setLightCopies"; map: Readonly<Record<string, string>> }
  /** The people cut out of the footage that are ready, by asset id: whole each time. */
  | { type: "setCutouts"; map: CutoutUrls }
  /** How loud the files that move clips with the music are along them, by asset id: whole each time. */
  | { type: "setLevels"; map: SoundLevels }
  | { type: "play" }
  | { type: "pause" }
  | { type: "toggle" }
  | { type: "seek"; frame: number }
  | { type: "setLoop"; loop: boolean }
  /** The In/Out span to repeat while loop is on; null repeats the whole composition. */
  | { type: "setLoopRange"; in: number | null; out: number | null }
  | { type: "setPlaybackRate"; rate: number }
  | { type: "setVolume"; volume: number }
  | { type: "setMuted"; muted: boolean }
  | { type: "setOverlay"; safeAreas: boolean; grid: boolean; selectedClipId: string | null }
  | { type: "setZoom"; zoom: "fit" | number }
  /** What is under these points of the video (composition pixels), on the frame on screen: answered with `under`. */
  | { type: "lookUnder"; request: number; points: MarkPoint[] }
  /** Handles over the video for a clip's crop, mask or covered area; null gives it back its own. */
  | { type: "setFrameEdit"; edit: FrameEdit | null }
  /** Shows one of the project's own compositions (adopted projects); a later `load` goes back to the timeline. */
  | { type: "loadProjectComposition"; compositionId: string; inputProps?: Record<string, unknown> }
  /** The words the player draws inside a clip whose scene can't run (sent with `load`). */
  | { type: "setUi"; sceneUnavailable: string }
  /** What is ready of each scene clip's smooth preview, by clip id, for the scenes as they are now: whole each time. */
  | { type: "setScenePreviews"; previews: Record<string, PlayerScenePreview> };

/** A composition the project registers in its own Root, as the player reports it. */
export interface ProjectCompositionInfo {
  id: string;
  /** Null when only calculateMetadata provides it. */
  width: number | null;
  height: number | null;
  fps: number | null;
  durationInFrames: number | null;
  /** Null when not JSON-serializable or larger than 50 KB. */
  defaultProps: Record<string, unknown> | null;
  hasCalculateMetadata: boolean;
  still: boolean;
  /** `<Folder>` path like "Extras/Promo", or null. */
  folder: string | null;
}

/** Messages the player iframe sends to Nyxs. */
export type FromPlayerMessage =
  /** `smoothPreviews`: the page can play the scenes' previews (it can decode video by hand). */
  | { type: "ready"; remotionVersion: string; smoothPreviews?: boolean }
  /** The player is playing and its videos or sounds aren't ready to go on (or are again). */
  | { type: "loading"; loading: boolean }
  /** For a voice being recorded: `at`, when it was drawn, in ms since 1970, and `behind`, the ms its videos and
   *  sounds are behind it (null while they start). */
  | { type: "frame"; frame: number; playing: boolean; at?: number; behind?: number | null }
  | { type: "ended" }
  | { type: "error"; message: string; stack?: string }
  /** One scene failed on its own; the rest of the video keeps playing. */
  | { type: "sceneError"; clipId: string; file: string; exportName: string; message: string; stack?: string }
  /** That scene runs again (a later rebuild or a fix), so its issue can go away. */
  | { type: "sceneOk"; clipId: string }
  /** A scene drawn live lost frames while it played: it needs a smooth preview. */
  | { type: "sceneStutter"; clipId: string }
  /** Paused, a scene has drawn this frame of the composition: what is on screen is the scene itself, finished. */
  | { type: "sceneDrawn"; clipId: string; frame: number }
  /** A build failed while the page runs; the last good bundle is still on screen. */
  | { type: "buildProblem"; message: string; files: string[] }
  /** A scene is about to have the graphics card build shaders, or draw with new ones (ms since the epoch). */
  | { type: "shaders"; at: number }
  | { type: "clipClicked"; clipId: string }
  /** The composition moved or changed size in the page (or it shows none of ours: null). */
  | { type: "stage"; rect: StageRect | null }
  | ({ type: "under"; request: number } & UnderAnswer)
  | { type: "transformDrag"; clipId: string; transform: Transform }
  /** A drag of those handles: the numbers it changed, by name. */
  | { type: "frameDrag"; clipId: string; target: FrameEdit["target"] | "focus"; values: Record<string, number>; done: boolean }
  | { type: "bundleRebuilt" }
  /** Keys pressed while the iframe has focus, so the panel's shortcuts keep working. */
  | { type: "keydown"; key: string; code: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }
  /** Sent once after every `ready`: the project's own compositions (`entry` null = no Remotion entry found). */
  | { type: "projectCompositions"; entry: string | null; compositions: ProjectCompositionInfo[]; error?: string };

export type ToPlayerEnvelope = ToPlayerMessage & { source: typeof PLAYER_MESSAGE_SOURCE };
export type FromPlayerEnvelope = FromPlayerMessage & { source: typeof PLAYER_MESSAGE_SOURCE };

const FROM_PLAYER_TYPES: ReadonlySet<string> = new Set<FromPlayerMessage["type"]>([
  "ready",
  "frame",
  "loading",
  "ended",
  "error",
  "sceneError",
  "sceneOk",
  "sceneStutter",
  "sceneDrawn",
  "buildProblem",
  "shaders",
  "clipClicked",
  "stage",
  "under",
  "transformDrag",
  "frameDrag",
  "bundleRebuilt",
  "keydown",
  "projectCompositions",
]);

/** Sends a message to the player iframe. No-op while the iframe has no window yet. */
export function postToPlayer(iframe: HTMLIFrameElement | null | undefined, message: ToPlayerMessage): void {
  const win = iframe?.contentWindow;
  if (!win) return;
  // The player is served from 127.0.0.1 on a random port; its origin is not secret, and the
  // iframe itself checks that messages come from its parent window.
  win.postMessage({ ...message, source: PLAYER_MESSAGE_SOURCE } satisfies ToPlayerEnvelope, "*");
}

/** True for a well-formed message from the player (use with `event.data`). */
export function isPlayerMessage(data: unknown): data is FromPlayerEnvelope {
  if (typeof data !== "object" || data === null) return false;
  const d = data as { source?: unknown; type?: unknown };
  return d.source === PLAYER_MESSAGE_SOURCE && typeof d.type === "string" && FROM_PLAYER_TYPES.has(d.type);
}
