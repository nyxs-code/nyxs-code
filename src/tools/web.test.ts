import { describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ipc", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));

import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { addressInQuery, bingSearch, duckDuckGoSearch, googleNewsSearch, mcpToolText, mojeekSearch, parseExaResults, parseParallelResults } from "./web";

describe("keyless search endpoints", () => {
  const exaText =
    "Title: Rivera, Ana | Example Legal\nURL: https://www.example-legal.com/team/ana-rivera/\nPublished: N/A\nAuthor: N/A\nHighlights:\nAna Rivera is a contracts\n\nand employment attorney.\n\n" +
    "Title: Example Bar | Find A Lawyer\n |  Ana Rivera\nURL: https://bar.example.org/attorneys/member.cfm?id=12345\nPublished: 2017-09-19T00:00:00.000Z\nAuthor: N/A\nHighlights:\nAttorney at law.";

  it("reads Exa's event stream and its result blocks", () => {
    const stream = `event: message\ndata: ${JSON.stringify({ result: { content: [{ type: "text", text: exaText }] }, jsonrpc: "2.0", id: 1 })}\n\n`;
    expect(parseExaResults(mcpToolText(stream)!)).toEqual([
      {
        title: "Rivera, Ana | Example Legal",
        url: "https://www.example-legal.com/team/ana-rivera/",
        snippet: "Ana Rivera is a contracts and employment attorney.",
      },
      { title: "Example Bar | Find A Lawyer | Ana Rivera", url: "https://bar.example.org/attorneys/member.cfm?id=12345", snippet: "2017-09-19 · Attorney at law." },
    ]);
  });

  it("reads Parallel's JSON answer", () => {
    const answer = JSON.stringify({
      results: [
        { url: "https://bar.example.org/directories/profile?num=54321", title: "Example Bar Member Profile", publish_date: null, excerpts: ["Ana Rivera", "Admitted: 09/19/2017"] },
        { url: "https://example.com/no-title", excerpts: ["x"] },
      ],
    });
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: answer }] } });
    expect(parseParallelResults(mcpToolText(body)!)).toEqual([
      { title: "Example Bar Member Profile", url: "https://bar.example.org/directories/profile?num=54321", snippet: "Ana Rivera … Admitted: 09/19/2017" },
    ]);
  });

  it("treats an error answer as no answer", () => {
    expect(mcpToolText(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests" } }))).toBeNull();
    expect(mcpToolText(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "limit" }] } }))).toBeNull();
  });
});
import { searchableTitle } from "./WebSearch/tool";

describe("searching for a page's title", () => {
  it("drops the site's own name and keeps the rest", () => {
    expect(searchableTitle("Serde - GitHub", "https://github.com/serde-rs/serde")).toBe("Serde");
    expect(searchableTitle("KIMI K3.1? - YouTube", "https://www.youtube.com/watch?v=x")).toBe("KIMI K3.1?");
    expect(searchableTitle("KIMI K3.1? - Vibecodeando - Dia 23 #codex", "https://www.youtube.com/watch?v=x")).toBe(
      "KIMI K3.1? - Vibecodeando - Dia 23 #codex",
    );
  });

  it("is empty when the page is only the site (a YouTube id that isn't a video)", () => {
    expect(searchableTitle("- YouTube", "https://www.youtube.com/watch?v=JavaScripts")).toBe("");
  });
});

describe("a search query that is a web address", () => {
  const url = (q: string) => addressInQuery(q)?.url ?? null;

  it("is taken as an address with a scheme or a path, alone or among words", () => {
    expect(url("https://www.youtube.com/watch?v=ZPjQAKOkLrA")).toBe("https://www.youtube.com/watch?v=ZPjQAKOkLrA");
    expect(url("youtube.com/watch?v=ZPjQAKOkLrA")).toBe("https://youtube.com/watch?v=ZPjQAKOkLrA");
    expect(url(" <https://docs.rs/serde> ")).toBe("https://docs.rs/serde");
    expect(url("what is (youtube.com/shorts/abc), explained")).toBe("https://youtube.com/shorts/abc");
    expect(addressInQuery("https://docs.rs/serde")?.guessed).toBe(false);
  });

  it("guesses a YouTube video from its id next to the word youtube", () => {
    expect(addressInQuery("youtube ZPjQAKOkLrA")).toEqual({ url: "https://www.youtube.com/watch?v=ZPjQAKOkLrA", guessed: true });
    expect(url("youtu.be dQw4w9WgXcQ video")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(url("ZPjQAKOkLrA")).toBeNull();
    expect(url("youtube Programming tutorial")).toBeNull();
  });

  it("leaves words and bare domains to the search engine", () => {
    expect(url("github.com")).toBeNull();
    expect(url("React 19 release notes")).toBeNull();
  });
});

// What each page says is read in Rust, and tested in search_results.rs.
describe("the search engines' pages", () => {
  const engines = [
    ["duckduckgo", duckDuckGoSearch],
    ["bing", bingSearch],
    ["mojeek", mojeekSearch],
    ["google-news", googleNewsSearch],
  ] as const;

  it.each(engines)("%s: its page goes to Rust as bytes, under its name", async (engine, search) => {
    vi.mocked(tauriFetch).mockResolvedValue({ status: 200, text: async () => "<p>ñ</p>" } as Response);
    const found = [{ title: "t", url: "https://a.b", snippet: "" }];
    invoke.mockReset().mockResolvedValue(found);
    expect(await search("x")).toEqual(found);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("web_search_results", new TextEncoder().encode("<p>ñ</p>"), { headers: { "x-engine": engine } });
  });

  it("finds nothing when the page can't be read", async () => {
    invoke.mockReset().mockRejectedValue(new Error("no"));
    expect(await bingSearch("x")).toEqual([]);
  });
});
