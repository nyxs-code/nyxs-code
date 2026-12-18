// The server's part about the account's computers, keys and cloud computer, in memory, with the rules of
// server-rs/src/cloud/{devices,store,machines}.rs: which change wins, what a pass lets do and what each
// refusal is called. What it "seals" only opens for the right computer and purpose, as HPKE's does.
import type { CloudDevice } from "../devices";
import { keyDigest } from "../keyLedger";
import type { MachineInfo } from "../machine";

interface Secret {
  value: string;
  updatedAt: number;
  devices: boolean;
}

const json = (status: number, body: unknown, at: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", Date: new Date(at).toUTCString() } });

class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const iso = (ms: number) => new Date(ms).toISOString();
const encode = (v: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(v))));
const decode = (s: string) => JSON.parse(decodeURIComponent(escape(atob(s)))) as { to: string; device: string; what: string; plain: string };

export const ACCOUNT = "7";

export class FakeAccount {
  devices: (CloudDevice & { publicKey: string })[] = [];
  secrets = new Map<string, Secret>();
  deletions = new Map<string, number>();
  machine: MachineInfo = { state: "new", detail: null, progress: null, waking: false, diskBytes: null, diskLimitBytes: null, lastActivityAt: null, online: false };
  /** `METHOD /path` of every request. */
  requests: string[] = [];
  /** What each `PUT /secrets` carried. */
  puts: { key: string; value: string; devices?: boolean; changedAt?: string }[] = [];
  down = false;
  /** The code it turns down every `PUT /secrets` with. */
  refuses: string | null = null;
  /** A server without this part, or an account the cloud isn't open to. */
  everything: { status: number; error?: string } | null = null;
  /** Does the work of the next request that matches, and loses its answer. */
  loseAnswer: RegExp | null = null;
  /** Passes given before this don't count any more. */
  passes = 1;
  mail: string | null = null;
  /** Why the email doesn't go. */
  mailFails: "mail_failed" | "mail_quota" | null = null;
  /** The language of each email with a code. */
  mailed: string[] = [];
  private codeAt = 0;
  /** The computer that is removed uses this one's session. */
  sameSession = false;
  code = "";
  /** The server's clock, ahead of this computer's. */
  ahead = 0;
  /** The private keys in this computer's keychain, by account. */
  private keys = new Map<string, string>();
  private made = 0;

  now(): number {
    return Date.now() + this.ahead;
  }

  /** Another computer of the account. */
  add(name: string, status: CloudDevice["status"] = "approved", more: Partial<CloudDevice> = {}): CloudDevice {
    const d = {
      id: `dev-${++this.made}`, name, platform: "windows", location: "Miami, US", status,
      createdAt: iso(this.now()), approvedAt: status === "approved" ? iso(this.now()) : null, lastSeenAt: iso(this.now()), syncedAt: null, publicKey: `pub-${name}`, ...more,
    };
    this.devices.push(d);
    return d;
  }

  /** The device of the computer the tests run in. */
  get me(): (CloudDevice & { publicKey: string }) | undefined {
    return this.devices.find((d) => d.publicKey === `pub:${this.keys.get(ACCOUNT)}`);
  }

  /** A change made on another computer. */
  put(key: string, value: string, devices: boolean, at = this.now()): void {
    this.secrets.set(key, { value, devices, updatedAt: at });
    if (devices) this.deletions.delete(key);
  }

  remove(key: string, at = this.now()): void {
    if (this.secrets.get(key)?.devices) this.deletions.set(key, at);
    this.secrets.delete(key);
  }

  /** The tokens Rust keeps on this computer: Claude Code's as "claude", GitHub's by its connector. */
  kept = new Map<string, string>();
  /** A GitHub sign-in that renews itself. */
  renews = false;

  /** The commands of `cloud_keys.rs`, on the same server. */
  private async keptCommand(cmd: string, args: Record<string, unknown>): Promise<unknown> {
    const at = args.key === "GITHUB_TOKEN" ? String(args.connector) : "claude";
    const mine = this.kept.get(at);
    if (cmd === "cloud_key_here") return { digest: mine && !this.renews ? await keyDigest(mine) : null, renews: !!mine && this.renews };
    if (cmd === "cloud_key_keep_claude") return void this.kept.set("claude", String(args.token).trim());
    if (cmd === "cloud_key_forget_claude") return void this.kept.delete("claude");
    if (cmd === "cloud_key_take") {
      const box = decode(String(args.sealed));
      const { items } = JSON.parse(box.plain) as { items: { key: string; value: string }[] };
      return void this.kept.set(at, items.find((i) => i.key === args.key)!.value);
    }
    if (cmd !== "cloud_key_send") throw new Error(`no command ${cmd}`);
    if (!mine || this.renews) throw "This computer doesn't have it";
    const { pass, ...change } = args.change as { pass: string | null; changedAt: string; devices?: boolean };
    const res = await this.fetch("https://api.test/api/cloud/secrets", {
      method: "PUT",
      headers: pass ? { "X-Nyxs-Device": pass } : {},
      body: JSON.stringify({ items: [{ key: args.key, value: mine, ...change }] }),
    });
    return { status: res.status, date: res.headers.get("date"), body: await res.text(), digest: await keyDigest(mine) };
  }

  /** The commands of `cloud_device.rs` and `cloud_keys.rs`. */
  command(cmd: string, args: Record<string, string>): unknown {
    if (cmd.startsWith("cloud_key_")) return this.keptCommand(cmd, args);
    if (cmd === "cloud_device_key") {
      if (!this.keys.has(args.account)) this.keys.set(args.account, `private-${++this.made}`);
      return `pub:${this.keys.get(args.account)}`;
    }
    if (cmd === "cloud_device_renew_key") {
      this.keys.set(args.account, `private-${++this.made}`);
      return `pub:${this.keys.get(args.account)}`;
    }
    if (cmd === "cloud_device_open") {
      const box = decode(args.sealed);
      if (box.to !== `pub:${this.keys.get(args.account)}` || box.device !== args.device || box.what !== args.what) throw "Couldn't open what the cloud sent to this computer";
      return args.what === "secrets" ? this.hidden(box.plain) : box.plain;
    }
    throw new Error(`no command ${cmd}`);
  }

  /** As Rust gives it: the tokens it keeps, by their digest. */
  private async hidden(plain: string): Promise<string> {
    const all = JSON.parse(plain) as { items: { key: string; value?: string; digest?: string }[] };
    for (const i of all.items)
      if (["GITHUB_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"].includes(i.key)) {
        i.digest = await keyDigest(i.value!);
        delete i.value;
      }
    return JSON.stringify(all);
  }

  async fetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace("/api/cloud", "");
    const method = init.method ?? "GET";
    this.requests.push(`${method} ${path}`);
    if (this.down) throw new Error("error sending request");
    if (this.everything) return json(this.everything.status, this.everything.error ? { error: this.everything.error } : "", this.now());
    let answer: Response;
    try {
      const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      const [status, out] = this.route(method, path, searchParams, init.headers ?? {}, body);
      answer = json(status, out, this.now());
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      answer = json(e.status, { error: e.code }, this.now());
    }
    if (this.loseAnswer?.test(`${method} ${path}`)) {
      this.loseAnswer = null;
      throw new Error("error sending request");
    }
    return answer;
  }

  private who(headers: Record<string, string>): CloudDevice & { publicKey: string } {
    const [pass, id] = (headers["X-Nyxs-Device"] ?? "").split("/");
    const d = this.devices.find((x) => x.id === id);
    if (pass !== `pass${this.passes}` || !d) throw new Refusal(403, "device_required");
    if (d.status === "revoked") throw new Refusal(403, "device_revoked");
    return d;
  }

  private approved(headers: Record<string, string>): CloudDevice & { publicKey: string } {
    const d = this.who(headers);
    if (d.status !== "approved") throw new Refusal(403, "device_not_approved");
    return d;
  }

  private list() {
    const items = [...this.secrets].map(([key, s]) => ({ key, updatedAt: iso(s.updatedAt), devices: s.devices }));
    return { keys: items.map((i) => i.key), items };
  }

  private seal(d: CloudDevice & { publicKey: string }, what: string, plain: string): string {
    return encode({ to: d.publicKey, device: d.id, what, plain });
  }

  private route(method: string, path: string, query: URLSearchParams, headers: Record<string, string>, body: Record<string, unknown>): [number, unknown] {
    const shown = ({ publicKey: _, ...d }: CloudDevice & { publicKey: string }) => d;
    const [, area, id, act] = path.split("/");
    if (area === "machine") {
      if (method === "GET") return [200, this.machine];
      if (id === "wake") this.machine = { ...this.machine, waking: true, detail: null };
      return [202, this.machine];
    }
    if (area === "devices" && !id) {
      if (method === "GET") return [200, { devices: this.devices.filter((d) => d.status !== "revoked").map(shown) }];
      let d = this.devices.find((x) => x.publicKey === body.publicKey);
      if (!d) {
        if (this.devices.filter((x) => x.status === "approved").length >= 20) throw new Refusal(400, "too_many_devices");
        const first = !this.devices.some((x) => x.approvedAt);
        d = this.add(String(body.name), first ? "approved" : "pending", { platform: String(body.platform) }) as CloudDevice & { publicKey: string };
        d.publicKey = String(body.publicKey);
      }
      d.name = String(body.name);
      return [200, shown(d)];
    }
    if (area === "devices") {
      const d = this.devices.find((x) => x.id === id);
      if (!d) throw new Refusal(404, "not_found");
      if (act === "removed") {
        if (d.publicKey !== body.publicKey) throw new Refusal(404, "not_found");
        return [200, { removed: d.status === "revoked" }];
      }
      if (act === "grant") {
        if (d.status === "revoked") throw new Refusal(403, "device_revoked");
        return [200, { sealed: this.seal(d, "grant", `pass${this.passes}/${d.id}`), expiresIn: 600 }];
      }
      if (act === "approve") {
        this.approved(headers);
        Object.assign(d, { status: "approved", approvedAt: iso(this.now()) });
        return [200, { ok: true }];
      }
      if (method === "DELETE") {
        const by = this.who(headers);
        if (by.status !== "approved" && by.id !== id) throw new Refusal(403, "device_not_approved");
        d.status = "revoked";
        return [200, { ok: true, signedOut: true, sameSession: this.sameSession }];
      }
      const by = this.who(headers);
      if (by.status === "approved") throw new Refusal(409, "already_approved");
      if (act === "code") {
        if (!this.mail) throw new Refusal(503, "mail_disabled");
        if (this.mailFails) throw new Refusal(this.mailFails === "mail_failed" ? 502 : 503, this.mailFails);
        // Asked again within a minute, it's still the one before.
        if (!this.codeAt || this.now() - this.codeAt >= 60_000) {
          this.codeAt = this.now();
          this.mailed.push(String(body.lang));
        }
        this.code = "042317";
        return [202, { ok: true, expiresIn: Math.round((this.codeAt + 600_000 - this.now()) / 1000) }];
      }
      if (!this.code) throw new Refusal(400, "code_expired");
      if (body.code !== this.code) throw new Refusal(400, "wrong_code");
      by.status = "approved";
      return [200, { ok: true }];
    }
    if (area === "secrets" && id === "values") {
      const d = this.approved(headers);
      d.syncedAt = iso(this.now());
      const items = [...this.secrets].filter(([, s]) => s.devices).map(([key, s]) => ({ key, value: s.value, updatedAt: iso(s.updatedAt) }));
      const deleted = [...this.deletions].map(([key, at]) => ({ key, deletedAt: iso(at) }));
      return [200, { sealed: this.seal(d, "secrets", JSON.stringify({ items, deleted })) }];
    }
    if (area === "secrets" && method === "GET") return [200, this.list()];
    if (area === "secrets" && method === "PUT") {
      if (this.refuses) throw new Refusal(400, this.refuses);
      for (const i of body.items as FakeAccount["puts"]) {
        this.puts.push(i);
        const before = this.secrets.get(i.key);
        const devices = i.devices ?? before?.devices ?? false;
        if (devices || before?.devices) this.approved(headers);
        const at = i.changedAt ? Math.min(Date.parse(i.changedAt), this.now()) : this.now();
        if (i.changedAt && ((before && before.updatedAt > at) || (this.deletions.get(i.key) ?? -1) >= at)) continue;
        this.put(i.key, i.value, devices, at);
      }
      return [200, this.list()];
    }
    if (area === "secrets" && method === "DELETE") {
      const key = decodeURIComponent(id);
      const before = this.secrets.get(key);
      if (!before) throw new Refusal(404, "not_found");
      if (before.devices) this.approved(headers);
      const asked = query.get("changedAt");
      const at = asked ? Math.min(Date.parse(asked), this.now()) : this.now();
      if (asked && before.updatedAt > at) throw new Refusal(409, "changed_since");
      this.remove(key, at);
      return [200, { ok: true }];
    }
    throw new Refusal(404, "not_found");
  }
}
