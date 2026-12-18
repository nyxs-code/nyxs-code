/** `web_page_text` and `web_caption_cues` for tests of what surrounds them: the title and the bare
 *  text, and plain cues. What Rust really reads is tested in `page_text.rs` and `search_results.rs`. */
export async function fakePageText(cmd: string, html: Uint8Array): Promise<unknown> {
  const page = new TextDecoder().decode(html);
  if (cmd === "web_caption_cues") {
    return [...page.matchAll(/<text start="(\d+)">([^<]*)<\/text>/g)].map((m) => ({ startMs: Number(m[1]) * 1000, text: m[2] }));
  }
  if (cmd !== "web_page_text") return null;
  const title = /<title>(.*?)<\/title>/.exec(page)?.[1] ?? "";
  return { title, description: "", text: page.replace(/<[^>]+>/g, " ").trim() };
}
