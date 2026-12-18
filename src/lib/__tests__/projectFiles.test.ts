import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const files = new Map<string, string>();
const calls: string[] = [];

const inFolder = (dir: string) =>
  [...files.keys()]
    .filter((p) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes("/"))
    .map((p) => p.slice(dir.length + 1))
    .sort();

/** The backend over `files`, each answer in the shape the Rust command gives it. */
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push(cmd);
    const path = String(args.path);
    if (cmd === "agent_list_dir") return inFolder(path).map((n) => `${n}  (${files.get(`${path}/${n}`)!.length} B)`);
    if (cmd === "nyxs_read_text") return files.get(path) ?? "";
    if (cmd === "agent_read_text") return files.get(path) ?? null;
    if (cmd === "agent_read_memory") return "";
    if (cmd === "nyxs_markdown_files")
      return (args.dirs as string[]).map((dir) =>
        inFolder(dir)
          .filter((n) => n.toLowerCase().endsWith(".md"))
          .map((name) => ({ name, text: files.get(`${dir}/${name}`)! })),
      );
    return null;
  }),
}));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/home/me/" }));

let loadAgentFiles: typeof import("@/lib/agentFiles").loadAgentFiles;
let loadProjectMemoryBundle: typeof import("@/lib/skills").loadProjectMemoryBundle;

beforeAll(async () => {
  vi.stubGlobal("window", {
    __TAURI_INTERNALS__: { invoke: async () => null, transformCallback: () => 0 },
    __NYXS_HOME__: "/home/me",
    dispatchEvent: () => true,
  });
  ({ loadAgentFiles } = await import("@/lib/agentFiles"));
  ({ loadProjectMemoryBundle } = await import("@/lib/skills"));
});

beforeEach(() => {
  files.clear();
  calls.length = 0;
});

describe("agents and rules kept as files", () => {
  it("loads the project's agents and the user's, the project's first", async () => {
    files.set("/ws/.nyxs/agents/reviewer.md", "---\nname: reviewer\ndescription: Reviews\ntools: Read, Grep\n---\nReview it.");
    files.set("/ws/.nyxs/agents/empty.md", "  \n");
    files.set("/ws/.nyxs/agents/notes.txt", "not an agent");
    files.set("/home/me/.nyxs/agents/reviewer.md", "The user's own.");
    files.set("/home/me/.nyxs/agents/Writer.MD", "# Title\nWrites docs.");
    const agents = await loadAgentFiles("/ws/");
    expect(agents.map((a) => [a.name, a.source, a.dir])).toEqual([
      ["reviewer", "project", "/ws/.nyxs/agents"],
      ["Writer", "user", "/home/me/.nyxs/agents"],
    ]);
    expect(agents[0]).toMatchObject({ description: "Reviews", tools: ["Read", "Grep"], body: "Review it." });
    expect(agents[1].description).toBe("Writes docs.");
    expect(calls).toEqual(["nyxs_markdown_files"]);
  });

  it("adds the project's rules to its memory, in order", async () => {
    files.set("/ws/.nyxs/rules/b.md", "Rule B\r\nmore\r\n");
    files.set("/ws/.nyxs/rules/a.md", "Rule A");
    files.set("/ws/.nyxs/rules/blank.md", "\n");
    const { text, files: listed } = await loadProjectMemoryBundle("/ws");
    expect(text).toBe("## Rule: a.md\n\nRule A\n\n---\n\n## Rule: b.md\n\nRule B\nmore");
    expect(listed.map((f) => f.name)).toEqual(["/ws/.nyxs/rules/a.md", "/ws/.nyxs/rules/b.md"]);
    expect(calls.filter((c) => c === "nyxs_markdown_files" || c === "agent_list_dir")).toEqual(["nyxs_markdown_files"]);
  });
});
