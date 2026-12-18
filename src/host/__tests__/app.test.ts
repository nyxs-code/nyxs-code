// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NyxsSettings } from "@/lib/settingsRuntime";

const fake = vi.hoisted(() => ({
  written: [] as unknown[],
  merged: {} as Record<string, unknown>,
  permit: "granted",
  secrets: {} as Record<string, string>,
}));
vi.mock("@/lib/settingsRuntime", async (real) => ({
  ...(await real<object>()),
  settingsFor: async () => ({ merged: fake.merged }),
  updateSettingsForSource: async (source: string, change: NyxsSettings) => void fake.written.push([source, change]),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@/lib/commandPermits", () => ({ permitCommand: async () => fake.permit }));
vi.mock("@/lib/secureStore", async (real) => ({
  ...(await real<object>()),
  getSecret: async (account: string) => fake.secrets[account] ?? null,
  setSecret: async () => {},
}));

import { createHostApp, prepareMessage } from "../app";
import type { MessageFile } from "../protocol";

const { app } = createHostApp(() => {});
const bytes = (text: string) => new Uint8Array(new TextEncoder().encode(text));
const base64 = (text: string) => btoa(String.fromCharCode(...bytes(text)));
const message = (text: string, files: MessageFile[] = []) => ({ type: "message" as const, session: "s1", id: "m1", text, files });

// jsdom's files can only be read with a FileReader.
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return new Promise<ArrayBuffer>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(this);
  });
};

beforeEach(() => {
  fake.written = [];
  fake.merged = {};
  fake.permit = "granted";
  fake.secrets = {};
});

describe("what the user sends", () => {
  it("pictures go to the model whole and to the app by their id, and texts inside the message", async () => {
    const out = await prepareMessage(
      message("look at these", [
        { id: "f1", name: "a.png", type: "image/png", bytes: bytes("one") },
        { id: "f2", name: "a.png", type: "image/png", bytes: bytes("two") },
        { id: "f3", name: "notes.txt", type: "text/plain", bytes: bytes("año 🦝") },
      ]),
      null,
    );
    expect(out.message.images).toEqual([
      { mediaType: "image/png", name: "a.png", dataUrl: `data:image/png;base64,${base64("one")}`, fid: "f1" },
      { mediaType: "image/png", name: "a.png", dataUrl: `data:image/png;base64,${base64("two")}`, fid: "f2" },
    ]);
    expect(out.message.documents).toMatchObject([{ name: "notes.txt", text: "año 🦝", fid: "f3" }]);
    expect(out.modelText).toContain("año 🦝");
    expect(out.modelImages).toHaveLength(2);
    expect(out.message.content).toBe("look at these");
    await expect(prepareMessage(message("x", [{ id: "f1", name: "a.png", type: "image/png" }]), null)).rejects.toThrow("didn't arrive");
  });

  it("a command is shown as it was written and goes to the model in full", async () => {
    const out = await prepareMessage(message("/commit only the docs"), null);
    expect(out.message.content).toBe("/commit only the docs");
    expect(out.modelText.length).toBeGreaterThan(100);
    expect((await prepareMessage(message("/nothing like it"), null)).modelText).toBe("/nothing like it");
  });
});

describe("a turn's settings", () => {
  const start = {
    settings: {
      providers: { anthropic: { enabled: ["anthropic:claude-x"], apiKey: "never from here" } },
      nyxs: { permissions: { deny: ["Bash(rm:*)"] }, allowPreview: true, rag: { enabled: true } },
    },
  };

  it("the user's, without what a computer with no screen can't do, written once", async () => {
    fake.secrets["provider:anthropic"] = "sk-1";
    const { settings, modelId } = await app.settings(start, "anthropic:claude-x");
    expect(modelId).toBe("anthropic:claude-x");
    expect(settings.anthropic.apiKey).toBe("sk-1");
    await app.settings(start, "anthropic:claude-x");
    expect(fake.written).toHaveLength(1);
    expect(fake.written[0]).toEqual(["user", expect.objectContaining({ permissions: { deny: ["Bash(rm:*)"] }, allowPreview: false, allowComputerUse: false, rag: { enabled: false } })]);
    expect(JSON.stringify(localStorage)).not.toContain("sk-1");
  });

  it("says what is missing: the key, or the model", async () => {
    await expect(app.settings(start, "anthropic:claude-x")).rejects.toMatchObject({ name: "MissingKeyError" });
    await expect(app.settings(start, "nobody:x")).rejects.toThrow("nobody:x");
    await expect(app.settings({}, null)).rejects.toThrow("No model");
  });
});

describe("what isn't in the cloud", () => {
  it("isn't offered to the agent, which is told", async () => {
    const { sessionToolsFor } = await import("@/lib/sessionTools");
    const { setSessionBridge } = await import("@/lib/sessionBridge");
    const { guideText } = await import("@/lib/cliGuide");
    const { cachedNyxsMemory } = await import("@/lib/preflight");
    const before = [sessionToolsFor("s1").map((t) => t.name), guideText("grok", { sessions: true, browser: false, video: false, chatTools: false } as never)] as const;
    createHostApp(() => undefined).attach({ sessions: new Map() } as never);
    try {
      const names = sessionToolsFor("s1").map((t) => t.name);
      expect(names).toContain("MarkChapter");
      for (const other of ["CreateSession", "ListSessions", "SendToSession", "ProposeTask", "ProposeGoal", "RoomPost"]) {
        expect(before[0]).toContain(other);
        expect(names).not.toContain(other);
      }
      const guide = guideText("grok", { sessions: true, artifacts: false, browser: false, video: false, chatTools: false } as never);
      expect(before[1]).toContain("create_session");
      expect(guide).not.toContain("create_session");
      expect(await cachedNyxsMemory("/ws")).toContain("the user's cloud computer");
    } finally {
      setSessionBridge(null);
    }
  });
});

describe("permissions", () => {
  it("nothing is asked; what a rule denies, and what plan mode doesn't do, stays denied", async () => {
    expect(await app.gate("/ws", "auto", "Bash", { command: "npm publish" })).toBe(true);
    expect(await app.gate("/ws", "plan", "Write", { file_path: "/ws/a", content: "x" })).toBe(false);
    fake.merged = { permissions: { deny: ["Bash(npm publish:*)"] } };
    expect(await app.gate("/ws", "auto", "Bash", { command: "npm publish" })).toBe(false);
    fake.merged = {};
    fake.permit = "denied"; // by Rust, for what a script it runs does
    expect(await app.gate("/ws", "auto", "Bash", { command: "./deploy.sh" })).toBe(false);
  });

  it("efforts are the app's own", () => {
    expect([app.effort("xhigh"), app.effort("high"), app.effort("nonsense"), app.effort(null)]).toEqual(["extra", "high", undefined, undefined]);
  });
});
