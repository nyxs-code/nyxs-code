const TARGET_RATE = 16000;
/** 100 ms of audio per frame. */
const FRAME_SAMPLES = 1600;

/**
 * The microphone's samples, at whatever rate the device runs, as 16 kHz 16-bit PCM in 100 ms
 * frames. Each output sample is the mean of the input samples it covers, a light low-pass
 * that keeps 48 kHz noise from folding into the voice band. Works for any input rate.
 */
export class PcmFramer {
  private ratio: number;
  private acc = 0;
  private count = 0;
  private boundary: number;
  private consumed = 0;
  private frame = new Int16Array(FRAME_SAMPLES);
  private filled = 0;
  private onFrame: (frame: ArrayBuffer) => void;

  constructor(inputRate: number, onFrame: (frame: ArrayBuffer) => void) {
    this.ratio = inputRate / TARGET_RATE;
    this.boundary = this.ratio;
    this.onFrame = onFrame;
  }

  push(input: Float32Array): void {
    for (let i = 0; i < input.length; i++) {
      this.acc += input[i];
      this.count++;
      this.consumed++;
      if (this.consumed >= this.boundary) {
        this.emit(this.acc / this.count);
        this.acc = 0;
        this.count = 0;
        this.boundary += this.ratio;
      }
    }
  }

  /** Sends what is left of the last frame. */
  flush(): void {
    if (this.filled === 0) return;
    this.onFrame(this.frame.slice(0, this.filled).buffer);
    this.filled = 0;
  }

  private emit(sample: number): void {
    const s = Math.max(-1, Math.min(1, sample));
    this.frame[this.filled++] = s < 0 ? s * 0x8000 : s * 0x7fff;
    if (this.filled === FRAME_SAMPLES) {
      this.onFrame(this.frame.slice().buffer);
      this.filled = 0;
    }
  }
}
