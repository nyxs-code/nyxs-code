import { describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ list: [] as string[], release: [] as (() => void)[] }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => {
    sent.list.push(cmd);
    return new Promise<void>((resolve, reject) => sent.release.push(cmd === "fails" ? () => reject(new Error("no")) : resolve));
  },
}));

const { invoke, invokeFirst } = await import("@/lib/ipc");
const settle = () => new Promise((r) => setTimeout(r));

describe("invokeFirst", () => {
  it("the commands after it wait until it arrived, also when it failed", async () => {
    void invoke("before");
    invokeFirst("fails");
    void invoke("read");
    void invoke("list");
    await settle();
    expect(sent.list).toEqual(["before", "fails"]);
    sent.release[1]();
    await settle();
    expect(sent.list).toEqual(["before", "fails", "read", "list"]);
    // And nothing waits once it's done.
    void invoke("later");
    expect(sent.list.at(-1)).toBe("later");
  });
});
