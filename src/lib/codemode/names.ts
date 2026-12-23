import { APPLY_PATCH_TOOL_NAME } from "@/tools/ApplyPatch/tool";
import { SESSION_SEARCH_TOOL_NAME } from "@/tools/SessionSearch/tool";
import * as Names from "@/tools/toolNames";
import { SCRIPT_TOOL_NAME } from "./scriptDetail";

export { SCRIPT_TOOL_NAME };

/** Built-in tools a script may call, besides the connectors'. The rest are for the conversation
 *  itself (questions, plans, cards, sub-agents, the screen): they make no sense from a script, so
 *  a new tool stays out until it's added here. */
export const SCRIPTABLE_TOOLS: ReadonlySet<string> = new Set([
  Names.READ_TOOL_NAME,
  Names.WRITE_TOOL_NAME,
  Names.EDIT_TOOL_NAME,
  "MultiEdit",
  APPLY_PATCH_TOOL_NAME,
  Names.GLOB_TOOL_NAME,
  Names.GREP_TOOL_NAME,
  Names.LIST_DIR_TOOL_NAME,
  Names.BASH_TOOL_NAME,
  "BashOutput",
  Names.WEB_FETCH_TOOL_NAME,
  Names.WEB_SEARCH_TOOL_NAME,
  Names.READ_PDF_TOOL_NAME,
  "GitStatus",
  "GitDiff",
  "GitLog",
  "GitBlame",
  Names.LSP_TOOL_NAME,
  Names.RETRIEVE_CONTEXT_TOOL_NAME,
  Names.HISTORY_SEARCH_TOOL_NAME,
  SESSION_SEARCH_TOOL_NAME,
]);
