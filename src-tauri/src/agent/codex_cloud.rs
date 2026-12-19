//! Codex on the user's ChatGPT plan inside their cloud computer (docs/nube-spec.md, "Codex con
//! ChatGPT"). It has a sign-in of its own there: the one on this PC renews itself, and every renewal
//! spends the token the other copy would need. The browser stays on this PC, and a tunnel takes its
//! answer to the port Codex waits on there.

use super::claude_code::remote::{
    callback_port, cancel_login, on_machine, run, spawn_login, wait_login, RemoteLoginEnd,
};
use super::*;
use crate::error::CmdError;
use crate::remote::uri::CLOUD_HOST;

/// This sign-in among the ones under way, where Claude Code's goes by its machine.
const KEY: &str = "codex in the cloud";
const TIMEOUT_MS: u64 = 45_000;
const LINK_TIMEOUT: Duration = Duration::from_secs(30);

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, CmdError> + Send + 'static,
) -> Result<T, CmdError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| CmdError::from(e.to_string()))?
}

/// What `codex login status` says: it exits with an error when nobody is signed in.
fn signed_in(code: Option<i32>, said: &str) -> bool {
    code == Some(0) && said.contains("ChatGPT")
}

fn status() -> Result<bool, CmdError> {
    let out = run(
        CLOUD_HOST,
        "codex login status 2>&1; exit $?",
        false,
        TIMEOUT_MS,
    )?;
    if out.timed_out {
        return Err("The cloud computer didn't answer in time."
            .to_string()
            .into());
    }
    Ok(signed_in(out.code, &out.stdout))
}

/// Whether Codex is signed in with ChatGPT there. It doesn't wake the computer: asleep, it fails.
#[tauri::command]
pub async fn codex_cloud_status() -> Result<bool, CmdError> {
    blocking(status).await
}

/// The link to open: OpenAI's own page, and nothing else a machine may print.
fn login_link(output: &str) -> Option<&str> {
    output
        .split_whitespace()
        .find(|word| word.starts_with("https://auth.openai.com/oauth/authorize?"))
}

/// What a sign-in that failed said, without the instructions it always prints.
fn failure(output: &str) -> String {
    output
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| {
            !l.is_empty()
                && !l.contains("https://")
                && !l.starts_with("Starting local login server")
                && !l.starts_with("If your browser did not open")
                && !l.starts_with("On a remote or headless machine")
        })
        .unwrap_or("")
        .to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexCloudLogin {
    /// Already signed in: there is nothing to open.
    signed_in: bool,
    url: Option<String>,
}

fn start() -> Result<CodexCloudLogin, CmdError> {
    cancel_login(KEY);
    // The user asked for it, so it may wake the computer.
    crate::remote::wake(CLOUD_HOST).map_err(String::from)?;
    if status()? {
        return Ok(CodexCloudLogin {
            signed_in: true,
            url: None,
        });
    }
    let login = spawn_login(CLOUD_HOST, &on_machine("exec codex login 2>&1", false))?;
    let began = Instant::now();
    let url = loop {
        if let Some(url) = login_link(&login.printed()) {
            break url.to_string();
        }
        if login.handle.try_wait().is_some() || began.elapsed() > LINK_TIMEOUT {
            login.handle.kill();
            return Err(failure(&login.printed()).into());
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let port = callback_port(&url);
    let Some(tunneled) = port.and_then(|p| login.tunnel(p)) else {
        login.handle.kill();
        return Err(CmdError::codex_port_taken(port.unwrap_or(0)));
    };
    login.keep(KEY, Some(tunneled));
    Ok(CodexCloudLogin {
        signed_in: false,
        url: Some(url),
    })
}

/// Wakes the cloud computer and starts signing in there. Answers the link to open here.
#[tauri::command]
pub async fn codex_cloud_login_start() -> Result<CodexCloudLogin, CmdError> {
    blocking(start).await
}

#[tauri::command]
pub async fn codex_cloud_login_wait() -> Result<RemoteLoginEnd, CmdError> {
    blocking(|| Ok(wait_login(KEY, failure))).await
}

#[tauri::command(async)]
pub fn codex_cloud_login_cancel() {
    cancel_login(KEY);
}

/// Signs Codex out there, and only there.
#[tauri::command]
pub async fn codex_cloud_logout() -> Result<(), CmdError> {
    blocking(|| {
        crate::remote::wake(CLOUD_HOST).map_err(String::from)?;
        run(CLOUD_HOST, "codex logout 2>&1", false, TIMEOUT_MS)?;
        if status()? {
            return Err("Codex is still signed in there.".to_string().into());
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    // What Codex 0.179.0 printed in the cloud's image.
    const PRINTED: &str = "Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=a\n\nOn a remote or headless machine? Use `codex login --device-auth` instead.\n";

    #[test]
    fn finds_the_link_and_the_port_to_tunnel() {
        let link = login_link(PRINTED).unwrap();
        assert!(link.ends_with("state=a"));
        assert_eq!(callback_port(link), Some(1455));
    }

    #[test]
    fn opens_nothing_but_openais_page() {
        for bad in [
            "https://auth.openai.com.evil.io/oauth/authorize?x",
            "https://evil.io/https://auth.openai.com/oauth/authorize?x",
            "http://auth.openai.com/oauth/authorize?x",
        ] {
            assert_eq!(login_link(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_a_chatgpt_sign_in_counts() {
        assert!(signed_in(Some(0), "Logged in using ChatGPT\n"));
        assert!(!signed_in(Some(0), "Logged in using an API key - sk-***"));
        assert!(!signed_in(Some(1), "Not logged in\n"));
        assert!(!signed_in(None, "Logged in using ChatGPT"));
    }

    #[test]
    fn a_failure_is_told_without_the_instructions() {
        assert_eq!(failure(PRINTED), "");
        assert_eq!(
            failure(&format!("{PRINTED}Error logging in: access denied\n")),
            "Error logging in: access denied"
        );
    }
}
