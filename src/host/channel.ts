import type { FromHost, HostIO } from "./protocol";

/** With this much waiting to go out, the text as it is written is left out: the events say it all. */
const SLOW_BYTES = 1024 * 1024;

/**
 * The way to the server. It is open from a `hello` on: before it nobody would take what is said,
 * and what was on its way when another one comes is said again from the journals.
 */
export class Channel {
  private io: Pick<HostIO, "write" | "log">;
  private lines: string[] = [];
  private writing: Promise<void> | null = null;
  private open = false;
  private backlog = 0;

  constructor(io: Pick<HostIO, "write" | "log">) {
    this.io = io;
  }

  /** A `hello` arrived: `first` goes before anything else. */
  restart(first: FromHost): void {
    this.lines = [JSON.stringify(first)];
    this.open = true;
    this.pump();
  }

  send(messages: readonly (FromHost | string)[]): void {
    if (!this.open || !messages.length) return;
    for (const m of messages) this.lines.push(typeof m === "string" ? m : JSON.stringify(m));
    this.pump();
  }

  get slow(): boolean {
    return this.backlog > SLOW_BYTES;
  }

  /** Resolves once everything said so far has been handed over. */
  async drained(): Promise<void> {
    while (this.writing) await this.writing;
  }

  // One write at a time: two of them could pass each other on the way to the pipe.
  private pump(): void {
    this.writing ??= (async () => {
      while (this.lines.length) {
        const batch = this.lines;
        this.lines = [];
        try {
          this.backlog = await this.io.write(batch);
        } catch (err) {
          this.io.log(`couldn't write to the channel: ${String(err)}`);
        }
      }
    })().finally(() => {
      this.writing = null;
      if (this.lines.length) this.pump();
    });
  }
}
