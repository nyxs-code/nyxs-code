// Runs on the audio thread: hands the microphone's samples to the page in blocks, each with its place
// and the moment it was heard. The page may be busy for a while without losing any.

const BLOCK = 2048;

class RecordVoice extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(BLOCK);
    this.filled = 0;
    this.at = 0;
    this.now = 0;
    this.port.onmessage = () => {
      this.send();
      this.port.postMessage(null);
      this.over = true;
    };
  }

  send() {
    if (!this.filled) return;
    const samples = this.block.slice(0, this.filled);
    this.port.postMessage({ at: this.at, now: this.now, samples }, [samples.buffer]);
    this.filled = 0;
  }

  process(inputs) {
    if (this.over) return false;
    if (!this.filled) {
      this.at = currentFrame;
      this.now = Date.now();
    }
    const channels = inputs[0] ?? [];
    // A microphone that stops for a moment leaves silence, never a hole: the rest would come early.
    for (let i = 0; i < 128; i++) {
      let v = 0;
      for (const c of channels) v += c[i];
      this.block[this.filled++] = channels.length ? v / channels.length : 0;
    }
    if (this.filled >= BLOCK) this.send();
    return true;
  }
}

registerProcessor("record-voice", RecordVoice);
