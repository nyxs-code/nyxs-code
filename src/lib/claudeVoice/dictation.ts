import { getLanguage } from "@/lib/i18n";
import { dictationLanguage } from "@/lib/capabilitySettings";
import { DictationRedial } from "@/lib/dictationRedial";
import { restates, sameWords, wordCount } from "@/lib/dictationRepeat";
import { MicError } from "@/lib/micAccess";
import { TranscribeError } from "@/lib/transcribe";
import { VoiceMic, VOICE_RATE } from "./audio";
import { VoiceSocket } from "./socket";

// Dictation into the chat box on the user's Claude plan: the same Anthropic dictation service a
// voice call listens with, opened with Claude Code's sign-in. Stopping sends CloseStream and
// waits for the service's last endpoint, as Claude Code's own hold-to-talk does.

/** Audio kept while the socket connects: about 10 s of 100 ms frames. */
const MAX_QUEUED_FRAMES = 100;
/** After CloseStream: how long a silent service may take, and the most the last words wait. */
const NO_DATA_MS = 1500;
const SAFETY_MS = 5000;
/** Stopping while the socket reconnects: how long it may take before its audio is given up. */
const RECONNECT_WAIT_MS = 4000;

/** The socket to Claude's dictation couldn't open (no sign-in, refused, offline). */
export class ClaudeDictationUnavailable extends Error {}

/** An interim with fewer words than this may be the user starting to say the same again. */
const MIN_RESTATED_WORDS = 3;

/**
 * The transcript from the service's messages: interims and texts replace the utterance being
 * heard, an endpoint locks it. With the parameters used here each message brings everything said
 * since the socket opened, and the endpoint comes once, after CloseStream.
 */
export class ClaudeTranscript {
  private utterances: string[] = [];
  private current = "";
  /** Where the utterances of the socket in use start. */
  private opened = 0;
  /** An endpoint was the last thing heard: the next message may say its utterance again. */
  private ended = false;

  /** Takes one message; answers whether it was an endpoint. */
  push(m: Record<string, unknown>): boolean {
    const data = typeof m.data === "string" ? m.data.trim() : "";
    if (m.type === "TranscriptInterim" || m.type === "TranscriptText") {
      if (!data) return false;
      if (this.ended) this.dropRestated(data, m.type === "TranscriptText");
      this.ended = false;
      this.current = data;
      return false;
    }
    if (m.type === "TranscriptEndpoint") {
      if (this.current) {
        this.utterances.push(this.current);
        this.ended = true;
      }
      this.current = "";
      return true;
    }
    return false;
  }

  /** Keeps the words heard so far: the socket dropped and the next one starts from nothing. */
  lock(): void {
    if (this.current) this.utterances.push(this.current);
    this.current = "";
    this.opened = this.utterances.length;
    this.ended = false;
  }

  /** The first message after an endpoint: when it already brings what was locked, it takes its
   *  place. Someone repeating a sentence starts with a word or two, so theirs stays. */
  private dropRestated(text: string, final: boolean): void {
    for (const from of [this.opened, this.utterances.length - 1]) {
      const locked = this.utterances.slice(from).join(" ");
      if ((final && sameWords(text, locked)) || (wordCount(locked) >= MIN_RESTATED_WORDS && restates(text, locked))) {
        this.utterances.length = from;
        return;
      }
    }
  }

  get text(): string {
    return [...this.utterances, this.current].filter(Boolean).join(" ");
  }
}

export class ClaudeDictation {
  private mic = new VoiceMic();
  private socket: VoiceSocket | null = null;
  private open = false;
  private queue: ArrayBuffer[] = [];
  private transcript = new ClaudeTranscript();
  private closing = false;
  /** Called on each message once stopping: resolves the stop when the last words are in. */
  private onAfterClose: ((endpoint: boolean) => void) | null = null;
  private keyterms: string[] = [];
  private readonly redial: DictationRedial;
  private readonly onText: (text: string) => void;

  /** `onText` gets the whole transcript so far, each time it changes; `onLost` is called if the
   *  service drops the socket and it can't be opened again. */
  constructor(onText: (text: string) => void, onLost: () => void = () => {}) {
    this.onText = onText;
    this.redial = new DictationRedial(() => this.connect(), onLost);
  }

  /** Opens the microphone and the socket together, so the first words aren't lost. Rejects with
   *  `ClaudeDictationUnavailable` when the socket can't open, or `TranscribeError("no-mic")`. */
  async start(deviceId?: string, keyterms: string[] = []): Promise<void> {
    this.keyterms = keyterms;
    const opened = this.connect();
    opened.catch(() => {});
    try {
      await this.mic.start((frame) => this.sendFrame(frame), deviceId).catch((e: unknown) => {
        throw new TranscribeError(e instanceof MicError ? e.reason : "no-mic", String(e));
      });
      await opened.catch((e: unknown) => {
        throw new ClaudeDictationUnavailable(e instanceof Error ? e.message : String(e));
      });
    } catch (e) {
      this.cancel();
      throw e;
    }
  }

  /** Opens a socket and sends it the audio that waited for it. */
  private async connect(): Promise<void> {
    let ended = false;
    const socket = new VoiceSocket({
      onMessage: (m) => {
        if (this.socket === socket) this.onMessage(m);
      },
      onClose: () => {
        ended = true;
        if (this.socket === socket && this.open) this.dropped();
      },
    });
    this.socket = socket;
    // Settings › Capabilities › Voice › Dictation language: one chosen holds the service to it;
    // "auto" starts from the app's language and lets it follow another one it hears.
    const { language, pinned } = dictationLanguage(getLanguage());
    await socket.open("listen", {
      encoding: "linear16",
      sample_rate: String(VOICE_RATE),
      channels: "1",
      language,
      ...(pinned ? { language_pinned: "true" } : {}),
      endpointing_ms: "300",
      utterance_end_ms: "1000",
      use_conversation_engine: "true",
      client_platform: "desktop_app",
      forward_interims: "typed",
      use_case: "dictation",
    }, this.keyterms);
    // Cancelled, or closed by the service, while it was opening.
    if (ended || this.socket !== socket) {
      socket.close();
      throw new Error("closed while opening");
    }
    this.open = true;
    for (const frame of this.queue) socket.sendAudio(frame);
    this.queue = [];
  }

  /** The service ended the socket. While the user still dictates, the words heard stay, the audio
   *  waits and another socket takes over; once stopping, there is nothing more to wait for. */
  private dropped(): void {
    if (this.closing) {
      this.onAfterClose?.(true);
      return;
    }
    this.open = false;
    this.socket?.close();
    this.transcript.lock();
    this.redial.dropped();
  }

  private sendFrame(frame: ArrayBuffer): void {
    if (this.closing) return;
    if (this.open) this.socket?.sendAudio(frame);
    else if (this.queue.length < MAX_QUEUED_FRAMES) this.queue.push(frame);
  }

  private onMessage(m: Record<string, unknown>): void {
    const before = this.transcript.text;
    const endpoint = this.transcript.push(m);
    const now = this.transcript.text;
    if (now !== before) this.onText(now);
    if (m.type === "TranscriptError" || m.type === "error") this.dropped();
    else this.onAfterClose?.(endpoint);
  }

  /** Current input loudness from 0 (silence) to 1, for the listening animation. */
  level(): number {
    return this.mic.level();
  }

  /** Stops listening and resolves with the transcript once the service has said its last words. */
  async stop(): Promise<string> {
    this.mic.stop();
    await this.redial.settled(RECONNECT_WAIT_MS);
    this.redial.cancel();
    const socket = this.socket;
    if (socket && this.open) {
      this.closing = true;
      await new Promise<void>((resolve) => {
        let quiet: ReturnType<typeof setTimeout>;
        const safety = setTimeout(finish, SAFETY_MS);
        function finish() {
          clearTimeout(quiet);
          clearTimeout(safety);
          resolve();
        }
        quiet = setTimeout(finish, NO_DATA_MS);
        this.onAfterClose = (endpoint) => {
          if (endpoint) return finish();
          clearTimeout(quiet);
          quiet = setTimeout(finish, NO_DATA_MS);
        };
        socket.send({ type: "CloseStream" });
      });
      this.onAfterClose = null;
    }
    this.closeSocket();
    return this.transcript.text;
  }

  /** Drops the dictation without waiting for its text. */
  cancel(): void {
    this.redial.cancel();
    this.mic.stop();
    this.closeSocket();
  }

  private closeSocket(): void {
    this.socket?.close();
    this.socket = null;
    this.open = false;
    this.queue = [];
  }
}
