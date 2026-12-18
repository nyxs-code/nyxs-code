//! What a search engine's page lists, for WebSearch, and the captions of a YouTube video. Read here
//! for the reason `page_text` is: in the window, the time grew with the square of a page whose tags
//! are left open. The patterns use `(?-u:\b)`, the plain-ASCII edge of a word: the other one makes
//! the engine slower on text with accents.

use super::attachments::raw_header;
use super::page_text::{entities, inline, regex, without_tags};
use super::*;
use base64::Engine;
use regex::Regex;
use std::sync::LazyLock;

#[derive(Debug, PartialEq, Serialize)]
pub struct SearchResult {
    title: String,
    url: String,
    snippet: String,
}

/// The page comes as the raw body and the engine it's from in `x-engine`.
#[tauri::command(async)]
pub fn web_search_results(request: tauri::ipc::Request<'_>) -> Result<Vec<SearchResult>, String> {
    const CMD: &str = "web_search_results";
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(format!("{CMD} takes the page as bytes."));
    };
    let page = String::from_utf8_lossy(bytes);
    match raw_header(&request, CMD, "x-engine")?.as_str() {
        "duckduckgo" => Ok(duckduckgo(&page)),
        "bing" => Ok(bing(&page)),
        "mojeek" => Ok(mojeek(&page)),
        "google-news" => Ok(google_news(&page)),
        other => Err(format!("{CMD} doesn't know the engine {other}.")),
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    start_ms: u64,
    text: String,
}

/// The cues of YouTube's default caption format (`<text start="1.2">…</text>`), which comes as the
/// raw body.
#[tauri::command(async)]
pub fn web_caption_cues(request: tauri::ipc::Request<'_>) -> Result<Vec<Cue>, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("web_caption_cues takes the captions as bytes.".into());
    };
    Ok(caption_cues(&String::from_utf8_lossy(bytes)))
}

fn duckduckgo(html: &str) -> Vec<SearchResult> {
    static LINK: LazyLock<Regex> = LazyLock::new(|| {
        regex(r"(?is)<a(?-u:\b)([^>]*(?-u:\b)(?:result__a|result-link)(?-u:\b)[^>]*)>(.*?)</a>")
    });
    static HREF: LazyLock<Regex> = LazyLock::new(|| regex(r#"(?i)href\s*=\s*["']([^"']+)["']"#));
    static SNIPPET: LazyLock<Regex> = LazyLock::new(|| {
        regex(
            r"(?is)<(?:a|td)(?-u:\b)[^>]*(?-u:\b)(?:result__snippet|result-snippet)(?-u:\b)[^>]*>(.*?)</(?:a|td)>",
        )
    });
    let mut out: Vec<SearchResult> = LINK
        .captures_iter(html)
        .filter_map(|link| {
            let url = duckduckgo_target(&HREF.captures(&link[1])?[1]);
            let title = inline(&link[2]);
            (!url.is_empty() && !title.is_empty()).then_some(SearchResult {
                title,
                url,
                snippet: String::new(),
            })
        })
        .collect();
    for (result, snippet) in out.iter_mut().zip(SNIPPET.captures_iter(html)) {
        result.snippet = inline(&snippet[1]);
    }
    out
}

/// DuckDuckGo's links go through a redirect that carries the real address in `uddg`.
fn duckduckgo_target(href: &str) -> String {
    static TARGET: LazyLock<Regex> = LazyLock::new(|| regex("[?&]uddg=([^&]+)"));
    match TARGET.captures(href) {
        Some(target) => crate::video::percent_decode(&target[1]),
        None if href.starts_with("//") => format!("https:{href}"),
        None => href.to_string(),
    }
}

fn bing(html: &str) -> Vec<SearchResult> {
    static LINK: LazyLock<Regex> = LazyLock::new(|| {
        regex(r#"(?is)<h2[^>]*>\s*<a(?-u:\b)[^>]*(?-u:\b)href="([^"]+)"[^>]*>(.*?)</a>"#)
    });
    static CAPTION: LazyLock<Regex> =
        LazyLock::new(|| regex(r#"(?is)class="b_caption".*?<p(?-u:\b)[^>]*>(.*?)</p>"#));
    html.split(r#"<li class="b_algo""#)
        .skip(1)
        .filter_map(|block| {
            let link = LINK.captures(block)?;
            let url = bing_target(&link[1]);
            let title = inline(&link[2]);
            let scheme = url.to_ascii_lowercase();
            let web = scheme.starts_with("http://") || scheme.starts_with("https://");
            (web && !title.is_empty()).then(|| SearchResult {
                title,
                url,
                snippet: CAPTION
                    .captures(block)
                    .map(|c| inline(&c[1]))
                    .unwrap_or_default(),
            })
        })
        .collect()
}

/// Bing's links go through a click tracker that carries the real address as `u=a1<base64url>`.
fn bing_target(href: &str) -> String {
    static TARGET: LazyLock<Regex> = LazyLock::new(|| regex("[?&]u=a1([A-Za-z0-9_-]+)"));
    let url = entities(href);
    let target = TARGET.captures(&url).and_then(|c| {
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(&c[1])
            .ok()
    });
    match target {
        Some(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        None => url,
    }
}

fn mojeek(html: &str) -> Vec<SearchResult> {
    static LINK: LazyLock<Regex> = LazyLock::new(|| {
        regex(r#"(?is)<a class="title"[^>]*href="(https?://[^"]+)"[^>]*>(.*?)</a>"#)
    });
    LINK.captures_iter(html)
        .map(|link| SearchResult {
            title: inline(&link[2]),
            url: link[1].to_string(),
            snippet: String::new(),
        })
        .filter(|result| !result.title.is_empty())
        .collect()
}

/// The headlines of Google News' RSS, newest first.
fn google_news(xml: &str) -> Vec<SearchResult> {
    static ITEM: LazyLock<Regex> = LazyLock::new(|| regex("(?is)<item>(.*?)</item>"));
    static FIELDS: LazyLock<[Regex; 4]> = LazyLock::new(|| {
        [
            "(?is)<title>(.*?)</title>",
            "(?is)<link>(.*?)</link>",
            "(?is)<pubDate>(.*?)</pubDate>",
            "(?is)<source[^>]*>(.*?)</source>",
        ]
        .map(regex)
    });
    let mut items: Vec<(i64, SearchResult)> = ITEM
        .captures_iter(xml)
        .filter_map(|item| {
            let [title, url, date, source] = FIELDS.each_ref().map(|field| {
                field
                    .captures(&item[1])
                    .map(|c| c[1].replace("<![CDATA[", "").replace("]]>", ""))
                    .unwrap_or_default()
            });
            let (title, url, date, source) =
                (inline(&title), url.trim(), date.trim(), inline(&source));
            if title.is_empty() || url.is_empty() {
                return None;
            }
            let time = chrono::DateTime::parse_from_rfc2822(date).map_or(0, |d| d.timestamp());
            let snippet = [date, &source]
                .into_iter()
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            Some((
                time,
                SearchResult {
                    title,
                    url: url.to_string(),
                    snippet,
                },
            ))
        })
        .collect();
    items.sort_by_key(|(time, _)| std::cmp::Reverse(*time));
    items.into_iter().map(|(_, result)| result).collect()
}

fn caption_cues(xml: &str) -> Vec<Cue> {
    static CUE: LazyLock<Regex> = LazyLock::new(|| {
        regex(r#"(?s)<text(?-u:\b)[^>]*(?-u:\b)start="([0-9.]+)"[^>]*>(.*?)</text>"#)
    });
    CUE.captures_iter(xml)
        .filter_map(|cue| {
            // The text is escaped twice: once as XML and once as the HTML inside it.
            let text = without_tags(&entities(&entities(&cue[2])));
            let seconds: f64 = cue[1].parse().unwrap_or(0.0);
            (!text.is_empty()).then_some(Cue {
                start_ms: (seconds * 1000.0).round() as u64,
                text,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result(title: &str, url: &str, snippet: &str) -> SearchResult {
        SearchResult {
            title: title.into(),
            url: url.into(),
            snippet: snippet.into(),
        }
    }

    // One result as Bing serves it: the address behind its click tracker, a date before the snippet.
    const BING_RESULT: &str = r##"<li class="b_algo" data-id iid=SERP.5342><div class="b_tpcn"><a class="tilk" href="https://www.bing.com/ck/a?!&amp;&amp;p=f8c8&amp;u=a1aHR0cHM6Ly9naXRodWIuY29tL3RhdXJpLWFwcHMvdGF1cmkvaXNzdWVzLzEwMDc5&amp;ntb=1"><div class="tptt">github.com</div></a></div><h2><a target="_blank" href="https://www.bing.com/ck/a?!&amp;&amp;p=f8c8&amp;u=a1aHR0cHM6Ly9naXRodWIuY29tL3RhdXJpLWFwcHMvdGF1cmkvaXNzdWVzLzEwMDc5&amp;ntb=1" h="ID=SERP,5144.2">[feat] [v2] How to create a <strong>child web view</strong> #10079 - GitHub</a></h2><div class="b_caption"><p class="b_lineclamp2"><span class="news_dt">Jun 18, 2024</span>&nbsp;&#0183;&#32;Is that right? Also, I found add_child.</p></div></li>"##;

    #[test]
    fn bing_gives_the_title_the_real_address_and_the_snippet() {
        let found = || {
            result(
                "[feat] [v2] How to create a child web view #10079 - GitHub",
                "https://github.com/tauri-apps/tauri/issues/10079",
                "Jun 18, 2024 · Is that right? Also, I found add_child.",
            )
        };
        let page = format!(r#"<ol id="b_results">{BING_RESULT}{BING_RESULT}</ol>"#);
        assert_eq!(bing(&page), [found(), found()]);
        assert_eq!(bing("<html><body>Captcha</body></html>"), []);
    }

    #[test]
    fn bing_keeps_direct_links_and_decodes_non_ascii_addresses() {
        assert_eq!(
            bing_target("https://example.com/a?b=1&amp;c=2"),
            "https://example.com/a?b=1&c=2"
        );
        let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode("https://es.wikipedia.org/wiki/Café");
        assert_eq!(
            bing_target(&format!("https://www.bing.com/ck/a?!&u=a1{encoded}&ntb=1")),
            "https://es.wikipedia.org/wiki/Café"
        );
        // Not base64: the link as it came.
        assert_eq!(bing_target("https://b.c/?u=a1x"), "https://b.c/?u=a1x");
    }

    #[test]
    fn duckduckgo_gives_the_address_behind_its_redirect_in_both_its_pages() {
        let html = r#"<h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdocs.rs%2Fregex%3Fa%3D1&amp;rut=9c">regex - <b>Rust</b></a></h2>
            <a class="result__snippet" href="//x">A library for <b>Rust</b> &amp; more</a>
            <a class="result__a" href="//example.com/ñ">Second</a><a class="result__a">No address</a>"#;
        assert_eq!(
            duckduckgo(html),
            [
                result(
                    "regex - Rust",
                    "https://docs.rs/regex?a=1",
                    "A library for Rust & more"
                ),
                result("Second", "https://example.com/ñ", ""),
            ]
        );
        let lite = r#"<td><a rel="nofollow" href="https://a.b/" class='result-link'>One</a></td><tr><td class='result-snippet'>
              Its text </td></tr>"#;
        assert_eq!(
            duckduckgo(lite),
            [result("One", "https://a.b/", "Its text")]
        );
    }

    #[test]
    fn mojeek_gives_its_titles_and_addresses() {
        let html = r#"<li><h2><a class="title" title="x" href="https://a.b/c">The <b>C</b></a></h2></li><a class="title" href="https://a.b/d"> </a><a class="title" href="/settings">Settings</a>"#;
        assert_eq!(mojeek(html), [result("The C", "https://a.b/c", "")]);
    }

    #[test]
    fn google_news_gives_the_newest_first() {
        let item = |title: &str, date: &str| {
            format!("<item><title>{title}</title><link> https://n.g/{title} </link><pubDate>{date}</pubDate><source url=\"https://s.t\">The Site</source></item>")
        };
        let xml = format!(
            "<channel><title>News</title>{}{}{}<item><title>No link</title></item></channel>",
            item("Undated", ""),
            item("Old", "Tue, 15 Dec 2026 23:00:00 GMT"),
            item(
                "<![CDATA[New]]>",
                "<![CDATA[Wed, 16 Dec 2026 08:00:00 GMT]]>"
            ),
        );
        assert_eq!(
            google_news(&xml),
            [
                result(
                    "New",
                    "https://n.g/New",
                    "Wed, 16 Dec 2026 08:00:00 GMT · The Site"
                ),
                result(
                    "Old",
                    "https://n.g/Old",
                    "Tue, 15 Dec 2026 23:00:00 GMT · The Site"
                ),
                result("Undated", "https://n.g/Undated", "The Site"),
            ]
        );
    }

    #[test]
    fn captions_are_unescaped_twice() {
        let xml = "<?xml version=\"1.0\" encoding=\"utf-8\" ?><transcript><text start=\"1.36\" dur=\"1.68\">[♪♪♪]</text><text start=\"18.64\" dur=\"3.24\">♪ We&amp;#39;re no strangers\nto &lt;i&gt;love&lt;/i&gt; ♪</text><text start=\"20\"> </text></transcript>";
        let cue = |start_ms, text: &str| Cue {
            start_ms,
            text: text.into(),
        };
        assert_eq!(
            caption_cues(xml),
            [
                cue(1360, "[♪♪♪]"),
                cue(18640, "♪ We're no strangers to love ♪")
            ]
        );
    }

    /// Tags never closed took time in proportion to the square of the page's length.
    #[test]
    fn is_not_held_by_a_broken_page() {
        let broken = |piece: &str| piece.repeat(1_000_000 / piece.len());
        let started = std::time::Instant::now();
        for piece in [
            r#"<a class="result__a" href="x">a "#,
            r#"<a class="result__snippet">a "#,
            "<a result__a ",
        ] {
            duckduckgo(&broken(piece));
        }
        let one = r#"<li class="b_algo""#;
        for piece in [r#"<h2><a href="x">a "#, r#"class="b_caption"<p>"#, one] {
            bing(&format!("{one}{}", broken(piece)));
        }
        for piece in [
            r#"<a class="title" href="https://a.b">a "#,
            r#"<a class="title" "#,
        ] {
            mojeek(&broken(piece));
        }
        for piece in ["<item>", "<title>", "<source "] {
            google_news(&broken(piece));
            google_news(&format!("<item>{}</item>", broken(piece)));
        }
        for piece in [r#"<text start="1">a "#, "<text ", r#"<text start="1" "#] {
            caption_cues(&broken(piece));
        }
        // A few seconds in a debug build; it was minutes.
        assert!(started.elapsed().as_secs() < 60);
    }
}
