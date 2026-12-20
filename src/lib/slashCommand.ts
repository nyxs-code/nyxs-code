export interface SlashCommand {
  name: string;
  description: string;
  kind?: "builtin" | "skill";
}

export const BUILTIN_COMMANDS: SlashCommand[] = [
  { name: "help", description: "View available commands", kind: "builtin" },
  { name: "shortcuts", description: "View keyboard shortcuts", kind: "builtin" },
  { name: "clear", description: "Clear the current conversation", kind: "builtin" },
  { name: "new", description: "Start a new chat", kind: "builtin" },
  { name: "compact", description: "Summarize the conversation to free up context; /compact <focus> keeps a topic in detail", kind: "builtin" },
  { name: "retry", description: "Resend your last message", kind: "builtin" },
  { name: "copy", description: "Copy the agent's last response", kind: "builtin" },
  { name: "plan", description: "Toggle planning mode", kind: "builtin" },
  { name: "verify-plan", description: "Verify the implementation matches the approved plan", kind: "builtin" },
  { name: "model", description: "Manage models and API keys", kind: "builtin" },
  { name: "settings", description: "Open Settings", kind: "builtin" },
  { name: "doctor", description: "Check the environment: keys, MCP, permissions, version", kind: "builtin" },
  { name: "status", description: "Session status: model, folder, context", kind: "builtin" },
  { name: "mcp", description: "List configured MCP servers", kind: "builtin" },
  { name: "skills", description: "List available skills", kind: "builtin" },
  { name: "plugins", description: "Manage plugins and marketplaces", kind: "builtin" },
  { name: "diff", description: "View git changes in a review panel", kind: "builtin" },
  { name: "terminal", description: "Open the Terminal view", kind: "builtin" },
  { name: "files", description: "Open the Files view", kind: "builtin" },
  { name: "tasks", description: "Open background Tasks", kind: "builtin" },
  { name: "preview", description: "Open the preview", kind: "builtin" },
  { name: "resume", description: "Resume a Claude Code session from the terminal or app", kind: "builtin" },
  { name: "btw", description: "Quick side question that isn't saved (Ctrl+J)", kind: "builtin" },
  { name: "goal", description: "Set a goal: the agent keeps working until it’s met", kind: "builtin" },
  { name: "demo", description: "Record a demonstration on your screen and turn it into a skill", kind: "builtin" },
];

const BUILTIN_NAMES = new Set(BUILTIN_COMMANDS.map((c) => c.name));

export function parseBuiltinCommand(message: string): { name: string; args: string } | null {
  const m = /^\/([A-Za-z0-9_:-]+)\s*([\s\S]*)$/.exec(message.trim());
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (!BUILTIN_NAMES.has(name)) return null;
  return { name, args: m[2].trim() };
}

export interface PromptCommand {
  name: string;
  description: string;
  argumentHint?: string;
  body: string;
}

export const BUILTIN_PROMPT_COMMANDS: PromptCommand[] = [
  {
    name: "commit",
    description: "Create a git commit with the current changes",
    body: `Create a git commit for the current changes.
1. Run GitStatus and GitDiff to review exactly what changed (both staged and unstaged).
2. Stage the relevant files with \`git add\` via the Bash tool.
3. Write a clear, conventional commit message (a concise subject line, plus a body when the change is non-trivial) and create the commit with the Bash tool.
Do NOT push. If the user gave any guidance, follow it: $ARGUMENTS`,
  },
  {
    name: "create-pr",
    description: "Open a pull request for the current branch (gh CLI)",
    body: `Open a pull request for the current branch.
1. Review the changes with GitStatus, GitDiff and GitLog.
2. If the current branch is the repository's default branch (main, master…), first create and switch to a new branch with a short descriptive name.
3. Make sure everything is committed (commit any pending changes first, with a clear message).
4. Push the current branch to the remote (set the upstream if needed).
5. Create the PR with the GitHub CLI: \`gh pr create\` with a clear title and a structured body (a "Summary" section and a "Test plan" section).
Confirm the title/body with the user if anything is ambiguous. User guidance: $ARGUMENTS`,
  },
];

export function localizeCommandDescription(
  name: string,
  slashCommands: Record<string, string>,
  fallback: string,
): string {
  return slashCommands[name] ?? fallback;
}

const PROMPT_COMMAND_NAMES = new Set(BUILTIN_PROMPT_COMMANDS.map((c) => c.name));

export function matchBuiltinPromptCommand(message: string): { cmd: PromptCommand; args: string } | null {
  const m = /^\/([A-Za-z0-9_:-]+)\s*([\s\S]*)$/.exec(message.trim());
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (!PROMPT_COMMAND_NAMES.has(name)) return null;
  const cmd = BUILTIN_PROMPT_COMMANDS.find((c) => c.name === name)!;
  return { cmd, args: m[2].trim() };
}

export function resolvePromptCommand(cmd: PromptCommand, args: string): string {
  return cmd.body.replace(/\$ARGUMENTS\b/g, args.trim());
}

/** A command's text goes to the model as the user's message, and the model answers in the
 *  language of the last message it got: an English command switched a Spanish chat to English. */
export const COMMAND_LANGUAGE_NOTE =
  "Reply in the language the user writes in this conversation, not in the language of these instructions.";

/** A command's expanded text, with the note that keeps the reply in the user's language. */
export function withLanguageNote(expanded: string): string {
  return `${expanded.trimEnd()}\n\n${COMMAND_LANGUAGE_NOTE}`;
}

export interface SlashToken {
  query: string;
  startPos: number;
}

const SLASH_RE = /^\/([A-Za-z0-9_:-]*)$/;

export function getSlashToken(text: string, cursor: number): SlashToken | null {
  const before = text.slice(0, cursor);
  const m = SLASH_RE.exec(before);
  if (!m) return null;
  return { query: m[1] ?? "", startPos: 0 };
}

export function applySlashSuggestion(
  text: string,
  cursor: number,
  _token: SlashToken,
  name: string,
): { value: string; cursor: number } {
  const replacement = `/${name} `;
  const value = replacement + text.slice(cursor);
  return { value, cursor: replacement.length };
}

export const MAX_SLASH_SUGGESTIONS = 10;

function scoreName(name: string, query: string): number | null {
  const n = name.toLowerCase();
  const q = query.toLowerCase();
  if (n.startsWith(q)) return 100 - name.length * 0.1;
  let qi = 0;
  let score = 0;
  let prev = -2;
  for (let i = 0; i < n.length && qi < q.length; i++) {
    if (n[i] !== q[qi]) continue;
    score += 1;
    if (i === prev + 1) score += 3;
    prev = i;
    qi++;
  }
  if (qi < q.length) return null;
  return score - name.length * 0.1;
}

export function rankCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  if (!query) {
    return [...commands].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SLASH_SUGGESTIONS);
  }
  const scored: { cmd: SlashCommand; score: number }[] = [];
  for (const cmd of commands) {
    const s = scoreName(cmd.name, query);
    if (s !== null) scored.push({ cmd, score: s });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, MAX_SLASH_SUGGESTIONS).map((s) => s.cmd);
}
