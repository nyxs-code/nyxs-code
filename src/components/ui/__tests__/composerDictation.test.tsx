// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TOGGLE_DICTATION_EVENT } from "@/lib/keyBindings";

// The real dictation and the real box, over a service the test speaks for.
type Message = { type: string; data?: string };
let hear: (m: Message) => void = () => {};
let atClose: Message[] = [];
let opened = 0;
vi.mock("@/lib/claudeVoice/socket", () => ({
  VoiceSocket: class {
    onMessage: (m: Message) => void;
    constructor(handlers: { onMessage: (m: Message) => void }) {
      this.onMessage = handlers.onMessage;
      hear = this.onMessage;
    }
    async open() { opened++; }
    sendAudio() {}
    close() {}
    send(m: Message) { if (m.type === "CloseStream") for (const last of atClose) this.onMessage(last); }
  },
}));
vi.mock("@/lib/claudeVoice/audio", async (original) => ({
  ...(await original<object>()),
  VoiceMic: class { async start() {} stop() {} level() { return 0; } },
}));

const { ClaudeChatInput } = await import("@/components/ui/claude-style-chat-input");

const env = globalThis as { ResizeObserver?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
beforeAll(() => {
  env.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  // React renders when it would in the app: `act` would commit each message by itself.
  env.IS_REACT_ACT_ENVIRONMENT = false;
});
afterAll(() => { env.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(cleanup);

function composer(draftKey: string) {
  const sent: string[] = [];
  const { container } = render(
    <ClaudeChatInput models={[{ id: "m1", name: "Model" }] as never} selectedModel="m1" onModelChange={() => {}} onSendMessage={(p) => { sent.push(p.message); }} draftKey={draftKey} voiceChatId="chat" />,
  );
  const box = container.querySelector("textarea")!;
  const root = container.querySelector("div[data-composer]")!;
  const toggle = () => root.dispatchEvent(new CustomEvent(TOGGLE_DICTATION_EVENT));
  const placeholder = box.placeholder;
  const start = async () => {
    const before = opened;
    toggle();
    await waitFor(() => expect(opened).toBe(before + 1));
    await waitFor(() => expect(document.activeElement).toBe(box));
  };
  const idle = () => waitFor(() => expect(box.placeholder).toBe(placeholder));
  return { box, sent, start, stop: toggle, idle };
}

describe("dictating into the chat box", () => {
  it("doesn't bring back a message already sent when its words came with the send", async () => {
    const { box, sent, start, idle } = composer("dictation-sent");
    await start();
    atClose = [{ type: "TranscriptText", data: "Haz commit." }, { type: "TranscriptEndpoint" }];
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    await waitFor(() => expect(sent).toEqual(["Haz commit."]));
    await idle();
    expect(box.value).toBe("");
    await start();
    hear({ type: "TranscriptInterim", data: "otra cosa" });
    await waitFor(() => expect(box.value).not.toBe(""));
    expect(box.value).toBe("otra cosa");
  });

  it("adds a second dictation after the first one, once", async () => {
    const { box, start, stop, idle } = composer("dictation-twice");
    await start();
    hear({ type: "TranscriptInterim", data: "primera frase" });
    await waitFor(() => expect(box.value).toBe("primera frase"));
    atClose = [{ type: "TranscriptText", data: "Primera frase." }, { type: "TranscriptEndpoint" }];
    stop();
    await waitFor(() => expect(box.value).toBe("Primera frase."));
    await idle();
    await start();
    expect(box.value).toBe("Primera frase.");
    hear({ type: "TranscriptInterim", data: "y la segunda" });
    await waitFor(() => expect(box.value).toBe("Primera frase. y la segunda"));
  });
});
