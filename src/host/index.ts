// `nyxs --host` (src-tauri/src/host.rs): starts the host with this process's hands.
import { invoke } from "@/lib/ipc";
import { createHostApp } from "./app";
import { Host } from "./host";
import type { HostIO } from "./protocol";

/** How much base64 crosses to Rust at once: a multiple of 4, so each piece is whole bytes. */
const PIECE = 1024 * 1024;

/** What was said last still has to cross the pipe. */
const LAST_WORDS_MS = 1500;

const log = (line: string) => void invoke("nyxs_headless_write", { text: `[nyxs-host] ${line}\n`, stderr: true }).catch(() => undefined);

const io: HostIO = {
  read: () => invoke("nyxs_host_read"),
  write: (lines) => invoke("nyxs_host_write", { lines }),
  journals: () => invoke("nyxs_host_journals"),
  readJournal: (session) => invoke("nyxs_host_journal_read", { session }),
  appendJournal: (session, text) => invoke("nyxs_host_journal_append", { session, text }),
  replaceJournal: (session, text) => invoke("nyxs_host_journal_replace", { session, text }),
  keepImage: (session, id, path) => invoke("nyxs_host_keep_image", { session, id, path }),
  async keepFile(session, id, data) {
    let at = 0;
    do {
      const piece = data.slice(at, at + PIECE);
      const offset = (at / 4) * 3;
      at += PIECE;
      await invoke("nyxs_host_keep_file", { session, id, offset, data: piece, last: at >= data.length });
    } while (at < data.length);
  },
  readFile: (session, id, offset, len) => invoke("nyxs_host_file", { session, id, offset, len }),
  forgetFiles: (session, which) => invoke("nyxs_host_forget_files", { session, ids: "ids" in which ? which.ids : null, but: "but" in which ? which.but : null }),
  keepSecrets: (items) => invoke("nyxs_host_secrets", { items }),
  log,
};

export async function runHost(): Promise<void> {
  let code = 0;
  try {
    const { app, attach } = createHostApp(log);
    const host = new Host(io, app);
    attach(host);
    await host.run();
  } catch (err) {
    log(`it can't go on: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    code = 1;
  }
  await invoke("nyxs_host_exit", { code, waitMs: LAST_WORDS_MS });
}
