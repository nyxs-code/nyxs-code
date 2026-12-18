//! This computer's key pair for the Nyxs cloud (docs/nube-spec.md, "El equipo y su permiso"). The
//! server encrypts to it the pass that lets this computer act for the account and the provider keys
//! the account shares, so a stolen session alone gets neither.
//!
//! The private key stays in the keychain and in this process: the interface can ask for the public
//! one and for something to be opened, and its own secret commands refuse the entry (`is_reserved`).
//!
//! What arrives is base64 of HPKE (RFC 9180) in base mode with DHKEM(X25519, HKDF-SHA256),
//! HKDF-SHA256 and AES-256-GCM: the 32-byte encapsulated key, then the ciphertext.

use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use hpke::{
    aead::AesGcm256, kdf::HkdfSha256, kem::X25519HkdfSha256, Deserializable, Kem, OpModeR,
    Serializable,
};
use tauri::AppHandle;

const PREFIX: &str = "cloud-device:";
const ENCAPPED_LEN: usize = 32;

type PrivateKey = <X25519HkdfSha256 as Kem>::PrivateKey;

/// Two calls at once must not make a pair each: one would register a key the other replaced.
static CREATING: Mutex<()> = Mutex::new(());

/// The keychain entries the interface's secret commands may not touch.
pub fn is_reserved(account: &str) -> bool {
    account.starts_with(PREFIX)
}

/// What the server sealed. Each has its own `info`, so one can't be passed off as the other.
#[derive(serde::Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum What {
    Grant,
    Secrets,
}

impl What {
    fn info(self) -> &'static [u8] {
        match self {
            What::Grant => b"nyxs-cloud/v1/grant",
            What::Secrets => b"nyxs-cloud/v1/secrets",
        }
    }
}

fn entry(account: &str) -> Result<String, String> {
    if account.is_empty() || !account.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("Not an account's id".into());
    }
    Ok(format!("{PREFIX}{account}"))
}

fn private_key(stored: &str) -> Option<PrivateKey> {
    PrivateKey::from_bytes(&STANDARD.decode(stored.trim()).ok()?).ok()
}

fn public_of(key: &PrivateKey) -> String {
    STANDARD.encode(X25519HkdfSha256::sk_to_pk(key).to_bytes())
}

fn new_pair(set: impl FnOnce(&str) -> Result<(), String>) -> Result<String, String> {
    let (private, public) = X25519HkdfSha256::gen_keypair();
    set(&STANDARD.encode(private.to_bytes()))?;
    Ok(STANDARD.encode(public.to_bytes()))
}

/// The public key of the pair, made the first time. A keychain that doesn't answer is an error and
/// not a missing pair: a new one would be another computer for the account, waiting for approval.
fn public_key(
    get: impl FnOnce() -> Result<Option<String>, String>,
    set: impl FnOnce(&str) -> Result<(), String>,
) -> Result<String, String> {
    match get()?.as_deref().and_then(private_key) {
        Some(key) => Ok(public_of(&key)),
        None => new_pair(set),
    }
}

fn open(stored: &str, device: &str, what: What, sealed: &str) -> Result<String, String> {
    let failed = || "Couldn't open what the cloud sent to this computer".to_string();
    let key = private_key(stored).ok_or_else(failed)?;
    let raw = STANDARD.decode(sealed).map_err(|_| failed())?;
    let (encapped, text) = raw.split_at_checked(ENCAPPED_LEN).ok_or_else(failed)?;
    let encapped =
        <X25519HkdfSha256 as Kem>::EncappedKey::from_bytes(encapped).map_err(|_| failed())?;
    let plain = hpke::single_shot_open::<AesGcm256, HkdfSha256, X25519HkdfSha256>(
        &OpModeR::Base,
        &key,
        &encapped,
        what.info(),
        text,
        device.to_ascii_lowercase().as_bytes(),
    )
    .map_err(|_| failed())?;
    String::from_utf8(plain).map_err(|_| failed())
}

/// This computer's public key for the account, in base64.
#[tauri::command(async)]
pub fn cloud_device_key(app: AppHandle, account: String) -> Result<String, String> {
    let entry = entry(&account)?;
    let _one = CREATING.lock().unwrap_or_else(|e| e.into_inner());
    public_key(
        || crate::agent::secret_get(&app, &entry),
        |key| crate::agent::secret_set(&app, &entry, key),
    )
}

/// Another pair in its place, for a computer that was removed and the user adds again: the server
/// never approves a removed key.
#[tauri::command(async)]
pub fn cloud_device_renew_key(app: AppHandle, account: String) -> Result<String, String> {
    let entry = entry(&account)?;
    let _one = CREATING.lock().unwrap_or_else(|e| e.into_inner());
    new_pair(|key| crate::agent::secret_set(&app, &entry, key))
}

/// Opens what the server sealed for this computer, `device` being the id it has there. The tokens
/// the interface never reads come as a digest.
#[tauri::command(async)]
pub fn cloud_device_open(
    app: AppHandle,
    account: String,
    device: String,
    what: What,
    sealed: String,
) -> Result<String, String> {
    let text = open_for(&app, &account, &device, what, &sealed)?;
    match what {
        What::Grant => Ok(text),
        What::Secrets => crate::cloud_keys::without_tokens(&text),
    }
}

fn open_for(
    app: &AppHandle,
    account: &str,
    device: &str,
    what: What,
    sealed: &str,
) -> Result<String, String> {
    let stored = crate::agent::secret_get(app, &entry(account)?)?
        .ok_or("This computer has no key for the cloud")?;
    open(&stored, device, what, sealed)
}

/// The keys the account shares, whole: only for the backend.
pub fn open_secrets(
    app: &AppHandle,
    account: &str,
    device: &str,
    sealed: &str,
) -> Result<String, String> {
    open_for(app, account, device, What::Secrets, sealed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    include!("cloud_device_vectors.rs");

    #[test]
    fn opens_what_the_server_seals() {
        for v in VECTORS {
            assert_eq!(public_of(&private_key(v.private).unwrap()), v.public);
            assert_eq!(
                open(v.private, v.device, v.what, v.sealed).unwrap(),
                v.plain
            );
        }
    }

    #[test]
    fn an_id_in_capitals_is_the_same_device() {
        let v = &VECTORS[0];
        let id = v.device.to_ascii_uppercase();
        assert_eq!(open(v.private, &id, v.what, v.sealed).unwrap(), v.plain);
    }

    #[test]
    fn refuses_another_key_device_or_purpose_and_anything_damaged() {
        let v = &VECTORS[0];
        assert_eq!(v.what, What::Grant);
        let other = RefCell::new(String::new());
        new_pair(|k| {
            *other.borrow_mut() = k.to_string();
            Ok(())
        })
        .unwrap();
        assert!(open(&other.borrow(), v.device, v.what, v.sealed).is_err());
        assert!(open(v.private, VECTORS[1].device, v.what, v.sealed).is_err());
        assert!(open(v.private, v.device, What::Secrets, v.sealed).is_err());
        let mut raw = STANDARD.decode(v.sealed).unwrap();
        *raw.last_mut().unwrap() ^= 1;
        assert!(open(v.private, v.device, v.what, &STANDARD.encode(&raw)).is_err());
        for bad in ["", "AAAA", "not base64!"] {
            assert!(open(v.private, v.device, v.what, bad).is_err());
        }
        assert!(open("", v.device, v.what, v.sealed).is_err());
    }

    #[test]
    fn the_pair_is_made_once() {
        let kept = RefCell::new(None::<String>);
        let get = || Ok(kept.borrow().clone());
        let set = |k: &str| {
            *kept.borrow_mut() = Some(k.to_string());
            Ok(())
        };
        let first = public_key(get, set).unwrap();
        assert_eq!(STANDARD.decode(&first).unwrap().len(), 32);
        assert_eq!(public_key(get, set).unwrap(), first);
        assert_ne!(new_pair(set).unwrap(), first);
    }

    #[test]
    fn a_keychain_that_fails_makes_no_new_pair() {
        let made = RefCell::new(false);
        let set = |_: &str| {
            *made.borrow_mut() = true;
            Ok(())
        };
        assert!(public_key(|| Err("locked".into()), set).is_err());
        assert!(!*made.borrow());
        assert!(public_key(|| Ok(None), |_| Err("full".into())).is_err());
    }

    #[test]
    fn its_entry_is_out_of_the_interfaces_reach() {
        assert!(is_reserved(&entry("42").unwrap()));
        assert!(!is_reserved("provider:42:openai"));
        assert!(entry("").is_err());
        assert!(entry("4:2").is_err());
    }
}
