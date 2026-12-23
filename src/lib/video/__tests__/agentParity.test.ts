// The user's rule: the agent of the chat can do everything a person can do in Nyxs Video, with the same result. This
// reads the interface and compares it with `agentParity.ts`, so a new button without its way for the agent fails here.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emitTo: vi.fn(async () => undefined) }));

import { LIBRARY_TABS } from "@/components/video/library/libraryTab";
import { APP_PAGES, VIDEO_PAGES } from "@/components/videoApp/settings/videoSettingsNav";
import { VIDEO_TOOLS } from "@/lib/videoTools";
import { VIEW_TOOLS_OPEN } from "../appCommands";
import { editorCommand, EDITOR_COMMANDS } from "../commands";
import { INSPECTOR_TABS } from "../inspectorFocus";
import { DEFAULT_VIDEO_SETTINGS } from "../videoSettings";
import { SETTINGS_PAGES, WINDOW_PAGES } from "../windowShell";
import { DOES, EDITS, INSIDE_A_NOTICE, INVOKES, PLAYER, PLUMBING, STORE, USER_ONLY } from "./agentParity";

const ROOT = join(__dirname, "../../../components");

function filesIn(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === "__tests__" ? [] : filesIn(path);
      return /\.tsx?$/.test(name) ? [path] : [];
    });
}

/** Without comments, with the lines where they were. */
const bare = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

const sources = [join(ROOT, "video"), join(ROOT, "videoApp")]
  .flatMap(filesIn)
  .map((path) => ({ file: path.slice(ROOT.length + 1).replace(/\\/g, "/"), code: bare(readFileSync(path, "utf8").replace(/\r\n/g, "\n")) }));

/** A function called so does something. */
const VERB =
  /^(set|open|close|start|stop|cancel|retry|recover|discard|delete|remove|rename|save|make|create|put|add|apply|restore|move|free|accept|request|try|hear|swap|toggle|edit|commit|install|adopt|convert|duplicate|reveal|upload|connect|disconnect|clear|dismiss|run|load|render|import|export|write|split|cut|insert|place|replace|improve|search|find|look|transcribe|translate|record|generate|undo|redo|view|bring|flush|ask|pick|choose|refresh|reset|draw|send|keep|forget|tell|note)(?=[A-Z]|$)/;

const HOW = "Give the agent the same action (best: a command of src/lib/video/commands.ts that both run, or its tool on the same function) and say which in src/lib/video/__tests__/agentParity.ts.";

const tools = new Map(VIDEO_TOOLS.map((t) => [t.name, t]));

/** Why a way leads nowhere, or null. */
function problem(way: string): string | null {
  const at = way.indexOf(":");
  const [head, tail] = at < 0 ? [way, ""] : [way.slice(0, at), way.slice(at + 1)];
  if (head === "user") return tail in USER_ONLY ? null : `"${tail}" isn't among what only the user does`;
  if (head === "editor") return editorCommand(tail) ? null : `there is no editor command "${tail}"`;
  const tool = tools.get(head);
  if (!tool) return `there is no video tool "${head}"`;
  if (!tail) return null;
  const { properties } = tool.inputSchema as { properties: Record<string, { enum?: unknown[] }> };
  return tail in properties || properties.action?.enum?.includes(tail) ? null : `${head} has no action or field "${tail}"`;
}

const every = (x: string | string[]) => (Array.isArray(x) ? x : [x]);

/** Names that aren't in any of the lists, with where they are. */
const unknown = (found: Map<string, string[]>, ...lists: Record<string, unknown>[]) =>
  [...found].filter(([name]) => !lists.some((l) => name in l)).map(([name, where]) => `${name} (${[...new Set(where)].join(", ")})`);

/** Lines of a list that nothing uses any more. */
const unused = (list: Record<string, unknown>, ...found: Map<string, string[]>[]) => Object.keys(list).filter((name) => !found.some((f) => f.has(name)));

function collect(pattern: RegExp, only: (file: string) => boolean = () => true): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const { file, code } of sources) {
    if (!only(file)) continue;
    for (const m of code.matchAll(pattern)) found.set(m[1], [...(found.get(m[1]) ?? []), file]);
  }
  return found;
}

/** Edits that don't say what they are. */
const ANONYMOUS = ["apply", "commit", "beginGesture", "updateGesture"];
const store = collect(/\btimelineActions\.(\w+)/g);
for (const name of ANONYMOUS) store.delete(name);

const imported = new Map<string, string[]>();
for (const { file, code } of sources) {
  for (const m of code.matchAll(/import\s+(?!type\b)(?:\w+\s*,\s*)?\{([^}]*)\}\s+from\s+"@\/lib\/video\/[^"]+"/g)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0];
      if (name && !name.startsWith("type ") && VERB.test(name)) imported.set(name, [...(imported.get(name) ?? []), file]);
    }
  }
}
const player = collect(/\bactions\.(\w+)/g, (file) => file === "video/PlayerPane.tsx" || file === "video/VideoEditor.tsx");
const invoked = collect(/\binvoke(?:<[^(]*>)?\(\s*"([^"]+)"/g);

describe("everything the interface does, the agent can do", () => {
  it("each edit of the document has its way, by its place", () => {
    const wrong: string[] = [];
    const seen = new Set<string>();
    for (const { file, code } of sources) {
      const lines = [...code.matchAll(/\btimelineActions\.(?:apply|commit|updateGesture)\b|\b(?:updateGesture|editProject)\(/g)].map((m) => code.slice(0, m.index).split("\n").length);
      if (!lines.length) continue;
      seen.add(file);
      const ways = EDITS[file] ?? [];
      if (ways.length !== lines.length) wrong.push(`${file} has ${lines.length} edits (lines ${lines.join(", ")}) and agentParity.ts says how the agent does ${ways.length}`);
    }
    expect(wrong, HOW).toEqual([]);
    expect(Object.keys(EDITS).filter((file) => !seen.has(file)), "Files that edit nothing now: take them out of EDITS.").toEqual([]);
  });

  it("each function it uses of the store, of src/lib/video, of the player and of the backend has its way", () => {
    expect(unknown(store, STORE), HOW).toEqual([]);
    expect(unknown(imported, DOES, PLUMBING), HOW).toEqual([]);
    expect(unknown(player, PLAYER, PLUMBING), HOW).toEqual([]);
    expect(unknown(invoked, INVOKES, PLUMBING), HOW).toEqual([]);
  });

  it("the lists have nothing left over", () => {
    expect([...unused(STORE, store), ...unused(DOES, imported), ...unused(PLAYER, player), ...unused(INVOKES, invoked), ...unused(PLUMBING, imported, player, invoked)]).toEqual([]);
    const twice = Object.keys(PLUMBING).filter((name) => name in DOES || name in PLAYER || name in INVOKES);
    expect(twice, "Either the agent has a way or it's plumbing.").toEqual([]);
  });

  it("each way exists: a tool with that action or field, or a command", () => {
    const ways = [STORE, DOES, PLAYER, INVOKES].flatMap((list) => Object.values(list)).concat(Object.values(EDITS).flat()).flatMap(every);
    expect([...new Set(ways)].map(problem).filter(Boolean)).toEqual([]);
  });

  it("only four things are left to the user", () => {
    expect(Object.keys(USER_ONLY)).toEqual(["record", "publish", "account", "permissions"]);
  });
});

describe("whatever can be opened, the agent opens", () => {
  it("the window's pages, Settings' pages and the panels' tabs", () => {
    expect(editorCommand("app.page")?.args).toBe(`{page: ${WINDOW_PAGES.map((p) => `"${p}"`).join("|")}}`);
    expect(Object.values(SETTINGS_PAGES).sort()).toEqual([...VIDEO_PAGES, ...APP_PAGES].sort());
    const view = tools.get("set_view")!.inputSchema.properties as Record<string, { enum?: string[] }>;
    expect(view.media_tab.enum).toEqual([...LIBRARY_TABS]);
    expect(view.inspector_tab.enum).toEqual([...INSPECTOR_TABS]);
  });

  it("the tools the start's quick actions leave ready, and the panels that open on request", () => {
    const opening = sources.find((s) => s.file === "video/editorOpening.ts")!.code;
    const names = (type: string) => [...opening.match(new RegExp(`export type ${type} = ([^;]+);`))![1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
    // Opening "cover" adds the area: that's `frame`.
    const wanted = [...new Set([...names("EditorTool"), ...names("EditorPanel")])].filter((name) => name !== "cover");
    expect(wanted.filter((name) => !(VIEW_TOOLS_OPEN as readonly string[]).includes(name))).toEqual([]);
  });

  it("every setting of Nyxs Video is one of settings.set's, but the one only the user changes", async () => {
    const read = await editorCommand("settings.read")!.run!({ ctx: {}, input: {}, host: {} as never });
    const told = Object.keys(JSON.parse(read) as object);
    const flat = Object.entries(DEFAULT_VIDEO_SETTINGS).flatMap(([key, value]) => (value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).map((k) => `${key}${k[0].toUpperCase()}${k.slice(1)}`) : [key]));
    const camel = told.map((key) => key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()));
    expect(flat.filter((key) => !camel.includes(key))).toEqual(["permissionMode"]);
    const { args } = editorCommand("settings.set")!;
    expect(told.filter((key) => !args.includes(`${key}?`))).toEqual([]);
  });

  it("the registry has each command once, and says what it takes", () => {
    const ids = EDITOR_COMMANDS.map((c) => c.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(EDITOR_COMMANDS.filter((c) => !c.title || !c.args.startsWith("{") || (!c.edit && !c.run)).map((c) => c.id)).toEqual([]);
  });
});

describe("whatever the window says, the agent reads", () => {
  it("each notice and error has its role, which is how app.state and snapshot find it", () => {
    const LOUD = /<(?:p|div|span)\b[^>]*(?:bg-red-500\/10|bg-amber-500\/10|text-danger\b|text-red-600)/;
    const wrong: string[] = [];
    for (const { file, code } of sources) {
      const lines = code.split("\n").flatMap((line, i) => (LOUD.test(line) && !/\brole=/.test(line) ? [i + 1] : []));
      if (lines.length !== (INSIDE_A_NOTICE[file] ?? 0)) wrong.push(`${file}: lines ${lines.join(", ") || "none"}, ${INSIDE_A_NOTICE[file] ?? 0} expected`);
    }
    expect(wrong, 'Give the element role="alert" or role="status". Only when its parent has it, count it in INSIDE_A_NOTICE.').toEqual([]);
  });
});
