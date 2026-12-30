//! The page a PDF is printed from. The browser gets it from an address of its own on this computer
//! instead of a file: a page opened as `file://` can show any other file, so what the model wrote
//! could put one from outside the project in the PDF. From here a browser refuses `file://`, and the
//! pictures and styles the page names on this computer go through `confine`, like the agent's reads.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::{confine, new_token};

const MAX_FILE: u64 = 64 * 1024 * 1024;
const REQUEST_WAIT: Duration = Duration::from_secs(10);
/// The page's own name in its folder.
const PAGE: &str = "nyxs-page.html";

/// Serves one page until it's dropped.
pub(super) struct PdfPage {
    pub url: String,
    port: u16,
    over: Arc<AtomicBool>,
}

struct Site {
    /// What every address starts with: nobody else on this computer knows it.
    root: String,
    page: PathBuf,
    html: String,
    scope: Option<String>,
}

impl PdfPage {
    /// `folder`: where the PDF goes, which the page's relative addresses start from.
    pub fn serve(html: &str, folder: &Path, scope: Option<&str>) -> std::io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        let root = format!("/{}/", new_token());
        let page = folder.join(PAGE);
        let site = Arc::new(Site {
            html: with_served_files(html, &format!("http://127.0.0.1:{port}{root}")),
            page: page.clone(),
            scope: scope.map(str::to_string),
            root,
        });
        let url = format!("http://127.0.0.1:{port}{}{}", site.root, address_of(&page));
        let over = Arc::new(AtomicBool::new(false));
        let stop = over.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                if stop.load(Ordering::Acquire) {
                    return;
                }
                let site = site.clone();
                std::thread::spawn(move || {
                    let _ = answer(stream, &site);
                });
            }
        });
        Ok(PdfPage { url, port, over })
    }
}

impl Drop for PdfPage {
    fn drop(&mut self) {
        self.over.store(true, Ordering::Release);
        // Wakes the thread that waits for a connection.
        let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port));
    }
}

/// `file:///C:/x.png` in the page, as the address it has here.
fn with_served_files(html: &str, base: &str) -> String {
    const SCHEME: &str = "file:///";
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut from = 0;
    while let Some(at) = lower[from..].find(SCHEME) {
        out.push_str(&html[from..from + at]);
        out.push_str(base);
        from += at + SCHEME.len();
    }
    out.push_str(&html[from..]);
    out
}

/// A path as the end of an address: `C:/My%20docs/a.html`, `home/me/a.html`.
fn address_of(path: &Path) -> String {
    let path = path.to_string_lossy().replace('\\', "/");
    path.trim_start_matches('/')
        .bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'/' | b'.' | b'-' | b'_' | b':' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// The path an address names.
fn path_of(address: &str) -> Option<PathBuf> {
    let address = address.split(['?', '#']).next()?;
    let mut bytes = Vec::with_capacity(address.len());
    let mut rest = address.as_bytes();
    while let Some((&b, more)) = rest.split_first() {
        if b == b'%' {
            let hex = std::str::from_utf8(more.get(..2)?).ok()?;
            bytes.push(u8::from_str_radix(hex, 16).ok()?);
            rest = &more[2..];
        } else {
            bytes.push(b);
            rest = more;
        }
    }
    let path = String::from_utf8(bytes).ok()?;
    Some(if cfg!(windows) {
        PathBuf::from(path.replace('/', "\\"))
    } else {
        PathBuf::from(format!("/{path}"))
    })
}

fn same_path(a: &Path, b: &Path) -> bool {
    let plain = |p: &Path| p.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        plain(a).eq_ignore_ascii_case(&plain(b))
    } else {
        plain(a) == plain(b)
    }
}

/// What an address answers with, or the error's status.
fn content(site: &Site, address: &str) -> Result<(Vec<u8>, &'static str), &'static str> {
    let path = address
        .strip_prefix(&site.root)
        .and_then(path_of)
        .ok_or("404 Not Found")?;
    if same_path(&path, &site.page) {
        return Ok((site.html.clone().into_bytes(), "text/html; charset=utf-8"));
    }
    confine(&path.to_string_lossy(), site.scope.as_deref()).map_err(|_| "403 Forbidden")?;
    let size = std::fs::metadata(&path)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| m.len());
    if size.is_none_or(|n| n > MAX_FILE) {
        return Err("404 Not Found");
    }
    let bytes = std::fs::read(&path).map_err(|_| "404 Not Found")?;
    Ok((bytes, kind_of(&path)))
}

fn kind_of(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase());
    match ext.as_deref().unwrap_or_default() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "txt" | "md" | "csv" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn answer(mut stream: TcpStream, site: &Site) -> std::io::Result<()> {
    stream.set_read_timeout(Some(REQUEST_WAIT))?;
    let mut reader = BufReader::new((&stream).take(64 * 1024));
    let mut first = String::new();
    reader.read_line(&mut first)?;
    // The headers say nothing it needs, but closing with them unread would cut the answer.
    let mut header = String::new();
    while reader.read_line(&mut header)? > 2 {
        header.clear();
    }
    let mut words = first.split_whitespace();
    let got = match (words.next(), words.next()) {
        (Some("GET"), Some(address)) => content(site, address),
        _ => Err("405 Method Not Allowed"),
    };
    let (status, body, kind) = match got {
        Ok((body, kind)) => ("200 OK", body, kind),
        Err(status) => (status, Vec::new(), "text/plain"),
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(&body)?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(url: &str) -> (String, String) {
        let rest = url.strip_prefix("http://").unwrap();
        let (host, path) = rest.split_once('/').unwrap();
        let mut s = TcpStream::connect(host).unwrap();
        s.write_all(format!("GET /{path} HTTP/1.1\r\nHost: {host}\r\n\r\n").as_bytes())
            .unwrap();
        let mut all = String::new();
        s.read_to_string(&mut all).unwrap();
        let (head, body) = all.split_once("\r\n\r\n").unwrap();
        let status = head.split(' ').nth(1).unwrap().to_string();
        (status, body.to_string())
    }

    #[test]
    fn serves_the_page_and_the_projects_files_and_nothing_else() {
        let base = std::env::temp_dir().join(format!("nyxs pdf ñ {}", std::process::id()));
        let (project, other) = (base.join("project"), base.join("other"));
        for dir in [&project.join("img"), &other] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(project.join("img/a b.svg"), "<svg/>").unwrap();
        std::fs::write(other.join("secret.txt"), "secret").unwrap();
        let scope = format!("pdf-page-{}", std::process::id());
        crate::agent::set_scope_roots_for_tests(&scope, &[project.to_string_lossy().into_owned()]);
        let secret = address_of(&other.join("secret.txt"));
        let html = format!("<img src='img/a b.svg'><iframe src='FILE:///{secret}'></iframe>");
        let page = PdfPage::serve(&html, &project, Some(&scope)).unwrap();
        let root = page.url.split(&address_of(&project)).next().unwrap();

        let (status, body) = get(&page.url);
        assert_eq!(status, "200");
        assert!(body.contains(&format!("src='{root}{secret}'")), "{body}");
        let folder = page.url.strip_suffix(PAGE).unwrap();
        assert_eq!(get(&format!("{folder}img/a%20b.svg")).1, "<svg/>");
        assert_eq!(get(&format!("{root}{secret}")).0, "403");
        assert_eq!(get(&format!("{folder}../other/secret.txt")).0, "403");
        assert_eq!(get(&format!("{folder}missing.png")).0, "404");
        let port = page.port;
        assert_eq!(get(&format!("http://127.0.0.1:{port}/{secret}")).0, "404");
        drop(page);
        let _ = std::fs::remove_dir_all(&base);
    }
}
