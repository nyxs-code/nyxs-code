import { beforeEach, describe, expect, it, vi } from "vitest";

// What each app's agents have, and are told: decided in agentFeatures.ts for every kind of agent.
const h = vi.hoisted(() => ({ video: false, settings: {} as Record<string, unknown>, registered: [] as { name: string; remove: boolean }[] }));
vi.mock("@/lib/appKind", () => ({ isVideoApp: () => h.video, appKind: () => (h.video ? "video" : "code") }));
vi.mock("@/lib/settingsRuntime", async (orig) => ({
  ...(await orig<typeof import("@/lib/settingsRuntime")>()),
  getMergedSnapshot: () => h.settings,
  settingsSnapshotFor: () => ({ merged: h.settings, perSource: {}, projectTrusted: true }),
}));
vi.mock("@/lib/ipc", async (orig) => ({
  ...(await orig<typeof import("@/lib/ipc")>()),
  invoke: vi.fn(async (cmd: string, args: { name: string; remove: boolean }) => {
    if (cmd === "agent_cli_register_mcp") h.registered.push({ name: args.name, remove: args.remove });
    return cmd === "mcp_bridge_start" ? { port: 1, token: "t" } : null;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined), emit: vi.fn(), emitTo: vi.fn() }));
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

const { buildTools } = await import("@/lib/agentTools");
const { loadVideoTools } = await import("@/lib/videoToolCatalog");
const { isDeferredLocalTool } = await import("@/lib/turnSupport");
const { hostedServersFor, syncAntigravityMcp, forgetAntigravityMcp } = await import("@/lib/mcpBridge");
const { hostedMcpHandler } = await import("@/lib/browserMcp");
const { hostedConnectors } = await import("@/lib/connectorsMcp");
const { antigravityDenyRules, grokDenyArgs, hasCommandRules } = await import("@/lib/agentRules");
const { buildSystemPromptBlocks, clearSystemPromptCache } = await import("@/lib/systemPrompt");
const { guideText } = await import("@/lib/cliGuide");
const { cliVideoAppPrompt } = await import("@/lib/prompts/videoApp");
const { aloneBridge, setSessionBridge } = await import("@/lib/sessionBridge");

const as = (app: "code" | "video") => {
  h.video = app === "video";
  clearSystemPromptCache();
};
// Everything the user can switch on is on: what an app doesn't have, no setting gives it.
const EVERYTHING = { allowPreview: true, allowComputerUse: true, allowMusic: true, allowWhatsApp: true, rag: { enabled: true }, workflow: { enabled: true }, lsp: { enabled: true } };
const toolNames = () => Object.keys(buildTools({ workspace: "/w", sessionKey: "chat", gate: async () => true, askUser: async () => null, runSubagent: async () => "" }));
const prompt = () => buildSystemPromptBlocks({ workspace: "/w", gitRepo: true, notesTools: true, planMode: true, confirmBeforeWrite: true, skillsListing: "- x", projectMemory: "Our brand is blue." }).join("\n");

/** What nothing told to Nyxs Video's agent may offer or mention as its own. */
const NOT_IN_VIDEO = /built-in browser|Preview panel|preview browser|BrowserNavigate|CreateSession|create_session|team-room|worktree|WhatsApp|ShowPane|show_pane|CreateArtifact|create_artifact|git-snapshot|pull request|codebase|software-engineering|coding tasks/i;

beforeEach(() => {
  h.settings = { ...EVERYTHING };
  h.registered = [];
  store.clear();
  setSessionBridge(aloneBridge("no", () => null));
  as("code");
});

describe("what each app's built-in agents have", () => {
  it("Nyxs Video: the video tools, files, commands and the web, and nothing of a coding session", async () => {
    as("video");
    await loadVideoTools();
    const names = toolNames();
    expect(names).toEqual(expect.arrayContaining(["VideoGuide", "VideoApply", "VideoAssetLibrary", "Read", "Write", "Edit", "Glob", "Grep", "Bash", "WebSearch", "WebFetch", "WritePlan", "TodoWrite", "AskUserQuestion"]));
    expect(names.filter((n) => /^(Browser|Git|Lsp)|^(Preview|Computer|Music|WhatsApp|ShowPane|retrieve_context|RetrieveContext|CreateSession|ListSessions|RoomPost|WrapUp|MarkChapter|CreateArtifact|ProposeTask|WritePdf)$/.test(n))).toEqual([]);
  });

  it("Nyxs Code: no video tool, whatever the settings say", () => {
    h.settings = { ...EVERYTHING, allowVideoTools: true };
    const names = toolNames();
    expect(names).toEqual(expect.arrayContaining(["BrowserNavigate", "Preview", "GitStatus", "Read", "Bash"]));
    // WatchVideo reads a file the user has; it isn't the editor.
    expect(names.filter((n) => n.startsWith("Video"))).toEqual([]);
  });

  it("keeps at hand, in Nyxs Video, the tools every edit starts with", () => {
    as("video");
    expect(isDeferredLocalTool("VideoSnapshot")).toBe(false);
    expect(isDeferredLocalTool("VideoBeats")).toBe(true);
  });
});

describe("what each app hosts for the agents with their own CLI", () => {
  it("only the video editor and the shared servers in Nyxs Video", () => {
    as("video");
    expect(hostedServersFor("/w", "chat")).toEqual(["nyxs-memory", "nyxs-video"]);
    expect(hostedConnectors().size).toBe(0);
  });

  it("everything but the video editor in Nyxs Code", () => {
    const servers = hostedServersFor("/w", "chat");
    expect(servers).toEqual(expect.arrayContaining(["nyxs-browser", "nyxs-sessions", "nyxs-artifacts", "nyxs-search", "nyxs-music"]));
    expect(servers).not.toContain("nyxs-video");
  });

  it("answers for the other app's server with no tools and no error", async () => {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "navigate", arguments: { url: "https://x.dev" } } };
    as("video");
    expect(await hostedMcpHandler("nyxs-browser")!(list)).toMatchObject({ result: { tools: [] } });
    expect(await hostedMcpHandler("nyxs-browser")!(call)).toHaveProperty("error");
    as("code");
    expect(await hostedMcpHandler("nyxs-video")!(list)).toMatchObject({ result: { tools: [] } });
  });
});

describe("Antigravity's config, which both apps write to", () => {
  const all = { browser: true, chatTools: true, video: true, notes: true };

  it("each app writes its own entries and the shared ones, and touches none of the other's", async () => {
    as("video");
    // The first start copies Nyxs Code's storage, with the note that it registered the browser.
    store.set("nyxs.antigravityMcp.v1", "stdio");
    expect(await syncAntigravityMcp({ ...all, browser: false })).toEqual({ browser: false, chatTools: true, video: true, notes: true });
    expect(h.registered.map((r) => r.name).sort()).toEqual(["nyxs-chat", "nyxs-memory", "nyxs-video"]);
    expect(h.registered.every((r) => !r.remove)).toBe(true);
    h.registered = [];
    await forgetAntigravityMcp();
    expect(h.registered.map((r) => r.name)).not.toContain("nyxs-browser");
  });

  it("Nyxs Code takes out the video entry it had before, once", async () => {
    store.set("nyxs.antigravityMcp.video.v1", "stdio");
    expect((await syncAntigravityMcp(all)).video).toBe(false);
    expect(h.registered).toContainEqual({ name: "nyxs-video", remove: true });
    h.registered = [];
    await syncAntigravityMcp(all);
    expect(h.registered.map((r) => r.name)).not.toContain("nyxs-video");
  });

  it("a turn without notes leaves the entry for the other app", async () => {
    await syncAntigravityMcp(all);
    h.registered = [];
    await syncAntigravityMcp({ ...all, notes: false });
    expect(h.registered.filter((r) => r.remove)).toEqual([]);
  });
});

describe("no browser in Nyxs Video", () => {
  it("refuses the commands that open one to the agents that don't ask", () => {
    as("video");
    expect(hasCommandRules("/w")).toBe(true);
    expect(antigravityDenyRules("/w")).toEqual(expect.arrayContaining(["execute_url(*)", "command(start)", "command(xdg-open)", "command(msedge)"]));
    expect(grokDenyArgs("/w")).toEqual(expect.arrayContaining(["Bash(Start-Process:*)", "Bash(npx playwright:*)"]));
  });

  it("changes nothing in Nyxs Code", () => {
    expect(hasCommandRules("/w")).toBe(false);
    expect(antigravityDenyRules("/w")).toEqual([]);
  });
});

describe("what each agent is told", () => {
  it("speaks of editing videos in Nyxs Video, and of nothing it lacks", () => {
    as("video");
    const text = prompt();
    expect(text).toContain("VideoGuide");
    expect(text).toContain("has no browser");
    expect(text).toContain("Our brand is blue.");
    expect(text).not.toMatch(NOT_IN_VIDEO);
    for (const cli of ["grok", "antigravity"] as const) {
      const guide = guideText(cli, { browser: false, sessions: false, video: true, chatTools: true, inlineVisuals: false, artifacts: false });
      expect(guide).toContain("Nyxs Video");
      expect(guide).not.toMatch(NOT_IN_VIDEO);
    }
    expect(cliVideoAppPrompt((tool) => tool)).not.toMatch(NOT_IN_VIDEO);
  });

  it("doesn't mention the video editor in Nyxs Code", () => {
    expect(prompt()).not.toMatch(/Nyxs Video|video editor|VideoGuide/);
    expect(guideText("grok", { browser: true, sessions: true, chatTools: true })).not.toMatch(/Nyxs Video|nyxs-video/);
  });
});

describe("the guide of the editor", () => {
  it("tells the agent of nothing it lacks", async () => {
    const { default: guide } = await import("@/lib/video/skill/video.md?raw");
    expect(guide).toContain("there is no browser here");
    expect(guide).not.toMatch(/built-in browser|in its own window|Nyxs' window|Nyxs Code/);
  });
});
