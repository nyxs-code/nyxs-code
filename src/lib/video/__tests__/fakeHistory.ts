/**
 * A video on disk with its history, as `src-tauri/src/video/history/` answers: what crosses is JSON, the
 * steps only count on the document they lead to, and a writer that doesn't know the last line is told.
 */
import type { StepsDelta, StepsWritten, StoredHistory, StoredStep } from "../historySteps";

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface FakeVersion {
  id: string;
  reason: string;
  name?: string;
  doc: string;
  code: Record<string, string>;
}

export class FakeVideo {
  versions: FakeVersion[] = [];
  /** The scenes' files. */
  code: Record<string, string> = {};
  past: StoredStep[] = [];
  future: StoredStep[] = [];
  head: string | null = null;
  text: string;

  constructor(text: string) {
    this.text = text;
  }

  private headOf = (text: string) => JSON.stringify(JSON.parse(text));

  private append(json: string, d: StepsDelta): StepsWritten {
    const delta = copy(d);
    const head = this.headOf(json);
    if (!delta.reset && delta.from !== this.head) return { head, stale: true };
    if (delta.reset) this.past = this.future = [];
    this.past = [...this.past.slice(0, Math.max(0, this.past.length - delta.pop)), ...delta.push];
    this.future = [...this.future.slice(0, Math.max(0, this.future.length - delta.rpop)), ...delta.rpush];
    this.head = head;
    return { head, stale: false };
  }

  private keep(reason: string, name?: string) {
    const last = this.versions.at(-1);
    const doc = this.headOf(this.text);
    if (last && last.doc === doc && JSON.stringify(last.code) === JSON.stringify(this.code)) {
      if (reason === "agent") last.reason = reason;
      if (name) Object.assign(last, { reason: "named", name });
      return name ? copy(last) : null;
    }
    const v = { id: `v${this.versions.length + 1}`, reason: name ? "named" : reason === "open" ? "close" : reason, ...(name ? { name } : {}), doc, code: { ...this.code } };
    this.versions.push(v);
    return copy(v);
  }

  private version(id: unknown): FakeVersion {
    const v = this.versions.find((x) => x.id === id);
    if (!v) throw new Error("That version is no longer there.");
    return v;
  }

  /** Answers the commands of the history and the timeline; undefined for any other. */
  command(cmd: string, args: Record<string, unknown>): unknown {
    switch (cmd) {
      case "video_read_timeline":
        return this.text;
      case "video_write_timeline": {
        const json = args.json as string;
        const steps = args.steps ? this.append(json, args.steps as StepsDelta) : null;
        this.text = json;
        return args.steps ? { hash: json, steps } : json;
      }
      case "video_history_append":
        return this.append(args.json as string, args.steps as StepsDelta);
      case "video_history_open": {
        const none: StoredHistory = { head: null, past: [], future: [], outside: null };
        if (!this.head) return none;
        const outside = this.head === this.headOf(this.text) ? null : this.head;
        return copy({ head: this.head, past: this.past, future: this.future, outside });
      }
      case "video_version_save":
        return this.keep(args.reason as string, (args.name as string | null) ?? undefined);
      case "video_versions":
        return {
          bytes: 1000,
          versions: this.versions
            .map((v, i) => ({ id: v.id, at: 1000 * i, reason: v.reason, name: v.name, changes: { added: 0, removed: 0, changed: 0, texts: 0, scenes: 0, format: false, first: i === 0 }, missing: [], scenes: Object.keys(v.code).length > 0 }))
            .reverse(),
        };
      case "video_version_document":
        return this.version(args.id).doc;
      case "video_version_compare":
        return { changes: { added: 1, removed: 0, changed: 0, texts: 0, scenes: 0, format: false, first: false }, added: ["b"], removed: [], changed: [], scenes: [] };
      case "video_version_name":
        Object.assign(this.version(args.id), { reason: "named", name: args.name });
        return null;
      case "video_version_delete":
        this.versions = this.versions.filter((v) => v.id !== args.id);
        return null;
      case "video_version_restore": {
        const wanted = this.version(args.id);
        this.keep("restore");
        const before = this.versions.at(-1)!;
        const files = JSON.stringify(this.code) !== JSON.stringify(wanted.code);
        this.code = { ...wanted.code };
        return { document: wanted.doc, before: before.id, after: wanted.id, files };
      }
      case "video_version_files": {
        const to = this.version(args.to).code;
        const expect = this.version(args.expect).code;
        const skipped = [...new Set([...Object.keys(this.code), ...Object.keys(to)])].filter((f) => this.code[f] !== expect[f] && this.code[f] !== to[f]);
        this.code = { ...to, ...Object.fromEntries(skipped.filter((f) => f in this.code).map((f) => [f, this.code[f]])) };
        return { skipped };
      }
      default:
        return undefined;
    }
  }
}
