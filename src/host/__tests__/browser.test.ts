// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ calls: [] as [string, Record<string, unknown>][], answers: {} as Record<string, (args: Record<string, unknown>) => unknown> }));
vi.mock("@/lib/ipc", async (real) => ({
  ...(await real<object>()),
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    fake.calls.push([cmd, args]);
    return fake.answers[cmd]?.(args) ?? null;
  },
}));

import { BROWSER_TOOLS } from "@/lib/browserTools";
import { addressFor, closeBrowser, offerBrowsers } from "../browser";

const tool = (name: string, input: Record<string, unknown> = {}, chat = "s1") => BROWSER_TOOLS.find((d) => d.name === name)!.run(input, chat);
const named = (cmd: string) => fake.calls.filter(([c]) => c === cmd).map(([, args]) => args);

offerBrowsers(() => "/home/nyxs/projects/site");

beforeEach(() => {
  closeBrowser("s1");
  closeBrowser("s2");
  fake.calls = [];
  fake.answers = {
    headless_browser_open: ({ url }) => ({ url: url ?? "http://localhost:5173/", title: "Site", complete: true }),
    preview_agent_run: ({ cmd }) => `${cmd} answered`,
    headless_browser_shot: () => ({ data: "AAAA", width: 375, height: 812, sourceWidth: 750, sourceHeight: 1624, path: "/tmp/nyxs-screenshots/s1/a.jpg" }),
    agent_set_preview_root: () => "nyxspreview://localhost:41000",
  };
});

describe("the browser of a cloud session", () => {
  it("opens the project's page, reads it and keeps other sites in a tab of their own", async () => {
    const out = await tool("navigate", { url: "localhost:5173" });
    expect(out.text).toMatch(/^Loaded http:\/\/localhost:5173 \("Site"\)\.[\s\S]*snapshot answered$/);
    await tool("navigate", { url: "https://example.com" });
    await tool("navigate", { url: "http://localhost:5173/about" });
    const [first, other, again] = named("headless_browser_open");
    expect(other.tab).not.toBe(first.tab);
    expect(again.tab).toBe(first.tab);
  });

  it("each session has its own, and it goes with it", async () => {
    await tool("navigate", { url: "localhost:1" });
    await tool("navigate", { url: "localhost:1" }, "s2");
    const [one, two] = named("headless_browser_open");
    expect([one.chat, two.chat]).toEqual(["s1", "s2"]);
    expect(one.tab).not.toBe(two.tab);
    closeBrowser("s1");
    expect(named("headless_browser_close")).toEqual([{ chat: "s1" }]);
    await expect(tool("snapshot")).rejects.toThrow("Use navigate first");
    expect((await tool("snapshot", {}, "s2")).text).toBe("snapshot answered");
  });

  it("a picture says where it is, and its pixels are the page's whatever its screen", async () => {
    await tool("navigate", { url: "localhost:1" });
    const shot = await tool("screenshot");
    expect(shot.image?.data).toBe("AAAA");
    expect(shot.text).toContain("![what it shows](/tmp/nyxs-screenshots/s1/a.jpg)");
    expect(shot.text).not.toContain("window covering");
    await tool("click_at", { x: 10, y: 20 });
    expect(named("preview_agent_run").at(-1)).toMatchObject({ cmd: "click_at", args: { x: 20, y: 40 } });
  });

  it("follows the page where a click takes it", async () => {
    await tool("navigate", { url: "localhost:1" });
    fake.answers.preview_agent_run = ({ cmd }) => (cmd === "click" ? "Done. The page navigated to https://example.com/a. It is a new tab" : "ok");
    await tool("click", { ref: "e1" });
    fake.answers.preview_agent_status = () => null;
    expect((await tool("screenshot")).text).toContain("Screenshot of https://example.com/a (");
  });
});

describe("the address it opens", () => {
  const at = (asked: string) => addressFor(asked, "/home/nyxs/projects/site");

  it("serves a page of the project and reads any other file", async () => {
    expect(await at("./pages/my page.html?tab=2#top")).toBe("http://nyxspreview.localhost:41000/my%20page.html?tab=2#top");
    expect(named("agent_set_preview_root")[0].root).toBe("/home/nyxs/projects/site/pages");
    expect(await at("/tmp/año.png")).toBe("file:///tmp/a%C3%B1o.png");
    await expect(addressFor("a.html", null)).rejects.toThrow("no folder yet");
  });

  it("takes websites and searches as the address bar does", async () => {
    expect(await at("localhost:3000/a")).toBe("http://localhost:3000/a");
    expect(await at("example.com")).toBe("https://example.com");
    expect(await at("rust pipes")).toMatch(/^https:\/\/.*rust%20pipes/);
  });
});
