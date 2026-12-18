import { invoke } from "@/lib/ipc";

/** Small files of this PC by name, one per session in the cloud and a few of the account's
 *  (src-tauri/src/agent/cloud_copies.rs); swapped in tests. */
export interface CloudCopies {
  list: () => Promise<string[]>;
  /** Empty when there is none; rejects when it is there and can't be read. */
  read: (name: string) => Promise<string>;
  write: (name: string, text: string) => Promise<void>;
  remove: (name: string) => Promise<void>;
}

export const cloudCopies: CloudCopies = {
  list: async () => (await invoke<string[] | null>("cloud_copies_list")) ?? [],
  async read(name) {
    const body = await invoke<ArrayBuffer | string | null>("cloud_copies_read", { name });
    return typeof body === "string" ? body : body ? new TextDecoder().decode(body) : "";
  },
  write: (name, text) => invoke("cloud_copies_write", new TextEncoder().encode(text), { headers: { "x-copy-name": name } }),
  remove: (name) => invoke("cloud_copies_remove", { name }),
};

/** The writes of each file one after another, and only the last of those still waiting. */
export function orderedCopies(copies: CloudCopies): CloudCopies & { settled: () => Promise<void> } {
  type Next = { text: string | null; done: Promise<void> };
  const busy = new Map<string, Promise<unknown>>();
  const waiting = new Map<string, Next>();
  const put = (name: string, text: string | null): Promise<void> => {
    const queued = waiting.get(name);
    if (queued) {
      queued.text = text;
      return queued.done;
    }
    const next: Next = { text, done: Promise.resolve() };
    const before = busy.get(name) ?? Promise.resolve();
    waiting.set(name, next);
    next.done = before
      .catch(() => undefined)
      .then(() => {
        waiting.delete(name);
        return next.text === null ? copies.remove(name) : copies.write(name, next.text);
      });
    const settled = next.done.catch(() => undefined);
    busy.set(name, settled);
    void settled.then(() => busy.get(name) === settled && busy.delete(name));
    return next.done;
  };
  return {
    list: copies.list,
    read: async (name) => {
      await busy.get(name);
      return copies.read(name);
    },
    write: (name, text) => put(name, text),
    remove: (name) => put(name, null),
    settled: async () => {
      while (busy.size) await Promise.all(busy.values());
    },
  };
}
