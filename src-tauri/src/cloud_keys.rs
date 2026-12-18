//! The account's tokens the interface never reads (docs/nube-spec.md, "GitHub y Claude Code"):
//! GitHub's, which is the connector's own sign-in, and Claude Code's long-lived one. They go to the
//! account's cloud, and to its other computers, from here: the interface says where the user wants
//! each one and gets a digest of it, enough to tell one token from another.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

use crate::connectors::{self, GithubToken};

const PREFIX: &str = "cloud-key:";
const SEND_TIMEOUT: Duration = Duration::from_secs(30);

/// The keychain entries the interface's secret commands may not touch.
pub fn is_reserved(account: &str) -> bool {
    account.starts_with(PREFIX)
}

/// By its name in the cloud.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub enum Key {
    #[serde(rename = "GITHUB_TOKEN")]
    Github,
    #[serde(rename = "CLAUDE_CODE_OAUTH_TOKEN")]
    Claude,
}

impl Key {
    const ALL: [Key; 2] = [Key::Github, Key::Claude];

    fn name(self) -> &'static str {
        match self {
            Key::Github => "GITHUB_TOKEN",
            Key::Claude => "CLAUDE_CODE_OAUTH_TOKEN",
        }
    }

    fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.name() == name)
    }
}

fn claude_entry(account: &str) -> Result<String, String> {
    if account.is_empty() || !account.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("Not an account's id".into());
    }
    Ok(format!("{PREFIX}{account}:{}", Key::Claude.name()))
}

/// The same digest as `keyDigest` in `src/lib/cloud/keyLedger.ts`.
fn digest(value: &str) -> String {
    let hash = Sha256::digest(format!("nyxs-key:{value}"));
    hash[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// What the account shares, as the interface may see it: these tokens by their digest.
pub fn without_tokens(opened: &str) -> Result<String, String> {
    let damaged = || "Couldn't read what the cloud sent to this computer".to_string();
    let mut all: Value = serde_json::from_str(opened).map_err(|_| damaged())?;
    for item in all
        .get_mut("items")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        let ours = item
            .get("key")
            .and_then(Value::as_str)
            .and_then(Key::named)
            .is_some();
        let Some(fields) = item.as_object_mut().filter(|_| ours) else {
            continue;
        };
        let value = fields.remove("value");
        if let Some(value) = value.as_ref().and_then(Value::as_str) {
            fields.insert("digest".into(), json!(digest(value.trim())));
        }
    }
    Ok(all.to_string())
}

fn value_in(opened: &str, key: Key) -> Option<String> {
    let all: Value = serde_json::from_str(opened).ok()?;
    all.get("items")?
        .as_array()?
        .iter()
        .find(|i| i.get("key").and_then(Value::as_str) == Some(key.name()))?
        .get("value")?
        .as_str()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

enum Found {
    Nothing,
    Token(String),
    /// It renews itself, so a copy elsewhere would leave one of the two signed out.
    Renews,
}

fn find(
    app: &AppHandle,
    account: &str,
    key: Key,
    connector: Option<&str>,
) -> Result<Found, String> {
    Ok(match key {
        Key::Claude => match crate::agent::secret_get(app, &claude_entry(account)?)? {
            Some(token) if !token.is_empty() => Found::Token(token),
            _ => Found::Nothing,
        },
        Key::Github => match connector {
            None => Found::Nothing,
            Some(id) => match connectors::github_token(app, id)? {
                GithubToken::Missing => Found::Nothing,
                GithubToken::Fixed(token) => Found::Token(token),
                GithubToken::Renews => Found::Renews,
            },
        },
    })
}

#[derive(Serialize)]
pub struct Here {
    digest: Option<String>,
    renews: bool,
}

/// What this computer has of `key`. `connector`: the GitHub connector's id.
#[tauri::command(async)]
pub fn cloud_key_here(
    app: AppHandle,
    account: String,
    key: Key,
    connector: Option<String>,
) -> Result<Here, String> {
    let found = find(&app, &account, key, connector.as_deref())?;
    Ok(Here {
        renews: matches!(found, Found::Renews),
        digest: match found {
            Found::Token(token) => Some(digest(&token)),
            _ => None,
        },
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// When the user made it, in the server's time.
    changed_at: String,
    /// Whether it goes to every computer; missing leaves it as it is.
    devices: Option<bool>,
    /// This computer's pass (`X-Nyxs-Device`).
    pass: Option<String>,
}

fn body_of(key: Key, token: &str, change: &Change) -> Value {
    let mut item = json!({ "key": key.name(), "value": token, "changedAt": change.changed_at });
    if let Some(devices) = change.devices {
        item["devices"] = json!(devices);
    }
    json!({ "items": [item] })
}

/// The server's answer, for the interface to read as any other of the cloud's.
#[derive(Serialize)]
pub struct Answer {
    status: u16,
    date: Option<String>,
    body: String,
    digest: String,
}

fn put(
    base: &str,
    session: &str,
    pass: Option<&str>,
    body: &Value,
    digest: String,
) -> Result<Answer, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(SEND_TIMEOUT)
        // The body has a token in it: it goes to this address and no other.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client
        .put(format!("{base}/api/cloud/secrets"))
        .bearer_auth(session)
        .header("Content-Type", "application/json")
        .body(body.to_string());
    if let Some(pass) = pass {
        request = request.header("X-Nyxs-Device", pass);
    }
    let answer = request.send().map_err(|e| e.to_string())?;
    Ok(Answer {
        status: answer.status().as_u16(),
        date: answer
            .headers()
            .get("date")
            .and_then(|d| d.to_str().ok())
            .map(str::to_string),
        body: answer.text().map_err(|e| e.to_string())?,
        digest,
    })
}

/// Sends this computer's `key` to the account's cloud: only ever to Nyxs' server, with the session
/// of the account in use.
#[tauri::command]
pub async fn cloud_key_send(
    app: AppHandle,
    account: String,
    key: Key,
    connector: Option<String>,
    change: Change,
) -> Result<Answer, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if crate::agent::current_account().is_some_and(|a| a != account) {
            return Err("Another account is in use".into());
        }
        let token = match find(&app, &account, key, connector.as_deref())? {
            Found::Token(token) => token,
            Found::Nothing => return Err("This computer doesn't have it".into()),
            Found::Renews => return Err("This sign-in renews itself and can't be shared".into()),
        };
        let to = crate::remote::cloud::target().map_err(String::from)?;
        let body = body_of(key, &token, &change);
        put(
            &to.base,
            &to.token,
            change.pass.as_deref(),
            &body,
            digest(&token),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Keeps on this computer the `key` another one shared, out of what the server sealed for it.
#[tauri::command(async)]
pub fn cloud_key_take(
    app: AppHandle,
    account: String,
    device: String,
    sealed: String,
    key: Key,
    connector: Option<String>,
) -> Result<(), String> {
    let opened = crate::cloud_device::open_secrets(&app, &account, &device, &sealed)?;
    let token = value_in(&opened, key).ok_or("The cloud didn't send it")?;
    match key {
        Key::Claude => keep_claude(&app, &account, &token),
        Key::Github => {
            let id = connector.ok_or("No connector to keep it in")?;
            connectors::keep_github_token(&app, &id, &token)
        }
    }
}

/// What the user pasted, as a token: in one piece.
fn pasted(value: &str) -> Result<&str, String> {
    let token = value.trim();
    if token.is_empty() || token.contains(char::is_whitespace) {
        return Err("That isn't a token".into());
    }
    Ok(token)
}

/// Keeps the Claude Code token the user pasted.
#[tauri::command(async)]
pub fn cloud_key_keep_claude(app: AppHandle, account: String, token: String) -> Result<(), String> {
    keep_claude(&app, &account, pasted(&token)?)
}

/// Deletes Claude Code's token from this computer. (GitHub's goes with its connector.)
#[tauri::command(async)]
pub fn cloud_key_forget_claude(app: AppHandle, account: String) -> Result<(), String> {
    crate::agent::secret_delete(&app, &claude_entry(&account)?)
}

pub fn keep_claude(app: &AppHandle, account: &str, token: &str) -> Result<(), String> {
    crate::agent::secret_set(app, &claude_entry(account)?, token)
}

/// Claude Code's token, for a computer where nobody signed in to it. One that has its own sign-in
/// keeps using that.
pub fn claude_token() -> Option<String> {
    if crate::host::active() || std::env::var_os(Key::Claude.name()).is_some() {
        return None;
    }
    let app = crate::remote::app()?;
    let entry = claude_entry(&crate::agent::current_account()?).ok()?;
    let token = crate::agent::secret_get(app, &entry).ok().flatten()?;
    (!token.is_empty() && !crate::agent::claude_signed_in()).then_some(token)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    const OPENED: &str = r#"{"items":[
        {"key":"OPENAI_API_KEY","value":"sk-1","updatedAt":"a"},
        {"key":"GITHUB_TOKEN","value":"gho_secret","updatedAt":"b"},
        {"key":"CLAUDE_CODE_OAUTH_TOKEN","value":" sk-ant-oat01-x ","updatedAt":"c"}],
        "deleted":[{"key":"XAI_API_KEY","deletedAt":"d"}]}"#;

    #[test]
    fn the_interface_gets_a_digest_and_never_the_token() {
        let seen = without_tokens(OPENED).unwrap();
        assert!(!seen.contains("gho_secret") && !seen.contains("sk-ant"));
        let seen: Value = serde_json::from_str(&seen).unwrap();
        assert_eq!(seen["items"][0]["value"], "sk-1");
        assert_eq!(seen["items"][1]["digest"], digest("gho_secret"));
        assert_eq!(seen["items"][2]["digest"], digest("sk-ant-oat01-x"));
        assert_eq!(seen["deleted"][0]["key"], "XAI_API_KEY");
        // What can't be read isn't handed over as it came.
        assert!(!without_tokens("gho_secret").unwrap_err().contains("gho"));
    }

    #[test]
    fn the_digest_is_the_interfaces() {
        // `keyDigest("gho_abc")`: keyLedger's test has the same one.
        assert_eq!(digest("gho_abc"), "0079591528a587653078b9ea4c1e8a3c");
    }

    #[test]
    fn finds_the_one_it_takes() {
        assert_eq!(value_in(OPENED, Key::Github).as_deref(), Some("gho_secret"));
        assert_eq!(
            value_in(OPENED, Key::Claude).as_deref(),
            Some("sk-ant-oat01-x")
        );
        assert_eq!(value_in(r#"{"items":[]}"#, Key::Claude), None);
    }

    #[test]
    fn a_pasted_token_is_in_one_piece() {
        assert_eq!(pasted(" sk-ant-oat01-x\n"), Ok("sk-ant-oat01-x"));
        assert!(pasted("  ").is_err());
        assert!(!pasted("sk-ant oat01").unwrap_err().contains("sk-ant"));
    }

    #[test]
    fn its_entry_is_out_of_the_interfaces_reach() {
        assert!(is_reserved(&claude_entry("42").unwrap()));
        assert!(!is_reserved("provider:42:openai"));
        assert!(claude_entry("").is_err() && claude_entry("4:2").is_err());
    }

    /// A server that takes one request and answers it with `answer`. Gives back what it got.
    fn once(answer: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let got = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let (mut all, mut buf) = (String::new(), [0u8; 4096]);
            while !all.ends_with("]}") {
                let n = socket.read(&mut buf).unwrap();
                assert!(n > 0, "cut short: {all}");
                all.push_str(std::str::from_utf8(&buf[..n]).unwrap());
            }
            socket.write_all(answer.as_bytes()).unwrap();
            all
        });
        (base, got)
    }

    fn change(devices: Option<bool>) -> Change {
        Change {
            changed_at: "2026-12-17T10:00:00.000Z".into(),
            devices,
            pass: None,
        }
    }

    #[test]
    fn sends_it_as_this_computer() {
        let (base, got) = once(
            "HTTP/1.1 403 Forbidden\r\nContent-Length: 27\r\nConnection: close\r\n\r\n{\"error\":\"device_required\"}",
        );
        let body = body_of(Key::Github, "gho_1", &change(Some(true)));
        let answer = put(&base, "session", Some("pass"), &body, "d".into()).unwrap();
        assert_eq!(answer.status, 403);
        assert_eq!(answer.body, r#"{"error":"device_required"}"#);
        let got = got.join().unwrap();
        assert!(got.starts_with("PUT /api/cloud/secrets "));
        let head = got.to_ascii_lowercase();
        assert!(head.contains("authorization: bearer session"));
        assert!(head.contains("x-nyxs-device: pass"));
        let sent: Value = serde_json::from_str(got.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(
            sent["items"][0],
            json!({ "key": "GITHUB_TOKEN", "value": "gho_1", "devices": true, "changedAt": "2026-12-17T10:00:00.000Z" })
        );
        assert!(body_of(Key::Claude, "t", &change(None))["items"][0]
            .get("devices")
            .is_none());
    }

    #[test]
    fn a_redirect_does_not_take_the_token_elsewhere() {
        let (base, got) = once(
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:9/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        let body = body_of(Key::Github, "gho_1", &change(None));
        let answer = put(&base, "s", None, &body, "d".into()).unwrap();
        assert_eq!(answer.status, 307);
        got.join().unwrap();
    }
}
