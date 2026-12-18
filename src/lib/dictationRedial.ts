/** Waits before each try in a row; past the last one the dictation is given up. */
const RETRY_DELAYS_MS = [0, 500, 1500];
/** A connection that lasted this long worked: the next drop starts counting tries again. */
const STEADY_MS = 5000;

/**
 * Opens a live dictation's connection again when the service drops it while the user is still
 * dictating, so what they say next isn't lost. `lost` is called once it can't be opened.
 */
export class DictationRedial {
  private tries = 0;
  private openedAt = Date.now();
  private cancelled = false;
  private running: Promise<void> | null = null;
  private readonly open: () => Promise<void>;
  private readonly lost: () => void;

  constructor(open: () => Promise<void>, lost: () => void) {
    this.open = open;
    this.lost = lost;
  }

  /** The connection in use ended by itself. */
  dropped(): void {
    if (this.cancelled || this.running) return;
    if (Date.now() - this.openedAt >= STEADY_MS) this.tries = 0;
    this.running = this.run().finally(() => { this.running = null; });
  }

  private async run(): Promise<void> {
    while (!this.cancelled) {
      if (this.tries >= RETRY_DELAYS_MS.length) {
        this.cancelled = true;
        this.lost();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[this.tries++]));
      if (this.cancelled) return;
      try {
        await this.open();
        this.openedAt = Date.now();
        return;
      } catch {
        // The next try, or giving up.
      }
    }
  }

  /** Waits for a reconnection in progress, at most `ms`: its queued audio still has words. */
  async settled(ms: number): Promise<void> {
    if (!this.running) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.running, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
    clearTimeout(timer);
  }

  cancel(): void {
    this.cancelled = true;
  }
}
