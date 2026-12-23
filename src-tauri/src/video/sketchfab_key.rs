//! The user's Sketchfab API token, which their download API asks for (`asset_library.rs` uses it).
//! Kept as the voice services' keys are (`voice_keys.rs`): in the system's secret store, and the
//! screen that asks for it only sends it here.

use std::time::Duration;

use tauri::AppHandle;

use crate::error::CmdError;

const NAME: &str = "Sketchfab";
/// Their API. A parameter of what calls it, so the tests answer in its place.
pub const API: &str = "https://api.sketchfab.com/v3";

/// The secret that holds the token. Same shape as `providerSecretAccount` in secureStore.ts.
fn account(user: Option<&str>) -> String {
    match user.filter(|u| !u.is_empty()) {
        Some(u) => format!("provider:{u}:sketchfab"),
        None => "provider:sketchfab".to_string(),
    }
}

/// The header a personal token goes in.
pub fn authorization(token: &str) -> String {
    format!("Token {token}")
}

pub fn get(app: &AppHandle, user: Option<&str>) -> Result<Option<String>, String> {
    Ok(crate::agent::nyxs_secret_get(app.clone(), account(user))?
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty()))
}

/// Asks Sketchfab whether it takes the token: whose account it is, which downloads nothing. Its
/// answer has the token in it, so nothing of it is told.
fn check(token: &str, api: &str) -> Result<(), CmdError> {
    let answer = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .and_then(|c| {
            c.get(format!("{api}/me"))
                .header("Authorization", authorization(token))
                .send()
        })
        .map_err(|_| CmdError::voice_key_network(NAME))?;
    match answer.status().as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err(CmdError::voice_key_rejected(NAME)),
        status => Err(CmdError::voice_key_failed(NAME, &format!("HTTP {status}"))),
    }
}

pub fn connect(app: &AppHandle, user: Option<&str>, token: &str) -> Result<(), CmdError> {
    let token = token.trim();
    // What can't be a header can't be a token either.
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_graphic()) {
        return Err(CmdError::voice_key_rejected(NAME));
    }
    check(token, API)?;
    crate::agent::nyxs_secret_set(app.clone(), account(user), token.to_string()).map_err(|e| {
        log::warn!("sketchfab: the token wasn't saved: {e}");
        CmdError::voice_key_not_saved()
    })
}

pub fn disconnect(app: &AppHandle, user: Option<&str>) -> Result<(), CmdError> {
    Ok(crate::agent::nyxs_secret_delete(
        app.clone(),
        account(user),
    )?)
}

#[cfg(test)]
mod tests {
    use super::super::voice_services::tests::serve_paths;
    use super::*;
    use serde_json::json;

    fn code(status: u16) -> String {
        let body = json!({ "username": "someone", "apiToken": "tok_secret" });
        let (api, seen) = serve_paths(vec![("/me", status, body)]);
        let out = check("tok_secret", &api)
            .map_or_else(|e| format!("{} {}", e.code, e.message), |()| "ok".into());
        assert!(!out.contains("tok_secret"), "{out}");
        let asked = seen.lock().unwrap()[0].to_lowercase();
        assert!(asked.contains("authorization: token tok_secret"), "{asked}");
        out
    }

    #[test]
    fn a_token_is_checked_before_it_is_kept() {
        assert_eq!(code(200), "ok");
        assert!(code(401).starts_with("voiceKeyRejected"));
        assert!(code(500).starts_with("voiceKeyFailed"));
    }

    #[test]
    fn no_internet_isnt_a_bad_token() {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let e = check("tok_secret", &format!("http://127.0.0.1:{port}")).unwrap_err();
        assert_eq!(e.code, "voiceKeyNetwork");
    }

    #[test]
    fn a_token_is_of_one_account() {
        assert_eq!(account(Some("u1")), "provider:u1:sketchfab");
        assert_eq!(account(None), "provider:sketchfab");
    }
}
