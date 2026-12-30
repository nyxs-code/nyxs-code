// The server of the sessions in the cloud, on a port of this computer, for the pages of a test:
// the same stand-in the unit tests use (src/lib/cloud/__tests__/fakeCloud.ts), over HTTP, because
// Playwright can't answer a request little by little.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";

/** What these tests use of it. Its own types bring the whole app to this folder's typecheck. */
interface Cloud {
  sessions: Map<string, { row: { repo: { url: string; branch?: string } | null; repos?: { url: string; branch?: string }[]; handoff?: object | null; readOnly?: string | null }; history?: string }>;
  down: boolean;
  everything: (() => Response) | null;
  fetch: (url: string, init: { method?: string; body?: string; signal?: AbortSignal }) => Promise<Response>;
  setMachine: (patch: { state?: string; detail?: string | null; progress?: number | null; waking?: boolean }) => void;
  waiting: (session: string) => string[];
  asked: (session: string, kind: "message" | "stop" | "answer") => { id: string }[];
  event: (session: string, kind: string, data: unknown) => void;
  delta: (session: string, data: unknown) => void;
  take: (session: string, id: string) => void;
  handed: (session: string, data: { branch?: string; sha?: string; left?: number; history?: string; error?: string; detail?: string; files?: string[]; total?: number }) => void;
  cut: () => void;
}
const FAKE = "../src/lib/cloud/__tests__/fakeCloud.ts";

export class CloudServer {
  readonly cloud: Cloud;
  private server: Server;
  private constructor(server: Server, cloud: Cloud) {
    this.server = server;
    this.cloud = cloud;
  }

  static async start(): Promise<CloudServer> {
    const { FakeCloud } = (await import(FAKE)) as { FakeCloud: new () => Cloud };
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", async () => {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Headers", "*");
        res.setHeader("Access-Control-Allow-Methods", "*");
        if (req.method === "OPTIONS") return res.writeHead(204).end();
        const stop = new AbortController();
        res.on("close", () => stop.abort());
        const body = Buffer.concat(chunks).toString("utf8");
        const answer = await own.cloud.fetch(`http://cloud${req.url}`, { method: req.method, body: body || undefined, signal: stop.signal }).catch(() => null);
        if (!answer) return res.destroy();
        res.writeHead(answer.status, { "Content-Type": answer.headers.get("Content-Type") ?? "application/json" });
        res.flushHeaders();
        const reader = answer.body?.getReader();
        for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) res.write(next.value);
        res.end();
      });
    });
    const own = new CloudServer(server, new FakeCloud());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return own;
  }

  private get at(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Lets the page reach this server: `app()` (fixtures.ts) answers everything else itself. */
  async allow(page: Page): Promise<void> {
    await page.route(`${this.at}/**`, (route) => route.continue());
  }

  /** Sends what the page asks of the cloud here. `device`: the computer's name. */
  async serve(page: Page, device: string): Promise<void> {
    const { at } = this;
    await page.addInitScript(
      ({ at, device }) => {
        localStorage.setItem("nyxs.deviceName.v1", device);
        const real = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          return /\/api\/cloud\/sessions/.test(url) ? real(url.replace(/^https:\/\/[^/]+/, at), init) : real(input, init);
        };
      },
      { at, device },
    );
  }

  stop(): void {
    this.cloud.cut();
    this.server.closeAllConnections();
    this.server.close();
  }
}
