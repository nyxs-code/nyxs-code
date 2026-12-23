import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ipc", () => ({ invoke }));
vi.mock("@/lib/auth", () => ({ getCurrentUserId: () => "7" }));

import { ASSET_TOOLS } from "../assetLibraryTool";

const run = async (name: string, input: Record<string, unknown>) => {
  const tool = ASSET_TOOLS.find((t) => t.name === name)!;
  return (await tool.run(input, {} as never)).text;
};

beforeEach(() => void invoke.mockReset());

it("brings a Sketchfab model in one call, with the user's account and no browser", async () => {
  invoke.mockResolvedValue({ asset: { id: "sketchfab.chair", kind: "model", name: "Chair", tags: [], status: "pending", license: "CC-BY-4.0", credit: "Chair, de Ana", use: "<Model />" } });
  const text = await run("asset_import", { site: "sketchfab", ref: "abc123" });
  expect(invoke).toHaveBeenCalledWith("video_asset_library", { request: { action: "import", site: "sketchfab", ref: "abc123" }, userId: "7" });
  expect(text).toContain("PENDING");
  const told = JSON.stringify(ASSET_TOOLS.map((t) => [t.description, t.inputSchema]));
  expect(told).not.toMatch(/browser|\beval\b|\bscript\b/i);
});

it("says before picking one that Sketchfab lacks the token", async () => {
  const found = { polyhaven: [], sketchfab: [] };
  invoke.mockResolvedValue({ ...found, sketchfabToken: false });
  expect(await run("asset_web_search", { query: "chair" })).toContain("API token");
  invoke.mockResolvedValue({ ...found, sketchfabToken: true });
  expect(await run("asset_web_search", { query: "chair" })).not.toContain("API token");
});
