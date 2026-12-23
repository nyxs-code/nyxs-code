import { beforeAll, describe, expect, it, vi } from "vitest";
import { savedChat } from "./fixtures/savedChat";

/** Each write waits until the test lets it finish. */
const calls: Array<{ cmd: string; id?: unknown; json?: unknown; done: () => void }> = [];
vi.mock("@/lib/ipc", () => ({
  invoke: vi.fn((cmd: string, args: { id?: unknown; json?: unknown } = {}, options?: { headers?: unknown }) => {
    const sent = cmd === "nyxs_save_chat" ? savedChat(args, options) : args;
    return new Promise<null>((resolve) => calls.push({ cmd, id: sent.id, json: sent.json, done: () => resolve(null) }));
  }),
}));

type ChatStore = typeof import("@/lib/chatStore");
let store: ChatStore;

beforeAll(async () => {
  (globalThis as unknown as { window: Record<string, unknown> }).window = { __TAURI_INTERNALS__: {} };
  store = await import("@/lib/chatStore");
});

const flush = () => new Promise((r) => setTimeout(r, 0));
const chat = (content: string) => ({ id: "c1", title: "t", messages: [{ id: "m1", role: "user", content }] }) as never;

describe("chat file writes", () => {
  it("sends a chat's next write only after the previous one answered, so they land in order", async () => {
    const first = store.saveChatFile(chat("first"));
    const second = store.saveChatFile(chat("second"));
    const gone = store.deleteChatFile("c1");
    await flush();
    expect(calls.map((c) => c.cmd)).toEqual(["nyxs_save_chat"]);
    calls[0].done();
    await first;
    await flush();
    expect(calls).toHaveLength(2);
    expect(String(calls[1].json)).toContain("second");
    calls[1].done();
    await second;
    await flush();
    expect(calls[2].cmd).toBe("nyxs_delete_chat");
    calls[2].done();
    await gone;
  });

  it("leaves old screenshots out of the chat's file", async () => {
    calls.length = 0;
    const jpeg = "J".repeat(1000);
    const turn = (n: number) => ({
      id: `a${n}`,
      role: "assistant",
      content: "",
      responseMessages: [{ role: "tool", content: [{ type: "tool-result", toolCallId: `c${n}`, toolName: "Computer", output: { type: "content", value: [{ type: "image-data", data: jpeg, mediaType: "image/jpeg" }] } }] }],
    });
    const saving = store.saveChatFile({ id: "c9", title: "t", messages: [0, 1, 2, 3, 4].map(turn) } as never);
    await flush();
    calls[0].done();
    await saving;
    expect(String(calls[0].json).split(jpeg).length - 1).toBe(3);
  });

  it("sends only what changed since the last write, and all of it when that isn't on disk any more", async () => {
    const { invoke } = await import("@/lib/ipc");
    const disk = { text: "", mtime: 1, lose: false };
    const sent: number[] = [];
    const before = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((async (_cmd: string, args: unknown, options?: { headers?: Record<string, string> }) => {
      const text = new TextDecoder().decode(args as Uint8Array);
      const headers = options?.headers ?? {};
      sent.push(text.length);
      if (headers["x-keep"]) {
        if (disk.lose || Number(headers["x-len"]) !== disk.text.length || Number(headers["x-mtime"]) !== disk.mtime) return { stamp: null, needsWhole: true };
        disk.text = disk.text.split("\n").slice(0, 1 + Number(headers["x-keep"])).map((l) => `${l}\n`).join("") + text;
      } else disk.text = text;
      disk.mtime++;
      return { stamp: { len: disk.text.length, mtime: disk.mtime }, needsWhole: false };
    }) as never);
    try {
      const old = { id: "m1", role: "user", content: "line\nbreak ".repeat(1000) };
      const saves = async (messages: object[], more: object = {}) => {
        await store.saveChatFile({ id: "c7", title: "t", messages, ...more } as never);
        const file = JSON.parse(disk.text) as { messages: unknown[] };
        expect(file.messages).toEqual(messages);
        return file;
      };
      await saves([old]);
      await saves([old, { id: "m2", role: "assistant", content: "a" }]);
      const reply = { id: "m2", role: "assistant", content: "ab" };
      await saves([old, reply], { fileHistory: { snapshots: [], trackedFiles: ["a.ts"], snapshotSequence: 1 } });
      expect(sent[0]).toBeGreaterThan(10_000);
      expect(Math.max(sent[1], sent[2])).toBeLessThan(200);
      // Messages taken back, then all of them.
      await saves([old]);
      await saves([reply]);
      await saves([]);
      await saves([old, reply]);
      disk.lose = true;
      sent.length = 0;
      await saves([old, reply, { id: "m3", role: "user", content: "c" }]);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toBeGreaterThan(10_000);
      // Out of memory, nothing is known of the file.
      disk.lose = false;
      store.forgetChatFile("c7");
      sent.length = 0;
      await saves([old, reply]);
      expect(sent).toHaveLength(1);
    } finally {
      vi.mocked(invoke).mockImplementation(before);
    }
  });

  it("doesn't hold one chat's write behind another's", async () => {
    calls.length = 0;
    void store.saveChatFile(chat("a"));
    void store.saveChatFile({ ...(chat("b") as object), id: "c2" } as never);
    await flush();
    expect(calls.map((c) => c.id)).toEqual(["c1", "c2"]);
    for (const c of calls) c.done();
  });
});
