import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ list: [] as { cmd: string; args: unknown }[] }));
vi.mock("@/lib/ipc", () => ({
  invokeFirst: (cmd: string, args: unknown) => void calls.list.push({ cmd, args }),
  invoke: async (cmd: string, args: unknown) => {
    calls.list.push({ cmd, args });
    if (cmd === "remote_forward") return 5174;
    throw new Error(`unexpected ${cmd}`);
  },
}));

import { CLOUD_HOST, isInsideRemote, isRemotePath, noteUserAction, parseRemote, remoteHostOf, remoteUri, resolveRemotePath, tunnelUrl } from "@/lib/remote";
import { resolvePath } from "@/tools/paths";

describe("remote paths", () => {
  it("parses Unix and Windows machines' paths", () => {
    expect(parseRemote("ssh://vps/home/me/app/")).toEqual({ host: "vps", path: "/home/me/app" });
    expect(parseRemote("ssh://me@casa:2222/C:/code/app")).toEqual({ host: "me@casa:2222", path: "C:/code/app" });
    expect(parseRemote("ssh://vps")).toEqual({ host: "vps", path: "/" });
    expect(parseRemote("/home/me")).toBeNull();
    expect(remoteUri("casa", "C:\\code\\app")).toBe("ssh://casa/C:/code/app");
  });

  it("resolves what the agent passes against the remote project", () => {
    const ws = "ssh://vps/home/me/app";
    expect(resolveRemotePath("src/a.ts", ws)).toBe("ssh://vps/home/me/app/src/a.ts");
    expect(resolveRemotePath("/home/me/app/b.ts", ws)).toBe("ssh://vps/home/me/app/b.ts");
    expect(resolveRemotePath("ssh://vps/home/me/app/./c/../d.ts", ws)).toBe("ssh://vps/home/me/app/d.ts");
    expect(resolvePath("src\\x.ts", ws)).toBe("ssh://vps/home/me/app/src/x.ts");
  });

  it("refuses paths outside the project or on another machine", () => {
    const ws = "ssh://vps/home/me/app";
    expect(() => resolveRemotePath("../secret", ws)).toThrow(/Access denied/);
    expect(() => resolveRemotePath("/etc/passwd", ws)).toThrow(/Access denied/);
    expect(() => resolveRemotePath("ssh://other/home/me/app/a", ws)).toThrow(/Access denied/);
    expect(isInsideRemote("ssh://vps/home/me/apple", ws)).toBe(false);
    expect(isInsideRemote("ssh://casa/c:/Code/x", "ssh://casa/C:/code")).toBe(true);
  });

  it("sends a remote project's localhost through a tunnel and leaves the rest alone", async () => {
    const ws = "ssh://vps/home/me/app";
    expect(await tunnelUrl("http://localhost:5173/a?b=1", ws)).toBe("http://localhost:5174/a?b=1");
    expect(calls.list.at(-1)).toEqual({ cmd: "remote_forward", args: { host: "vps", port: 5173 } });
    const before = calls.list.length;
    expect(await tunnelUrl("https://example.com/", ws)).toBe("https://example.com/");
    expect(await tunnelUrl("http://localhost:5173/", "E:\\code\\app")).toBe("http://localhost:5173/");
    expect(calls.list.length).toBe(before);
  });
});

describe("the cloud computer's paths", () => {
  const ws = "cloud://home/nyxs/projects/app";

  it("name one machine, with no host in them", () => {
    expect(isRemotePath(ws)).toBe(true);
    expect(parseRemote(`${ws}/`)).toEqual({ host: CLOUD_HOST, path: "/home/nyxs/projects/app" });
    expect(parseRemote("cloud://")).toEqual({ host: CLOUD_HOST, path: "/" });
    expect(remoteUri(CLOUD_HOST, "/home/nyxs/projects/app")).toBe(ws);
    expect(remoteUri(CLOUD_HOST, "/")).toBe("cloud://");
    expect(parseRemote(`ssh://${CLOUD_HOST}/home/nyxs`)).toBeNull();
    expect(remoteHostOf("ssh://cloud/home/nyxs")).toBe("cloud");
  });

  it("resolve and confine what the agent passes", () => {
    expect(resolvePath("src/a.ts", ws)).toBe(`${ws}/src/a.ts`);
    expect(resolvePath("/home/nyxs/projects/app/b.ts", ws)).toBe(`${ws}/b.ts`);
    expect(resolvePath(`${ws}/c/../d.ts`, ws)).toBe(`${ws}/d.ts`);
    expect(() => resolvePath("../other/a.ts", ws)).toThrow(/Access denied/);
    expect(() => resolvePath("/etc/passwd", ws)).toThrow(/Access denied/);
    expect(() => resolvePath("ssh://vps/home/nyxs/projects/app/a.ts", ws)).toThrow(/Access denied/);
    expect(isInsideRemote("cloud://home/nyxs/projects/apple", ws)).toBe(false);
  });
});

describe("noteUserAction", () => {
  afterEach(() => vi.restoreAllMocks());
  const said = () => calls.list.filter((c) => c.cmd === "remote_user_acted").length;

  it("tells the cloud computer once per burst, and nothing anywhere else", () => {
    let now = 100_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    for (const p of ["ssh://vps/home/me/app", "C:\\code\\app", "/home/me", null, undefined]) noteUserAction(p);
    expect(said()).toBe(0);
    const ws = "cloud://home/nyxs/app";
    for (let i = 0; i < 20; i++) noteUserAction(ws);
    expect(said()).toBe(1);
    expect(calls.list.at(-1)).toEqual({ cmd: "remote_user_acted", args: { path: ws } });
    now += 6_000;
    noteUserAction(ws);
    expect(said()).toBe(2);
  });
});
