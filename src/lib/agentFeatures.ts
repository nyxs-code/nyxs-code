import { isVideoApp } from "./appKind";
import { artifactsEnabled, inlineVisualsEnabled, toolScriptsEnabled } from "./capabilitySettings";
import { computerUseEnabled, musicToolEnabled, whatsappEnabled } from "./featureSettings";
import { getMergedSnapshot } from "./settingsRuntime";

/**
 * What the agents of each app have, decided here for every kind of agent: the built-in models
 * (agentTools.ts), Claude Code (claudeCodeTurn.ts) and the ones with a CLI of their own
 * (mcpBridge.ts), with the instructions that go with it. Nyxs Code's agent writes code; Nyxs
 * Video's edits videos. Files, commands, WebSearch, WebFetch, the user's skills and their notes are
 * in both, so they aren't listed.
 */
const APP_OF = {
  /** The video editor's tools. */
  video: "video",
  /** The built-in browser. Nyxs Video has none, in sight or not. */
  browser: "code",
  /** The user's other sessions, the project's room, the turn's recap and chapters. */
  sessions: "code",
  artifacts: "code",
  computer: "code",
  music: "code",
  whatsapp: "code",
  /** The semantic index of the project and its history. */
  codeSearch: "code",
  /** Git's tools, the repository's state in the prompt and what it says of commits and pull requests. */
  git: "code",
  /** Asking a language server for definitions and references. */
  lsp: "code",
  /** Reviews by several agents, sub-agents in a worktree of their own. */
  workflow: "code",
  /** Other programs' MCP servers: the user's connectors and the ones in the CLIs' own settings,
   *  any of which could be a browser. */
  connectors: "code",
  /** Charts, diagrams and mockups drawn in the chat, and opening a view of the side panel. */
  visuals: "code",
  /** Scripts of the model that call its other tools (lib/codemode). */
  scripts: "code",
} as const;

export type AgentFeature = keyof typeof APP_OF;

/** Whether this app gives its agents `feature`, before the user's settings. */
export const appHas = (feature: AgentFeature): boolean => (APP_OF[feature] === "video") === isVideoApp();

type Merged = { allowPreview?: boolean; rag?: { enabled?: boolean } };
/** `settings`: a turn's own folder's; the open one's when left out. */
const read = (settings: object | undefined): Merged => (settings ?? getMergedSnapshot()) as Merged;

export const videoToolsOn = (): boolean => appHas("video");
export const browserToolsOn = (settings?: object): boolean => appHas("browser") && read(settings).allowPreview !== false;
export const codeSearchOn = (settings?: object): boolean => appHas("codeSearch") && read(settings).rag?.enabled !== false;
export const computerToolOn = (): boolean => appHas("computer") && computerUseEnabled();
export const musicToolOn = (): boolean => appHas("music") && musicToolEnabled();
export const whatsappToolOn = (): boolean => appHas("whatsapp") && whatsappEnabled();
export const artifactToolsOn = (workspace: string | null | undefined): boolean => appHas("artifacts") && artifactsEnabled(workspace);
export const chatVisualsOn = (workspace: string | null | undefined): boolean => appHas("visuals") && inlineVisualsEnabled(workspace);
export const toolScriptsOn = (workspace: string | null | undefined): boolean => appHas("scripts") && toolScriptsEnabled(workspace);

/** Claude Code's own tools that Nyxs Video's agent goes without: worktrees, schedules and the
 *  sessions and pages of claude.ai. */
export const CLAUDE_CODE_TOOLS_OFF_IN_VIDEO = ["EnterWorktree", "ExitWorktree", "CronCreate", "CronDelete", "CronList", "RemoteTrigger", "ReportFindings", "LSP"];

/** The video tools a turn has at hand from its start in Nyxs Video; the rest wait behind ToolSearch,
 *  as every schema (some 24,000 tokens) would go with every request. */
export const VIDEO_TOOLS_AT_HAND: ReadonlySet<string> = new Set([
  "VideoGuide", "VideoListProjects", "VideoOpenProject", "VideoCreateProject", "VideoSnapshot", "VideoApply", "VideoUpdateClip", "VideoScreenshot", "VideoContactSheet", "VideoEditor",
]);
