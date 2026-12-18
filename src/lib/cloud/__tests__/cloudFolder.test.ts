import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import type { CloudSendEnv } from "@/lib/cloud/cloudSend";

type Start = (payload: SendPayload, shown: string | undefined, workspace: string, env: CloudSendEnv) => Promise<boolean>;
const fake = vi.hoisted(() => ({ start: null as unknown as Start }));
vi.mock("@/lib/cloud/cloudSend", () => ({ startInCloud: (...a: Parameters<Start>) => fake.start(...a) }));

const { openFolderSession, startFolderSession } = await import("@/lib/cloud/cloudFolder");

const FOLDER = "cloud://home/nyxs/projects/app";
const ask = { title: "Avisos", message: "Revisa los avisos", model: "anthropic:opus", effort: "low", permissionMode: "plan" } as const;
let env: CloudSendEnv;
beforeEach(() => {
  env = { settings: {}, effectiveModel: "other", permissionMode: "ask", effort: "high", fileCommands: [], newId: () => "new-one", open: vi.fn(), close: vi.fn(), refill: vi.fn(), failed: vi.fn() } as unknown as CloudSendEnv;
});

describe("a session the app starts in a folder of the cloud computer", () => {
  it("goes there with its own model, effort and mode, and opens", async () => {
    const marked = vi.fn();
    fake.start = vi.fn(async (_p, _s, _w, e: CloudSendEnv) => {
      e.open(e.newId());
      return true;
    });
    await openFolderSession(ask, FOLDER, env, marked);
    expect(fake.start).toHaveBeenCalledWith(expect.objectContaining({ message: ask.message, model: ask.model }), undefined, FOLDER, expect.objectContaining({ title: "Avisos", effectiveModel: ask.model, effort: "low", permissionMode: "plan" }));
    expect(marked).toHaveBeenCalledWith("new-one");
    expect(env.open).toHaveBeenCalledWith("new-one");
  });

  it("started by an agent, leaves the screen as it is", async () => {
    fake.start = async (_p, _s, _w, e) => {
      e.open(e.newId());
      return true;
    };
    expect(await startFolderSession(ask, FOLDER, env)).toEqual({ id: "new-one" });
    expect(env.open).not.toHaveBeenCalled();
  });

  it("tells the agent why it couldn't, and touches no draft", async () => {
    fake.start = async (p, _s, _w, e) => {
      e.open(e.newId());
      e.failed({ kind: "refused", code: "daily_limit", limit: 300 });
      e.refill(p, null);
      return true;
    };
    expect(await startFolderSession(ask, FOLDER, env)).toEqual({ refused: expect.stringContaining("300") });
    expect(env.refill).not.toHaveBeenCalled();
    expect(env.failed).not.toHaveBeenCalled();
  });

  it("leaves a scheduled task's prompt out of the chat box when it can't start, and says why", async () => {
    fake.start = async (p, _s, _w, e) => {
      e.failed({ kind: "refused", code: "daily_limit", limit: 300 });
      e.refill(p, null);
      return true;
    };
    await openFolderSession(ask, FOLDER, env, vi.fn());
    expect(env.failed).toHaveBeenCalledTimes(1);
    expect(env.refill).not.toHaveBeenCalled();
    await openFolderSession(ask, FOLDER, env);
    expect(env.refill).toHaveBeenCalledTimes(1);
  });

  it("never passes for started when the cloud didn't take it", async () => {
    fake.start = async () => false;
    expect(await startFolderSession(ask, FOLDER, env)).toEqual({ refused: expect.any(String) });
    await openFolderSession(ask, FOLDER, env);
    expect(env.failed).toHaveBeenCalledWith({ kind: "refused", code: "not_started" });
  });
});
