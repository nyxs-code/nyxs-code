use super::secret_vault::{Chunked, SecretBackend, Vault};
use super::vfs;
use super::*;

fn settings_path(source: &str, workspace: Option<&str>) -> Result<String, String> {
    let project_dir = |ws: Option<&str>| -> Result<String, String> {
        let ws = ws
            .filter(|w| !w.is_empty())
            .ok_or_else(|| "A workspace is required for these settings".to_string())?;
        Ok(vfs::join(ws, ".nyxs"))
    };
    match source {
        "user" => Ok(app_home()?
            .join("settings.json")
            .to_string_lossy()
            .to_string()),
        "project" => Ok(vfs::join(&project_dir(workspace)?, "settings.json")),
        "local" => Ok(vfs::join(&project_dir(workspace)?, "settings.local.json")),
        other => Err(format!("Unknown settings source: {other}")),
    }
}

/// The user's home folder as the backend uses it (`USERPROFILE`/`HOME`), for the frontend's paths
/// under the app's own folder there. Tauri's own `homeDir()` asks Windows for the profile folder and ignores those
/// variables, so a test run (`NYXS_DATA_DIR`) reached the user's real plugins with it.
#[tauri::command]
pub fn nyxs_home_dir() -> Result<String, String> {
    Ok(home_dir()?.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn nyxs_read_settings(source: String, workspace: Option<String>) -> Result<String, String> {
    let path = settings_path(&source, workspace.as_deref())?;
    // Only a missing file reads as empty: a locked or unreadable one returned as "" would be
    // saved over by the next write, losing the user's settings.
    match vfs::read_to_string(&path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("Couldn't read {path}: {e}")),
    }
}

#[tauri::command(async)]
pub fn nyxs_write_settings(
    source: String,
    workspace: Option<String>,
    json: String,
) -> Result<(), String> {
    let path = settings_path(&source, workspace.as_deref())?;
    if !crate::remote::is_remote(&path) {
        if let Some(parent) = Path::new(&path).parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Couldn't create the settings folder: {e}"))?;
        }
    }
    vfs::write_atomic(&path, json.as_bytes())
        .map_err(|e| format!("Couldn't save the settings: {e}"))
}

struct Keyring {
    service: String,
}

impl Keyring {
    fn new(app: &AppHandle) -> Self {
        Keyring {
            service: app.config().identifier.clone(),
        }
    }

    fn entry(&self, account: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, account)
            .map_err(|e| format!("Couldn't open the secure store: {e}"))
    }

    /// The same secret under the identifier the app had up to 0.8.48 (`crate::identifier`),
    /// for the published app only: a test or dev build with an identifier of its own never
    /// takes the user's secrets.
    fn legacy_entry(&self, account: &str) -> Option<keyring::Entry> {
        if self.service != crate::identifier::IDENTIFIER {
            return None;
        }
        keyring::Entry::new(crate::identifier::LEGACY_IDENTIFIER, account).ok()
    }

    /// Nyxs Video's first look at a secret takes a copy of Nyxs Code's, which keeps its own: the
    /// first time Nyxs Video opens, the user is already signed in and has their providers. Only
    /// that once, whether there was one or not (`FirstLooks`): a session closed or a key removed in
    /// Nyxs Video doesn't come back, nor does one added to Nyxs Code later.
    fn copy_from_code(&self, account: &str) -> Result<Option<String>, String> {
        let Some(looks) = FirstLooks::of(&self.service) else {
            return Ok(None);
        };
        looks.first(account, || {
            let code = crate::app_kind::code_identifier(&self.service);
            // Read and nothing else: moving an old one to its new name is Nyxs Code's to do.
            let services = [code, crate::identifier::LEGACY_IDENTIFIER];
            let known = if code == crate::identifier::IDENTIFIER {
                &services[..]
            } else {
                &services[..1]
            };
            let found = known.iter().find_map(|service| {
                keyring::Entry::new(service, account)
                    .ok()?
                    .get_password()
                    .ok()
            });
            if let Some(secret) = &found {
                self.entry(account)?
                    .set_password(secret)
                    .map_err(|e| format!("Couldn't save the secret: {e}"))?;
            }
            Ok(found)
        })
    }

    /// A secret saved before the identifier changed moves to the new one the first time it's
    /// read; the keychain can't list its items, so they can't all move at start-up.
    fn adopt_legacy(&self, account: &str) -> Result<Option<String>, String> {
        let Some(old) = self.legacy_entry(account) else {
            return Ok(None);
        };
        let Ok(secret) = old.get_password() else {
            return Ok(None);
        };
        self.set(account, &secret)?;
        let _ = old.delete_credential();
        log::info!("identifier: moved the secret {account} to the new keychain service");
        Ok(Some(secret))
    }
}

impl SecretBackend for Keyring {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        match self.entry(account)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) if crate::app_kind::is_video() => {
                self.copy_from_code(account)
            }
            Err(keyring::Error::NoEntry) => self.adopt_legacy(account),
            Err(e) => Err(format!("Couldn't read the secret: {e}")),
        }
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        if let Some(looks) = FirstLooks::of(&self.service) {
            looks.done(account)?;
        }
        self.entry(account)?
            .set_password(secret)
            .map_err(|e| format!("Couldn't save the secret: {e}"))
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        // Before the delete: without the note, the next read would bring Nyxs Code's in.
        if let Some(looks) = FirstLooks::of(&self.service) {
            looks.done(account)?;
        }
        // A secret never read since the identifier changed is still under the old one, and
        // the next read would bring it back.
        if let Some(old) = self.legacy_entry(account) {
            let _ = old.delete_credential();
        }
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Couldn't delete the secret: {e}")),
        }
    }
}

/// The secrets Nyxs Video already looked for among Nyxs Code's, by name, in its own folder.
struct FirstLooks {
    file: PathBuf,
}

impl FirstLooks {
    /// None in Nyxs Code, which has nowhere to copy from.
    fn of(service: &str) -> Option<Self> {
        if !crate::app_kind::is_video() || crate::app_kind::code_identifier(service) == service {
            return None;
        }
        Some(FirstLooks {
            file: crate::app_kind::home()?.join("copied-secrets.json"),
        })
    }

    fn lock() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: Mutex<()> = Mutex::new(());
        LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Only a missing file is an empty list. One that can't be read says nothing about which
    /// secrets the user removed: nothing is copied then.
    fn read(&self) -> Result<std::collections::BTreeSet<String>, String> {
        let fail = |e: String| format!("Couldn't read {}: {e}", self.file.display());
        match fs::read(&self.file) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| fail(e.to_string())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(e) => Err(fail(e.to_string())),
        }
    }

    fn note(&self, account: &str) -> Result<(), String> {
        let mut seen = self.read()?;
        if !seen.insert(account.to_string()) {
            return Ok(());
        }
        let json = serde_json::to_vec(&seen).map_err(|e| e.to_string())?;
        super::cli_accounts::write_private(&self.file, &json)
    }

    /// Notes that this app has its own answer for `account`.
    fn done(&self, account: &str) -> Result<(), String> {
        let _lock = Self::lock();
        self.note(account)
    }

    /// Runs `copy` the first time `account` is asked for, and never again.
    fn first(
        &self,
        account: &str,
        copy: impl FnOnce() -> Result<Option<String>, String>,
    ) -> Result<Option<String>, String> {
        let _lock = Self::lock();
        match self.read() {
            Ok(seen) if seen.contains(account) => return Ok(None),
            Ok(_) => {}
            Err(e) => {
                log::warn!("secrets: {e}; nothing is copied from Nyxs Code");
                return Ok(None);
            }
        }
        // Noted first: a copy that fails is asked of the user again, which is better than one the
        // user removed coming back.
        self.note(account)?;
        copy()
    }
}

const ONE_KEYCHAIN_ITEM: bool = cfg!(target_os = "macos");

fn with_vault<T>(
    backend: &Keyring,
    f: impl FnOnce(&mut Vault, &Keyring) -> Result<T, String>,
) -> Result<T, String> {
    static VAULT: OnceLock<Mutex<Vault>> = OnceLock::new();
    let mut vault = VAULT
        .get_or_init(|| Mutex::new(Vault::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    f(&mut vault, backend)
}

pub(crate) fn secret_get(app: &AppHandle, account: &str) -> Result<Option<String>, String> {
    if let Some(found) = crate::test_data_dir::secret_get(account) {
        return found;
    }
    if let Some(found) = crate::headless::job_secret_get(account) {
        return found;
    }
    let backend = Keyring::new(app);
    if ONE_KEYCHAIN_ITEM {
        return with_vault(&backend, |v, b| v.get(b, account));
    }
    Chunked(&backend).get(account)
}

pub(crate) fn secret_set(app: &AppHandle, account: &str, secret: &str) -> Result<(), String> {
    if let Some(done) = crate::test_data_dir::secret_set(account, secret) {
        return done;
    }
    if let Some(done) = crate::headless::job_secret_set(account, secret) {
        return done;
    }
    let backend = Keyring::new(app);
    if ONE_KEYCHAIN_ITEM {
        return with_vault(&backend, |v, b| v.set(b, account, secret));
    }
    Chunked(&backend).set(account, secret)
}

pub(crate) fn secret_delete(app: &AppHandle, account: &str) -> Result<(), String> {
    if let Some(done) = crate::test_data_dir::secret_delete(account) {
        return done;
    }
    if let Some(done) = crate::headless::job_secret_delete(account) {
        return done;
    }
    let backend = Keyring::new(app);
    if ONE_KEYCHAIN_ITEM {
        return with_vault(&backend, |v, b| v.delete(b, account));
    }
    Chunked(&backend).delete(account)
}

/// A connector's tokens and keys are used in Rust and never given to the interface, so its
/// commands can't read or replace them (`crate::connectors`). Nor can they this computer's private
/// key for the cloud (`crate::cloud_device`), nor the tokens it shares there (`crate::cloud_keys`).
fn interface_may_use(account: &str) -> Result<(), String> {
    if crate::connectors::is_reserved(account) {
        return Err(format!("{account} is only used by Nyxs' connectors"));
    }
    if crate::cloud_device::is_reserved(account) || crate::cloud_keys::is_reserved(account) {
        return Err(format!("{account} never leaves the backend"));
    }
    Ok(())
}

#[tauri::command(async)]
pub fn nyxs_secret_get(app: AppHandle, account: String) -> Result<Option<String>, String> {
    interface_may_use(&account)?;
    secret_get(&app, &account)
}

/// Reads several secrets in one command, in the order asked. The interface asked for each provider
/// key on its own at start-up (some 30 requests); one answer is all it needs. A secret it may not
/// read, or one that fails, comes back as `None`, as `getSecret` treats a failed read.
#[tauri::command(async)]
pub fn nyxs_secret_get_many(app: AppHandle, accounts: Vec<String>) -> Vec<Option<String>> {
    get_many(&accounts, |account| secret_get(&app, account))
}

fn get_many(
    accounts: &[String],
    get: impl Fn(&str) -> Result<Option<String>, String>,
) -> Vec<Option<String>> {
    accounts
        .iter()
        .map(|account| {
            interface_may_use(account).ok()?;
            get(account).unwrap_or_else(|e| {
                log::warn!("secrets: couldn't read {account}: {e}");
                None
            })
        })
        .collect()
}

#[tauri::command(async)]
pub fn nyxs_secret_set(app: AppHandle, account: String, secret: String) -> Result<(), String> {
    interface_may_use(&account)?;
    secret_set(&app, &account, &secret)
}

#[tauri::command(async)]
pub fn nyxs_secret_delete(app: AppHandle, account: String) -> Result<(), String> {
    interface_may_use(&account)?;
    secret_delete(&app, &account)
}

#[cfg(test)]
mod tests {
    use super::{get_many, FirstLooks};

    #[test]
    fn a_secret_is_copied_once_and_one_removed_never_comes_back() {
        let dir = std::env::temp_dir().join(format!("nyxs-first-looks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let looks = || FirstLooks {
            file: dir.join("copied-secrets.json"),
        };
        let from_code = || Ok(Some("sk-1".to_string()));
        let first = looks().first("provider:7:openai", from_code);
        let second = looks().first("provider:7:openai", from_code);
        // One that wasn't there: adding it to Nyxs Code later doesn't bring it in.
        let missing = looks().first("provider:7:groq", || Ok(None));
        let later = looks().first("provider:7:groq", from_code);
        // Signed out before it was ever read.
        looks().done("auth:session").unwrap();
        let signed_out = looks().first("auth:session", from_code);
        std::fs::write(dir.join("copied-secrets.json"), "{half").unwrap();
        let unreadable = looks().first("provider:7:other", from_code);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(first, Ok(Some("sk-1".into())));
        for none in [second, missing, later, signed_out, unreadable] {
            assert_eq!(none, Ok(None));
        }
    }

    #[test]
    fn get_many_answers_in_order_and_hides_what_the_interface_may_not_read() {
        let accounts: Vec<String> = [
            "provider:7:openai",
            "provider:7:anthropic",
            "bad",
            "mcp-oauth:gmail",
            "cloud-device:7",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let got = get_many(&accounts, |account| match account {
            "provider:7:openai" => Ok(Some("sk-1".into())),
            "bad" => Err("locked".into()),
            "mcp-oauth:gmail" => Ok(Some("token".into())),
            "cloud-device:7" => Ok(Some("private".into())),
            _ => Ok(None),
        });
        assert_eq!(got[0].as_deref(), Some("sk-1"));
        assert_eq!(got[1], None);
        assert_eq!(got[2], None, "a failed read is None, not an error for all");
        assert_eq!(
            got[3], None,
            "a connector's token never reaches the interface"
        );
        assert_eq!(got[4], None, "nor does this computer's private key");
        assert_eq!(got.len(), 5);
    }
}
