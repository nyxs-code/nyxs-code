import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ calls: [] as [string, unknown][], faces: async (): Promise<unknown> => ({ frames: [] }), shots: async (): Promise<unknown> => ({ cuts: [2, 9], fades: [5] }) }));
vi.mock("@/lib/ipc", () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    fake.calls.push([cmd, args.jobId]);
    return cmd === "video_reframe_detect" ? fake.faces() : cmd === "video_shots" ? fake.shots() : undefined;
  },
}));

import { cancelReframe, lookForFaces } from "@/lib/video/reframeApi";

const request = { assetId: "a", fromMs: 1000, toMs: 12_000, fps: 4 };
beforeEach(() => {
  fake.calls.length = 0;
  Object.assign(fake, { faces: async () => ({ frames: [] }), shots: async () => ({ cuts: [2, 9], fades: [5] }) });
});

it("brings the faces with where the footage changes shot", async () => {
  expect(await lookForFaces("w", "p", request, "j")).toEqual({ frames: [], cuts: [2000, 5000, 9000] });
});

it("does without the cuts when they can't be looked for", async () => {
  fake.shots = () => Promise.reject(new Error("x"));
  expect(await lookForFaces("w", "p", request, "j")).toEqual({ frames: [] });
});

it("stops both, and the cuts when the faces fail", async () => {
  await cancelReframe("j");
  expect(fake.calls).toEqual([["video_tool_cancel", "j"], ["video_tool_cancel", "j-cuts"]]);
  fake.faces = () => Promise.reject(new Error("no detector"));
  await expect(lookForFaces("w", "p", request, "j")).rejects.toThrow("no detector");
  expect(fake.calls).toContainEqual(["video_tool_cancel", "j-cuts"]);
});
