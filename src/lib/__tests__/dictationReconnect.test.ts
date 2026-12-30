import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sockets: FakeSocket[] = [];
let refuse = false;
let frame: (pcm: ArrayBuffer) => void = () => {};

interface Handlers { onMessage: (m: Record<string, unknown>) => void; onClose: (code: number) => void }
class FakeSocket {
  audio: ArrayBuffer[] = [];
  handlers: Handlers;
  constructor(handlers: Handlers) { this.handlers = handlers; sockets.push(this); }
  async open() { if (refuse) throw new Error("unreachable"); }
  send(m: { type: string }) { if (m.type === "CloseStream") this.handlers.onMessage({ type: "TranscriptEndpoint" }); }
  sendAudio(pcm: ArrayBuffer) { this.audio.push(pcm); }
  close() {}
  hear(data: string) { this.handlers.onMessage({ type: "TranscriptInterim", data }); }
}
vi.mock("@/lib/claudeVoice/socket", () => ({ VoiceSocket: FakeSocket }));
vi.mock("@/lib/claudeVoice/audio", () => ({
  VOICE_RATE: 16000,
  VoiceMic: class {
    async start(onFrame: (pcm: ArrayBuffer) => void) { frame = onFrame; }
    stop() {}
    level() { return 0; }
  },
}));
vi.mock("@/lib/auth", () => ({ AUTH_BASE: "https://test", getToken: async () => "t", checkSession: async () => {} }));

const { ClaudeDictation } = await import("@/lib/claudeVoice/dictation");

beforeEach(() => { vi.useFakeTimers(); sockets.length = 0; refuse = false; });
afterEach(() => { vi.useRealTimers(); });

describe("Claude's dictation when the service drops the socket in a pause", () => {
  it("opens another one, sends it the audio that waited and keeps the words heard", async () => {
    const texts: string[] = [];
    const lost = vi.fn();
    const d = new ClaudeDictation((t) => texts.push(t), lost);
    await d.start();
    sockets[0].hear("revisa el login");
    sockets[0].handlers.onClose(1000);
    const said = new ArrayBuffer(2);
    frame(said);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].audio).toEqual([said]);
    sockets[1].hear("y el registro");
    expect(texts.at(-1)).toBe("revisa el login y el registro");
    expect(await d.stop()).toBe("revisa el login y el registro");
    expect(lost).not.toHaveBeenCalled();
  });

  it("says it was lost, with the words heard, when no socket opens", async () => {
    const lost = vi.fn();
    const d = new ClaudeDictation(() => {}, lost);
    await d.start();
    sockets[0].hear("revisa el login");
    refuse = true;
    sockets[0].handlers.onClose(1006);
    await vi.advanceTimersByTimeAsync(5000);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(await d.stop()).toBe("revisa el login");
  });

  it("opens no other socket once cancelled", async () => {
    const d = new ClaudeDictation(() => {});
    await d.start();
    sockets[0].handlers.onClose(1000);
    d.cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets).toHaveLength(1);
  });
});
