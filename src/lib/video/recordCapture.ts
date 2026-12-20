// The browser's side of recording: the microphone's samples, and the screen or camera already packed. Both
// hand over their pieces as they come and keep none.

import type { HeardBlock } from "./recordClock";
import workletUrl from "./recordWorklet.js?url&no-inline";

/** How many blocks tell when the microphone started: about two seconds. */
const CLOCK_BLOCKS = 45;

export interface VoiceCapture {
  rate: number;
  /** The first blocks, to know when it started. */
  clock: HeardBlock[];
  /** Seconds the device says a sound takes to come out of it. */
  latency: number | undefined;
  /** Ends it, handing over what was left. The microphone is free once this resolves. */
  stop(): Promise<void>;
}

export interface Loud {
  /** 0..1, the highest sample of a block. */
  peak: number;
  secs: number;
}

function stopStream(stream: MediaStream): void {
  for (const t of stream.getTracks()) t.stop();
}

/** Listens to `stream`: `onSamples` gets every sample in order, `onLoud` how loud each block was. */
export async function captureVoice(stream: MediaStream, onSamples: ((s: Float32Array) => void) | null, onLoud: (l: Loud) => void): Promise<VoiceCapture> {
  const ctx = new AudioContext({ latencyHint: "interactive" });
  try {
    await ctx.audioWorklet.addModule(workletUrl);
    if (ctx.state === "suspended") await ctx.resume();
  } catch (e) {
    stopStream(stream);
    void ctx.close().catch(() => undefined);
    throw e;
  }
  const node = new AudioWorkletNode(ctx, "record-voice", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const clock: HeardBlock[] = [];
  let ended: (() => void) | null = null;
  node.port.onmessage = ({ data }: MessageEvent<(HeardBlock & { samples: Float32Array }) | null>) => {
    if (!data) return ended?.();
    if (clock.length < CLOCK_BLOCKS) clock.push({ at: data.at, now: data.now });
    let peak = 0;
    for (const v of data.samples) if (Math.abs(v) > peak) peak = Math.abs(v);
    onSamples?.(data.samples);
    onLoud({ peak, secs: data.samples.length / ctx.sampleRate });
  };
  const source = ctx.createMediaStreamSource(stream);
  source.connect(node);
  // Some webviews only run what reaches the speakers; nothing comes out of it.
  node.connect(ctx.destination);
  return {
    rate: ctx.sampleRate,
    clock,
    latency: (stream.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined)?.latency,
    stop: async () => {
      const rest = new Promise<void>((resolve) => {
        ended = resolve;
        // The audio thread may already be gone with its device.
        setTimeout(resolve, 500);
      });
      node.port.postMessage("end");
      await rest;
      node.port.onmessage = null;
      stopStream(stream);
      await ctx.close().catch(() => undefined);
    },
  };
}

/** Packed as whole numbers of 16 bits, as they're kept. */
export function pcm16(samples: Float32Array): Int16Array<ArrayBuffer> {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  return out;
}

/** The first kind of file this webview can write, best first: H.264 plays everywhere without converting. */
function fileType(height: number): { type: string; format: "mp4" | "webm" } | null {
  const avc = height > 1088 ? "avc3.640033" : "avc3.640028";
  const types = [`video/mp4;codecs=${avc},mp4a.40.2`, `video/mp4;codecs=${avc},opus`, "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"];
  const type = types.find((t) => MediaRecorder.isTypeSupported(t));
  return type ? { type, format: type.startsWith("video/mp4") ? "mp4" : "webm" } : null;
}

export const canRecordVideo = (): boolean => typeof MediaRecorder !== "undefined" && fileType(1080) !== null;

export interface VideoCapture {
  format: "mp4" | "webm";
  start(onPiece: (bytes: Blob) => void, onEnd: (error?: string) => void): void;
  stop(): Promise<void>;
  /** Lets go of every device without having recorded. */
  free(): void;
}

/** Gets a picture and up to two sounds (the computer's and the microphone) ready to be recorded as one file. */
export function captureVideo(picture: MediaStream, mic: MediaStream | null, onLoud: (l: Loud) => void): VideoCapture {
  const [video] = picture.getVideoTracks();
  const { width = 1920, height = 1080 } = video.getSettings();
  const file = fileType(height);
  if (!file) throw new Error("This webview can't record video.");
  const sounds = [picture, mic].filter((s): s is MediaStream => !!s && s.getAudioTracks().length > 0);
  let ctx: AudioContext | null = null;
  let meter: ReturnType<typeof setInterval> | undefined;
  let audio = sounds[0]?.getAudioTracks()[0];
  if (sounds.length) {
    ctx = new AudioContext();
    const nodes = sounds.map((s) => ctx!.createMediaStreamSource(s));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    for (const n of nodes) n.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    meter = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      onLoud({ peak: buf.reduce((m, v) => Math.max(m, Math.abs(v)), 0), secs: 0.08 });
    }, 80);
    // One sound goes straight to the file, with its own times; two have to be mixed.
    if (sounds.length > 1) {
      const out = ctx.createMediaStreamDestination();
      for (const n of nodes) n.connect(out);
      audio = out.stream.getAudioTracks()[0];
    }
  }
  const free = () => {
    clearInterval(meter);
    for (const s of [picture, mic]) if (s) stopStream(s);
    void ctx?.close().catch(() => undefined);
  };
  let recorder: MediaRecorder | null = null;
  return {
    format: file.format,
    free,
    start: (onPiece, onEnd) => {
      recorder = new MediaRecorder(new MediaStream(audio ? [video, audio] : [video]), {
        mimeType: file.type,
        videoBitsPerSecond: Math.round(Math.min(20e6, Math.max(4e6, width * height * 30 * 0.13))),
        audioBitsPerSecond: 192_000,
        // Newer than the DOM's types: the editor jumps to a frame from the key one before it.
        ...({ videoKeyFrameIntervalDuration: 1000 } as object),
      });
      recorder.ondataavailable = (e) => {
        if (e.data.size) onPiece(e.data);
      };
      recorder.onerror = (e) => onEnd(String((e as Event & { error?: unknown }).error ?? "recording failed"));
      // The user pressed the system's "Stop sharing", or the camera was unplugged.
      video.addEventListener("ended", () => onEnd());
      recorder.start(1000);
    },
    stop: async () => {
      if (recorder && recorder.state !== "inactive") {
        const last = new Promise<void>((resolve) => {
          recorder!.onstop = () => resolve();
          setTimeout(resolve, 5000);
        });
        recorder.stop();
        await last;
      }
      free();
    },
  };
}
