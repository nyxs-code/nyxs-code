import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveHost } from "../live/liveCall";

let blocked = false;
vi.mock("@/lib/ipc", () => ({ invoke: vi.fn(async (command: string) => (command === "mic_blocked_by_system" ? blocked : null)) }));
// A call whose page can't open the microphone.
vi.mock("../live/liveCall", () => ({
  LiveCall: class {
    readonly chatId: string;
    readonly host: LiveHost;
    constructor(chatId: string, host: LiveHost) {
      this.chatId = chatId;
      this.host = host;
    }
    async start() {
      this.host.ended("no_mic");
    }
    end() {}
    setMuted() {}
  },
}));

const { startVoiceCall } = await import("../callEngine");
const { IDLE, getCallState, setCallState } = await import("../call");

beforeEach(() => setCallState(IDLE));

describe("a live call without a microphone", () => {
  it("says the system blocks it when it does", async () => {
    blocked = true;
    await startVoiceCall("chat");
    await vi.waitFor(() => expect(getCallState()).toMatchObject({ phase: "error", error: "mic-blocked" }));
  });

  it("says there is none otherwise", async () => {
    blocked = false;
    await startVoiceCall("chat");
    await Promise.resolve();
    expect(getCallState()).toMatchObject({ phase: "error", error: "no_mic" });
  });
});
