// The real Nyxs cloud on this PC, for cloud.ts and try-cloud.ts: the server, its Postgres, the runner, a throwaway
// MinIO and the computers' image, all from nyxs-backend (cloud-runner/pc/e2e.mjs there tests them
// on their own; its images, nyxs-e2e-api and nyxs-e2e-runner, are the ones used here). The server
// answers on the port the test app was built for, so it keeps its address through a restart.

import { execFile } from "node:child_process";
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import { promisify } from "node:util";

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function docker(...args: string[]): Promise<string> {
  return (await run("docker", args, { maxBuffer: 64 << 20 })).stdout.trim();
}
const quietly = (...args: string[]) => docker(...args).catch(() => "");

export async function until<T>(what: string, look: () => Promise<T | null | false | undefined>, ms = 60_000, every = 250): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await look();
    if (got) return got;
    if (Date.now() > end) throw new Error(`${what} (waited ${Math.round(ms / 1000)} s)`);
    await sleep(every);
  }
}

export interface MachineRow {
  state: string;
  detail: string | null;
  progress: number | null;
  wake_requested_at: string | null;
  last_activity_at: string | null;
}

export class CloudStack {
  readonly base: string;
  /** What its containers and networks begin with. */
  readonly name: string;
  private readonly jwtSecret = randomBytes(32).toString("hex");
  private readonly secretsKey = randomBytes(32).toString("hex");
  private readonly archiveKey = randomBytes(32).toString("hex");
  private readonly port: number;
  private readonly idleMin: number;
  /** The account's id, which its computer is named after. */
  user = 0;

  /** `idleMin`: how long the computer stays awake with nobody using it. */
  constructor(port: number, idleMin: number, name = `nyxs-appe2e-${process.pid}`) {
    this.port = port;
    this.idleMin = idleMin;
    this.name = name;
    this.base = `http://127.0.0.1:${port}`;
  }

  get container(): string {
    return `nyxs-pc-${this.user}`;
  }

  async start(): Promise<void> {
    // The runner takes every computer it finds on this Docker for its own.
    for (const kind of [["volume", "ls", "-q"], ["ps", "-aq"]])
      for (const label of ["nyxs.cloud=1", "nyxs.cloud.machine", "nyxs.cloud.machine-tar"])
        if (await docker(...kind, "--filter", `label=${label}`)) throw new Error(`another runner's things are on this PC (${label})`);
    const n = this.name;
    await docker("network", "create", `${n}-back`);
    await docker("network", "create", `${n}-pcs`);
    await docker("run", "-d", "--name", `${n}-pg`, "--network", `${n}-back`, "-e", "POSTGRES_PASSWORD=e2e", "-e", "POSTGRES_DB=nyxsdev", "postgres:16-alpine");
    await docker(
      ...["run", "-d", "--name", `${n}-minio`, "--network", `${n}-back`, "--tmpfs", "/data:mode=1777"],
      ...["-e", "MINIO_ROOT_USER=e2e-access", "-e", "MINIO_ROOT_PASSWORD=e2e-secret-key"],
      ...[process.env.MINIO_IMAGE ?? "cgr.dev/chainguard/minio:latest", "server", "/data"],
    );
    await until("Postgres never started", () => quietly("exec", `${n}-pg`, "pg_isready", "-h", "127.0.0.1").then((s) => /accepting/.test(s)));
    await docker(
      ...["create", "--name", `${n}-api`, "--network", `${n}-back`, "-p", `127.0.0.1:${this.port}:4020`],
      ...["-e", `DATABASE_URL=postgres://postgres:e2e@${n}-pg:5432/nyxsdev`, "-e", `JWT_SECRET=${this.jwtSecret}`, "-e", `CLOUD_SECRETS_KEY=${this.secretsKey}`, "-e", "CLOUD_COMPUTER_EMAILS=*"],
      "nyxs-e2e-api:latest",
    );
    await docker("network", "connect", `${n}-pcs`, `${n}-api`);
    await docker("start", `${n}-api`);
    await this.serverUp();
    const image = await docker("image", "inspect", "-f", "{{.Id}}", process.env.NYXS_IMAGE ?? "nyxs-cloud-pc:latest");
    const env = {
      RUNNER_ID: n,
      DB_HOST: `${n}-pg`,
      DB_PASSWORD: "e2e",
      CLOUD_SECRETS_KEY: this.secretsKey,
      CLOUD_NETWORK: `${n}-pcs`,
      CLOUD_PC_IMAGE: image,
      NYXS_LINK_URL: `ws://${n}-api:4020/api/cloud/link`,
      CLOUD_IDLE_SLEEP_MIN: this.idleMin,
      CLOUD_ARCHIVE_ENDPOINT: `http://${n}-minio:9000`,
      CLOUD_ARCHIVE_ACCESS_KEY: "e2e-access",
      CLOUD_ARCHIVE_SECRET_KEY: "e2e-secret-key",
      CLOUD_ARCHIVE_ENCRYPTION_KEY: this.archiveKey,
      CLOUD_ARCHIVE_RETRY_MIN: 0.1,
    };
    // Accounts far from any real one, as the computers are named after them.
    await this.sql(`ALTER SEQUENCE users_id_seq RESTART WITH ${800_000_000 + randomInt(99_000_000)}`);
    await docker(
      ...["run", "-d", "--name", `${n}-runner`, "--network", `${n}-back`, "-v", "/var/run/docker.sock:/var/run/docker.sock"],
      ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      "nyxs-e2e-runner:latest",
    );
  }

  private serverUp(): Promise<boolean> {
    return until("the server never answered", () => fetch(`${this.base}/health`).then((r) => r.ok, () => false));
  }

  /** A deploy of the server: every connection is cut. */
  async restartServer(): Promise<void> {
    await docker("restart", `${this.name}-api`);
    await this.serverUp();
  }

  sql(text: string): Promise<string> {
    return docker("exec", `${this.name}-pg`, "psql", "-U", "postgres", "-d", "nyxsdev", "-v", "ON_ERROR_STOP=1", "-qAt", "-c", text);
  }

  /** A new account and its session, signed as the server signs them. */
  async signIn(name: string): Promise<{ uid: string; token: string }> {
    this.user = Number(await this.sql(`INSERT INTO users (google_id, email) VALUES ('${name}', '${name}@example.com') RETURNING id`));
    return this.session(name);
  }

  /** Another session of that account, as one more of its computers has. */
  async session(name: string): Promise<{ uid: string; token: string }> {
    const jti = randomUUID();
    await this.sql(`INSERT INTO sessions (jti, user_id, device) VALUES ('${jti}', ${this.user}, 'e2e')`);
    const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ uid: this.user, email: `${name}@example.com`, jti, iat: now, exp: now + 12 * 3600 })}`;
    return { uid: String(this.user), token: `${body}.${createHmac("sha256", this.jwtSecret).update(body).digest("base64url")}` };
  }

  /** The account's computer as the database has it: looking never touches it. */
  async machine(): Promise<MachineRow | null> {
    const out = await this.sql(
      `SELECT json_build_object('state', state, 'detail', detail, 'progress', progress, 'wake_requested_at', wake_requested_at, 'last_activity_at', last_activity_at) FROM cloud_machines WHERE user_id = ${this.user}`,
    );
    return out ? (JSON.parse(out) as MachineRow) : null;
  }

  is(state: string, ms = 120_000): Promise<MachineRow> {
    return until(`it never was ${state}`, async () => {
      const m = await this.machine();
      return m?.state === state && m;
    }, ms, 500);
  }

  set(what: string): Promise<string> {
    return this.sql(`UPDATE cloud_machines SET ${what} WHERE user_id = ${this.user}`);
  }

  /** Runs a script in the computer, past the app and the server. */
  inside(script: string): Promise<string> {
    return docker("exec", "-u", "nyxs", "-w", "/home/nyxs", this.container, "bash", "-lc", script);
  }

  logs(of: "api" | "runner"): Promise<string> {
    return run("docker", ["logs", "--tail", "200", `${this.name}-${of}`]).then((r) => r.stdout + r.stderr, String);
  }

  async stop(): Promise<void> {
    if (this.user) {
      await quietly("rm", "-f", `${this.name}-runner`);
      await quietly("rm", "-f", this.container, `nyxs-pc-tar-${this.user}`);
      await quietly("volume", "rm", "-f", `nyxs-home-${this.user}`);
    }
    for (const c of ["runner", "api", "minio", "pg"]) await quietly("rm", "-f", "-v", `${this.name}-${c}`);
    await quietly("network", "rm", `${this.name}-back`, `${this.name}-pcs`);
  }

  /** What `stop` couldn't take away. Throws when Docker doesn't answer: then nobody knows. */
  async left(): Promise<string[]> {
    const names = [`${this.name}-`, ...(this.user ? [`nyxs-pc-${this.user}`, `nyxs-pc-tar-${this.user}`, `nyxs-home-${this.user}`] : [])];
    const found = await Promise.all(
      names.flatMap((n) => [
        docker("ps", "-a", "--filter", `name=${n}`, "--format", "{{.Names}}"),
        docker("volume", "ls", "--filter", `name=${n}`, "--format", "{{.Name}}"),
        docker("network", "ls", "--filter", `name=${n}`, "--format", "{{.Name}}"),
      ]),
    );
    return [...new Set(found.flatMap((out) => out.split("\n")).filter(Boolean))];
  }
}
