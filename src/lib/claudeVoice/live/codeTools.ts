import { invoke } from "@/lib/ipc";
import { searchCodeText } from "@/lib/codeSearch";
import { relativeTo } from "@/lib/diagnostics";
import { checkPermission, loadFileRules } from "@/lib/permissions";
import { isCloudPath } from "@/lib/remote";
import { settingsFor } from "@/lib/settingsRuntime";
import { withoutDeniedFiles } from "@/tools/Grep/filter";
import { truncateOutput } from "@/tools/limits";
import { resolvePath } from "@/tools/paths";
import { IMAGE_EXT_RE, formatReadRange, type FileRange } from "@/tools/Read/format";
import { skippedNote, withNote } from "@/tools/searchNote";
import type { LiveTool } from "./protocol";

// What the call's voice can look up in the project by itself, without a Claude Code session:
// searching its code and reading its files. Nothing here writes or runs anything. Answers are
// shorter than the agents' own: the voice waits for them in silence, and they stay in the call's
// context.

const SEARCH = "nyxs_search_code";
const GREP = "nyxs_grep_code";
const READ = "nyxs_read_file";
const FIND = "nyxs_find_files";
const LIST = "nyxs_list_folder";

/** The path scope of the call's reads (src-tauri/src/agent/scope.rs): the project and no more,
 *  whatever folders a session's own turns may reach. */
const SCOPE = "__voice_call__";

const SEARCH_HITS = 6;
const SEARCH_CHARS = 10_000;
const GREP_HITS = 40;
const GREP_CHARS = 8_000;
const READ_LINES = 250;
const READ_MAX_LINES = 600;
const READ_CHARS = 16_000;
const FIND_FILES = 60;
const LIST_CHARS = 6_000;

/** How to tell what was found. It goes in the tools' descriptions, which the assistant follows;
 *  in the call's opening note it went on for a minute. */
const ANSWER_SHORT =
  " Your answer is heard, not read: give what they asked in two or three short sentences, under 50 words in all, then stop. No list of files or cases, no side details: they ask if they want more.";

const PATH = "relative to the project, like \"src/lib\"";

export const CODE_TOOLS: LiveTool[] = [
  {
    name: SEARCH,
    description:
      "Searches the project's code by name and by meaning at once, and gives the passages that match best with their file and lines. Start here when the person asks how something works, where it is or what the code does and you don't know the file. Read only, and quick." + ANSWER_SHORT,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "A name, or a few words for what the code does. Words in the language the code is written in (usually English) find more." },
        path: { type: "string", description: `Optional folder, file or glob to search within, ${PATH}.` },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: GREP,
    description: "Finds every line of the project's files that matches a regular expression (Rust syntax), with its file and line number. For an exact name or text: where it is used, whether it exists. Read only, and quick." + ANSWER_SHORT,
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "The regular expression." },
        path: { type: "string", description: `Optional folder or file to search in, ${PATH}.` },
        glob: { type: "string", description: "Optional file filter, like \"*.ts\"." },
        ignore_case: { type: "boolean", description: "Upper and lower case count as the same." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  {
    name: READ,
    description: `Reads a text file of the project, with line numbers: ${READ_LINES} lines unless told otherwise. For a long file, read the lines a search pointed to.${ANSWER_SHORT}`,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The file, relative to the project, like \"src/main.ts\"." },
        offset: { type: "integer", description: "The line to start at, from 1." },
        limit: { type: "integer", description: `How many lines, up to ${READ_MAX_LINES}.` },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: FIND,
    description: "Finds files of the project by name, with a glob like \"**/*.test.ts\" or \"package.json\", the latest changed first.",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "The glob." },
        path: { type: "string", description: `Optional folder to look in, ${PATH}.` },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
  {
    name: LIST,
    description: "Lists what a folder of the project holds: its folders and files." + ANSWER_SHORT,
    input_schema: {
      type: "object",
      properties: { path: { type: "string", description: `The folder, ${PATH}. Leave it out for the project's own.` } },
      additionalProperties: false,
    },
  },
];

/** For the call's opening note: when to look by itself and when to hand the work over. */
export const CODE_TOOLS_NOTE =
  `You can read the project's code yourself: ${SEARCH} finds code by name or meaning, ${GREP} every line with an exact text, ${READ} reads a file, ${FIND} finds files by name and ${LIST} lists a folder. ` +
  "When the person asks something about the code (how it works, where something is, what a file does), look it up with them and answer from what you read, never from memory or a guess. Search before you ask them what they mean: their words are about this project, and what you find usually settles it. If it takes more than one look, say first, in a few words, that you are checking. " +
  "Explain it in plain spoken words: name the file or function that matters, and don't read out code, long paths or line numbers unless they ask. They only read: changes, commands, tests and long investigations go to Claude Code.";

const CODE_TOOL_NAMES = new Set(CODE_TOOLS.map((t) => t.name));

export const isCodeTool = (name: string): boolean => CODE_TOOL_NAMES.has(name);

const textOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A whole number of at least 1, also when the voice gives it as text. */
function countOf(v: unknown): number | undefined {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? Math.max(1, Math.round(n)) : undefined;
}

/** Runs one of CODE_TOOLS on the project in `folder`; throws with what to tell the assistant
 *  when it can't. */
export async function runCodeTool(name: string, input: Record<string, unknown>, folder: string | null): Promise<string> {
  if (!folder) throw new Error("There is no project folder open to read.");
  if (isCloudPath(folder)) throw new Error("This project is in the Nyxs cloud, and calls can't read it there.");
  // The folder's own rules, read before they are asked for.
  const rules = loadFileRules((await settingsFor(folder)).merged);
  const inputOf = (raw: string, abs: string) => ({ file_path: raw, resolved_path: abs, project_path: relativeTo(folder, abs) });
  // Nobody is asked in a call, so what a rule wants asked first stays closed, as what it denies.
  const closed = (abs: string, raw = abs, directory = false) =>
    checkPermission("Read", { ...inputOf(raw, abs), ...(directory ? { directory } : {}) }, "ask", rules) !== "allow";
  /** The path the voice gave, as a file or folder of the project it may read. */
  const open = (raw: string, directory: boolean): string => {
    let abs: string;
    try {
      abs = resolvePath(raw, folder);
    } catch {
      // Its own message tells the agents to have the folder added to the session, which doesn't
      // open it to the call.
      throw new Error(`${raw} is outside the project, and in a call you can only read the project's own files.`);
    }
    if (closed(abs, raw, directory)) throw new Error(`The person's permission rules keep ${raw} from being read in a call.`);
    return abs;
  };
  // Found paths are whole ones: as seen from the project they are shorter, and the same the
  // tools take.
  const root = folder.replace(/[\\/]+$/, "");
  const short = (line: string) => (relativeTo(root, line.slice(0, root.length + 2)) === null ? line : line.slice(root.length + 1));

  const path = textOf(input.path);
  if (name === SEARCH) {
    // The search wants it relative; a whole path inside the project is taken too.
    const within = (path && relativeTo(folder, path)) || path || undefined;
    const found = await searchCodeText(folder, { query: textOf(input.query), limit: SEARCH_HITS, path: within }, (rel) => closed(`${root}/${rel}`, rel));
    return truncateOutput(found, SEARCH_CHARS);
  }

  await invoke("agent_set_path_scope", { scope: SCOPE, roots: [folder] });
  if (name === READ) {
    if (!path) throw new Error("Say which file: its path.");
    const abs = open(path, false);
    if (IMAGE_EXT_RE.test(abs)) throw new Error(`${path} is an image, and calls can't see images.`);
    const range = await invoke<FileRange>("agent_read_file_range", {
      path: abs,
      offset: (countOf(input.offset) ?? 1) - 1,
      limit: Math.min(countOf(input.limit) ?? READ_LINES, READ_MAX_LINES),
      scope: SCOPE,
    });
    return formatReadRange(range, READ_CHARS);
  }
  if (name === LIST) {
    const entries = await invoke<string[]>("agent_list_dir", { path: path ? open(path, true) : folder, scope: SCOPE });
    return entries.length ? truncateOutput(entries.join("\n"), LIST_CHARS) : "The folder is empty.";
  }

  const pattern = textOf(input.pattern);
  if (!pattern) throw new Error("Say what to look for: `pattern`.");
  const at = path ? open(path, true) : folder;
  if (name === FIND) {
    const [found, note] = await Promise.all([
      invoke<string[]>("agent_glob", { pattern, cwd: folder, path: at, scope: SCOPE }),
      skippedNote(at, [pattern], SCOPE),
    ]);
    const hits = found.filter((abs) => !closed(abs)).map(short);
    if (!hits.length) return withNote("No files match.", note);
    const more = hits.length > FIND_FILES ? `\n… and ${hits.length - FIND_FILES} more: narrow the pattern to see them.` : "";
    return withNote(hits.slice(0, FIND_FILES).join("\n") + more, note);
  }
  if (name === GREP) {
    const glob = textOf(input.glob) || undefined;
    const [found, note] = await Promise.all([
      invoke<string>("agent_grep", { pattern, cwd: at, glob, outputMode: "content", caseInsensitive: input.ignore_case === true, headLimit: GREP_HITS, scope: SCOPE }),
      skippedNote(at, [glob], SCOPE),
    ]);
    // "--" parts groups of context lines, and here every match stands alone.
    const lines = withoutDeniedFiles(found, "content", (abs) => closed(abs)).split("\n").filter((l) => l !== "--").map(short);
    return withNote(truncateOutput(lines.join("\n"), GREP_CHARS), note);
  }
  throw new Error(`No tool called ${name}.`);
}
