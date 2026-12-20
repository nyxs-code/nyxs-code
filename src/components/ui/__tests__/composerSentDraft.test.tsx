// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { TOGGLE_DICTATION_EVENT } from "@/lib/keyBindings";
import { loadDraft, saveDraft } from "@/components/ui/chat-input/storage";

type Message = { type: string; data?: string };
let atClose: Message[] = [];
let opened = 0;
vi.mock("@/lib/claudeVoice/socket", () => ({
  VoiceSocket: class {
    onMessage: (m: Message) => void;
    constructor(handlers: { onMessage: (m: Message) => void }) { this.onMessage = handlers.onMessage; }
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
  // React renders when it would in the app: `act` would commit each change by itself.
  env.IS_REACT_ACT_ENVIRONMENT = false;
});
afterAll(() => { env.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(cleanup);

const NEW = "new:C:/app";
const pasted = { id: "p1", content: "un informe largo", timestamp: new Date() };

/** The new-session box gives way to the chat's as soon as its message is sent: another composer, or
 *  the same one with the chat's draft. */
function App({ sameBox, onSent, sendLate }: { sameBox: boolean; onSent: (text: string) => void; sendLate: boolean }) {
  const [chat, setChat] = useState<string | null>(null);
  const key = chat ?? NEW;
  return (
    <ClaudeChatInput
      key={sameBox ? "box" : key}
      models={[{ id: "m1", name: "Model" }] as never}
      selectedModel="m1"
      onModelChange={() => {}}
      onSendMessage={async (p) => {
        onSent(p.message);
        if (sendLate) await Promise.resolve();
        setChat("chat-1");
      }}
      draftKey={key}
      voiceChatId="chat"
    />
  );
}

describe.each([["another box", false], ["the same box", true]])("the new session's draft once its message opens the chat in %s", (_name, sameBox) => {
  it("is empty after Enter", async () => {
    saveDraft(NEW, { message: "revisa este error", files: [], pastedContent: [pasted] as never, elements: [] });
    const sent: string[] = [];
    const { container } = render(<App sameBox={sameBox} onSent={(t) => sent.push(t)} sendLate={false} />);
    fireEvent.keyDown(container.querySelector("textarea")!, { key: "Enter", keyCode: 13 });
    await waitFor(() => expect(container.querySelector("textarea")!.value).toBe(""));
    expect(sent).toEqual(["revisa este error"]);
    expect(loadDraft(NEW)).toBeNull();
    expect(loadDraft("chat-1")).toBeNull();
  });

  it("is empty after a dictation sent with Enter", async () => {
    saveDraft(NEW, { message: "revisa", files: [], pastedContent: [pasted] as never, elements: [] });
    const sent: string[] = [];
    const { container } = render(<App sameBox={sameBox} onSent={(t) => sent.push(t)} sendLate />);
    const box = container.querySelector("textarea")!;
    const before = opened;
    container.querySelector("div[data-composer]")!.dispatchEvent(new CustomEvent(TOGGLE_DICTATION_EVENT));
    await waitFor(() => expect(opened).toBe(before + 1));
    await waitFor(() => expect(document.activeElement).toBe(box));
    atClose = [{ type: "TranscriptText", data: "este error" }, { type: "TranscriptEndpoint" }];
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    await waitFor(() => expect(sent).toEqual(["revisa este error"]));
    await waitFor(() => expect(container.querySelector("textarea")!.value).toBe(""));
    expect(loadDraft(NEW)).toBeNull();
    expect(loadDraft("chat-1")).toBeNull();
  });
});
