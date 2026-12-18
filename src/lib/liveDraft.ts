/** The draft with what was dictated after it. */
export function joinDraft(base: string, text: string): string {
  return text ? base + (base && !/\s$/.test(base) ? " " : "") + text : base;
}

/**
 * The draft while live dictation writes into it. Each update brings the whole transcript so far,
 * which replaces the words written before. If the user edits the box meanwhile, their text stays
 * as they left it and only what is said from then on is added after it.
 */
export class LiveDraft {
  private base: string;
  private shown: string;
  /** Words of the transcript that are already part of `base`. */
  private settled = 0;
  private heard = 0;

  constructor(draft: string) {
    this.base = draft;
    this.shown = draft;
  }

  /** What the box holds now that `transcript` was heard, `current` being what it holds. */
  update(transcript: string, current: string): string {
    if (current !== this.shown) {
      this.base = current;
      this.settled = this.heard;
    }
    const words = transcript.split(/\s+/).filter(Boolean);
    this.heard = words.length;
    this.shown = joinDraft(this.base, this.settled ? words.slice(this.settled).join(" ") : transcript);
    return this.shown;
  }
}
