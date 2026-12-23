import { describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (..._args: unknown[]) => null);
vi.mock("@/lib/ipc", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

const { describeSteps, logStartupSteps, startupStep } = await import("@/lib/startupSteps");

describe("what the start-up waits for", () => {
  it("is one line, in the order it began", () => {
    expect(describeSteps([{ name: "keys", from: 40.4, to: 90.6 }, { name: "language", from: 3, to: 8 }])).toBe("[startup] before drawing: language 3-8, keys 40-91 (ms since the page opened)");
  });

  it("changes neither what a step gives nor how it fails", async () => {
    logStartupSteps();
    expect(invoke).not.toHaveBeenCalled();
    const work = Promise.resolve("es");
    expect(startupStep("language", work)).toBe(work);
    const failing = Promise.reject(new Error("no keychain"));
    await expect(startupStep("keys", failing)).rejects.toThrow("no keychain");
    await work;
    logStartupSteps();
    expect(invoke).toHaveBeenCalledWith("nyxs_log_frontend", { level: "info", message: expect.stringMatching(/language \d+-\d+, keys \d+-\d+/) });
  });
});
