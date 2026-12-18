//! What a web page says, for WebFetch and WebSearch. Read here because the page's thread can't be
//! trusted with someone else's HTML: JavaScript's regular expressions go back over the text for
//! every tag left open, and 0.3 MB of them held the window for 17 seconds. These ones read it in
//! proportion to its length.

use super::attachments::raw_header;
use super::*;
use regex::{Captures, Regex};
use std::sync::LazyLock;

const MAX_DESCRIPTION: usize = 2000;

#[derive(Debug, PartialEq, Serialize)]
pub struct PageText {
    /// What the page says about itself in its <head>; "" when it doesn't.
    title: String,
    description: String,
    /// Its body as plain text, a line per block.
    text: String,
}

/// The HTML comes as the raw body and the page's address in `x-url`.
#[tauri::command(async)]
pub fn web_page_text(request: tauri::ipc::Request<'_>) -> Result<PageText, String> {
    const CMD: &str = "web_page_text";
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(format!("{CMD} takes the page as bytes."));
    };
    let url = raw_header(&request, CMD, "x-url")?;
    Ok(read_page(&String::from_utf8_lossy(bytes), &url))
}

pub(super) fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

fn read_page(html: &str, url: &str) -> PageText {
    static TITLE: LazyLock<Regex> = LazyLock::new(|| regex(r"(?is)<title[^>]*>(.*?)</title>"));
    let title = meta(html, "property", "og:title")
        .or_else(|| TITLE.captures(html).map(|c| inline(&c[1])))
        .unwrap_or_default();
    let description = video_description(html, url)
        .or_else(|| meta(html, "property", "og:description"))
        .or_else(|| meta(html, "name", "description"))
        .unwrap_or_default();
    PageText {
        title,
        description: match description.char_indices().nth(MAX_DESCRIPTION) {
            Some((cut, _)) => format!("{}…", &description[..cut]),
            None => description,
        },
        text: plain_text(html),
    }
}

/// A `<meta>`'s content, when it has any.
fn meta(html: &str, attr: &str, name: &str) -> Option<String> {
    static CONTENT: LazyLock<Regex> =
        LazyLock::new(|| regex(r#"(?i)\bcontent="([^"]*)"|\bcontent='([^']*)'"#));
    let tag = regex(&format!(r#"(?i)<meta\b[^>]*\b{attr}=["']{name}["'][^>]*>"#));
    let found = CONTENT.captures(tag.find(html)?.as_str())?;
    let content = inline(found.get(1).or(found.get(2))?.as_str());
    (!content.is_empty()).then_some(content)
}

/// A YouTube video's whole description, which is in the page's data: its `<meta>` has the start.
fn video_description(html: &str, url: &str) -> Option<String> {
    static DESCRIPTION: LazyLock<Regex> =
        LazyLock::new(|| regex(r#""shortDescription":("(?:[^"\\]|\\.)*")"#));
    let url = tauri::Url::parse(url).ok()?;
    let host = url.host_str()?;
    let youtube = ["youtube.com", "youtu.be"]
        .iter()
        .any(|site| host == *site || host.ends_with(&format!(".{site}")));
    if !youtube {
        return None;
    }
    let text: String = serde_json::from_str(&DESCRIPTION.captures(html)?[1]).ok()?;
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

fn plain_text(html: &str) -> String {
    static STEPS: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
        [
            (r"(?is)<script.*?</script>", ""),
            (r"(?is)<style.*?</style>", ""),
            (r"(?is)<noscript.*?</noscript>", ""),
            (r"(?s)<!--.*?-->", ""),
            (r"(?i)<br\s*/?>", "\n"),
            // Not `<link>`.
            (r"(?i)<li\b[^>]*>", "\n- "),
            (
                r"(?i)</(p|div|section|article|header|footer|li|tr|h[1-6]|ul|ol|table)>",
                "\n",
            ),
            (r"<[^>]+>", ""),
        ]
        .map(|(pattern, with)| (regex(pattern), with))
        .into()
    });
    static SPACES: LazyLock<[(Regex, &str); 3]> = LazyLock::new(|| {
        [(r"[ \t]+", " "), (r" *\n *", "\n"), (r"\n{3,}", "\n\n")]
            .map(|(pattern, with)| (regex(pattern), with))
    });
    let replaced = |text: String, steps: &[(Regex, &str)]| {
        steps
            .iter()
            .fold(text, |s, (re, with)| re.replace_all(&s, *with).into_owned())
    };
    let text = entities(&replaced(html.to_string(), &STEPS));
    replaced(text, &*SPACES).trim().to_string()
}

static TAG: LazyLock<Regex> = LazyLock::new(|| regex(r"<[^>]+>"));

/// A piece of HTML as one line of text.
pub(super) fn inline(html: &str) -> String {
    one_line(&entities(&TAG.replace_all(html, "")))
}

/// Text whose entities were read already, without its tags and as one line.
pub(super) fn without_tags(text: &str) -> String {
    one_line(&TAG.replace_all(text, ""))
}

/// U+FEFF isn't a space to Rust; it is to JavaScript, which read this before, and it's as invisible.
fn one_line(text: &str) -> String {
    text.split(|c: char| c.is_whitespace() || c == '\u{feff}')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn entities(text: &str) -> String {
    static NUMBER: LazyLock<Regex> = LazyLock::new(|| regex(r"&#(?:([0-9]+)|[xX]([0-9a-fA-F]+));"));
    if !text.contains('&') {
        return text.to_string();
    }
    let named = [
        ("&nbsp;", " "),
        ("&amp;", "&"),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&apos;", "'"),
    ]
    .iter()
    .fold(text.to_string(), |s, (entity, with)| {
        s.replace(entity, with)
    });
    NUMBER
        .replace_all(&named, |c: &Captures| {
            let code = match (c.get(1), c.get(2)) {
                (Some(n), _) => n.as_str().parse().ok(),
                (_, Some(hex)) => u32::from_str_radix(hex.as_str(), 16).ok(),
                _ => None,
            };
            code.and_then(char::from_u32)
                .unwrap_or(char::REPLACEMENT_CHARACTER)
                .to_string()
        })
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_title_and_description_from_the_head() {
        let html = r#"<html><head><title>Old title</title><meta property="og:title" content="Serde &amp; friends">
      <meta name="description" content='A framework for serializing "Rust" data'></head><body><script>x</script></body></html>"#;
        let page = read_page(html, "https://serde.rs/");
        assert_eq!(page.title, "Serde & friends");
        assert_eq!(
            page.description,
            "A framework for serializing \"Rust\" data"
        );
    }

    #[test]
    fn takes_a_youtube_video_s_whole_description_from_the_page_s_data() {
        let html = r#"<title>A video - YouTube</title><meta name="description" content="Building...">
      <script>var ytInitialPlayerResponse = {"videoDetails":{"shortDescription":"Building systems.\n\nDiscord: https:\/\/discord.gg\/x \"live\""}};</script>"#;
        let page = read_page(html, "https://www.youtube.com/watch?v=ZPjQAKOkLrA");
        assert_eq!(page.title, "A video - YouTube");
        assert_eq!(
            page.description,
            "Building systems.\n\nDiscord: https://discord.gg/x \"live\""
        );
        assert_eq!(
            read_page(html, "https://notyoutube.com/").description,
            "Building..."
        );
    }

    #[test]
    fn gives_the_body_as_lines_of_text() {
        let html = "<link rel=x><style>a{}</style><h1>Hi &#241;&#x1F98A;</h1>\n\n\n<p>a  &lt;b&gt;<br/>c</p><!-- no --><ul><li class=x>one</li><li>two</li></ul><script>no()</script>&#99999999999;";
        assert_eq!(
            read_page(html, "").text,
            "Hi ñ🦊\n\na <b>\nc\n\n- one\n\n- two\n\n\u{fffd}"
        );
    }

    /// Tags never closed took time in proportion to the square of the page's length.
    #[test]
    fn is_not_held_by_a_broken_page() {
        let started = std::time::Instant::now();
        for piece in ["<script>a ", "<li ", "<!-- ", "<meta property=", "<"] {
            read_page(&piece.repeat(2_000_000 / piece.len()), "https://a.b/");
        }
        // About a second in a debug build; it was minutes.
        assert!(started.elapsed().as_secs() < 60);
    }
}
