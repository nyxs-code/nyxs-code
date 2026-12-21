// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getTranslations, getLanguage } from "@/lib/i18n";

const mic = vi.hoisted(() => ({ opened: 0, live: (_t: string) => {}, final: "", fail: null as string | null, cancelled: 0 }));
vi.mock("@/lib/transcribe", () => {
  class TranscribeError extends Error {
    reason: string;
    constructor(reason: string) {
      super(reason);
      this.reason = reason;
    }
  }
  return { MAX_SECONDS: 60, TranscribeError, transcribeBlob: async () => "", VoiceRecorder: class {}, ensureMicPermission: async () => true, listMicrophones: async () => [] };
});
vi.mock("@/lib/claudeVoice/dictation", async () => {
  const { TranscribeError } = await import("@/lib/transcribe");
  return {
    ClaudeDictationUnavailable: class extends Error {},
    ClaudeDictation: class {
      constructor(onText: (t: string) => void) {
        mic.live = onText;
      }
      async start() {
        if (mic.fail) throw new TranscribeError(mic.fail as never);
        mic.opened++;
      }
      async stop() {
        return mic.final;
      }
      level() {
        return 0.5;
      }
      cancel() {
        mic.cancelled++;
      }
    },
  };
});

const { useDictation } = await import("@/components/ui/chat-input/useDictation");
const { DictationError, DictationField } = await import("@/components/ui/chat-input/Dictation");
const { MicButton } = await import("@/components/ui/chat-input/VoiceControls");
const t = getTranslations(getLanguage()).chatInput;

function Box({ onSend }: { onSend: (draft: string) => boolean | void }) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const dictation = useDictation({ textareaRef, value: text, onChange: setText, onSend, claude: true });
  return (
    <div>
      <DictationField
        dictation={dictation}
        textareaRef={textareaRef}
        value={text}
        onChange={setText}
        placeholder="Escribe"
        onKeyDown={(e) => {
          if (e.key === "Enter" && dictation.recording) void dictation.voice.stopVoice("send");
        }}
      />
      <DictationError error={dictation.error} />
      <MicButton voice={dictation.voice} />
    </div>
  );
}

afterEach(() => {
  cleanup();
  mic.final = "";
  mic.fail = null;
});
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const shortcut = () => fireEvent.keyDown(box(), { key: "d", ctrlKey: true });

describe("the shared dictation", () => {
  it("starts with the shortcut, writes the words as they come and shows them landing", async () => {
    const { container } = render(<Box onSend={() => {}} />);
    shortcut();
    await waitFor(() => expect(box().placeholder).toBe(t.voiceRecording));
    act(() => mic.live("corta los"));
    expect(box().value).toBe("corta los");
    // The copy of the text the dots fly to, one span per word, over a transparent text area.
    expect(container.querySelectorAll("[data-w]")).toHaveLength(2);
    expect(box().className).toContain("text-transparent");
    expect(container.querySelector("canvas")).toBeTruthy();
    mic.final = "Corta los silencios.";
    shortcut();
    await waitFor(() => expect(box().value).toBe("Corta los silencios."));
  });

  it("sends what was said with Enter, and keeps it in the box when it couldn't go", async () => {
    const onSend = vi.fn((_draft: string): boolean | void => false);
    render(<Box onSend={onSend} />);
    fireEvent.change(box(), { target: { value: "Hola" } });
    shortcut();
    await waitFor(() => expect(box().placeholder).toBe(t.voiceRecording));
    mic.final = "a todos";
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("Hola a todos", "send"));
    expect(box().value).toBe("Hola a todos");
  });

  it("says why it failed", async () => {
    mic.fail = "mic-blocked";
    render(<Box onSend={() => {}} />);
    shortcut();
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain(t.voiceMicBlocked));
    expect(screen.getByRole("button", { name: t.voiceMicOpenSettings })).toBeTruthy();
  });
});

describe("every microphone that dictates", () => {
  // Only the shared piece records to write text. A new box uses useDictation, DictationTextarea (or
  // DictationField) and MicButton: skill nyxs-reuse.
  const ALLOWED = {
    recorder: ["components/ui/chat-input/useVoiceInput.ts", "lib/transcribe.ts", "lib/claudeVoice/dictation.ts", "lib/demo/demoRecording.ts"],
    voiceInput: ["components/ui/chat-input/useVoiceInput.ts", "components/ui/chat-input/useDictation.ts", "components/ui/chat-input/VoiceControls.tsx"],
  };
  const root = path.resolve(import.meta.dirname, "../../..");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__"));
  const using = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(path.join(root, f), "utf8"))).sort();

  it("goes through the shared one", () => {
    expect(using(/\b(new VoiceRecorder|new ClaudeDictation|transcribeBlob)\b/).filter((f) => !ALLOWED.recorder.includes(f))).toEqual([]);
    expect(using(/\b(useVoiceInput|useDictationDots)\(/).filter((f) => !ALLOWED.voiceInput.includes(f) && f !== "components/ui/chat-input/useDictationDots.ts")).toEqual([]);
    const boxes = using(/<MicButton\b/);
    expect(boxes.length).toBeGreaterThanOrEqual(5);
    expect(boxes.filter((f) => !/useDictation\(/.test(readFileSync(path.join(root, f), "utf8")))).toEqual([]);
  });
});
