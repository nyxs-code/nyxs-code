//! The models the editor runs on this computer, and the ONNX Runtime WebAssembly build that runs them.
//! Nothing is installed with the app: each file is downloaded once into `~/.nyxs/<folder>/<version>/`
//! and checked against its size and SHA-256. The runtime is shared: a copy the local voice or another
//! model already downloaded is used instead of a new one.

use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use sha2::{Digest, Sha256};

/// One file of a model: where it comes from, pinned to a revision, and what it must be.
pub struct ModelFile {
    /// Its name in the model's folder.
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
}

/// A model: its folder under `~/.nyxs/` and its files. `version` is the folder inside, so it changes
/// when a file does.
pub struct Model {
    pub folder: &'static str,
    pub version: &'static str,
    /// What the messages call it: "the voice cleaner".
    pub label: &'static str,
    pub files: &'static [ModelFile],
}

/// A model ready to run.
#[derive(Debug, Clone)]
pub struct Ready {
    pub dir: PathBuf,
    /// The folder with `ort.node.min.mjs` and its WebAssembly.
    pub ort: PathBuf,
}

const ORT_FOLDER: &str = "onnxruntime";
const ORT_VERSION: &str = "1.31.1";
const ORT: &[ModelFile] = &[
    ModelFile {
        name: "ort.node.min.mjs",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.node.min.mjs",
        sha256: "9bdb8aaab1d0deabe6f38572ad4d6f8b793bad8a5e184f8aa4fcc0d8cace7810",
        size: 29_181,
    },
    ModelFile {
        name: "ort-wasm-simd-threaded.mjs",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.mjs",
        sha256: "30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3",
        size: 24_738,
    },
    ModelFile {
        name: "ort-wasm-simd-threaded.wasm",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm",
        sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
        size: 14_848_852,
    },
];
/// `ort.node.min.mjs` imports this package: unpacked beside the runtime's folder.
const ORT_COMMON: ModelFile = ModelFile {
    name: "onnxruntime-common.tgz",
    url: "https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-1.31.1.tgz",
    sha256: "967acac0c2a22122461e526aeda07305da7289d94f276920d8a6919483f07bfc",
    size: 72_322,
};
/// Where other parts of the app keep the same runtime, one folder per version with an `ort/` inside.
const ORT_ELSEWHERE: [&str; 2] = ["voice-engine", "reframe"];

/// `~/.nyxs`, or the folder the tests give.
fn root() -> Result<PathBuf, String> {
    if let Some(p) = std::env::var_os("NYXS_MODELS_ROOT").filter(|p| !p.is_empty()) {
        return Ok(PathBuf::from(p));
    }
    crate::project_paths::home_dir()
        .map(|h| h.join(".nyxs"))
        .ok_or_else(|| "Couldn't find the home folder for the downloaded models.".to_string())
}

fn is_there(dir: &Path, f: &ModelFile) -> bool {
    fs::metadata(dir.join(f.name)).is_ok_and(|m| m.is_file() && m.len() == f.size)
}

fn common_of(ort: &Path) -> PathBuf {
    ort.parent()
        .unwrap_or(ort)
        .join("node_modules")
        .join("onnxruntime-common")
}

/// Whether an `ort/` folder has the whole runtime, with the package it imports beside it.
fn whole_ort(ort: &Path) -> bool {
    ORT.iter().all(|f| is_there(ort, f)) && common_of(ort).join("package.json").is_file()
}

fn ort_elsewhere(root: &Path) -> Option<PathBuf> {
    ORT_ELSEWHERE.iter().find_map(|folder| {
        fs::read_dir(root.join(folder))
            .ok()?
            .flatten()
            .map(|e| e.path().join("ort"))
            .find(|ort| whole_ort(ort))
    })
}

/// One file to fetch, and where its package is unpacked instead of being kept.
struct Fetch<'a> {
    file: &'a ModelFile,
    dir: PathBuf,
    unpack: Option<PathBuf>,
}

/// What is missing to run `model`, and where it will be.
fn missing<'a>(root: &Path, model: &'a Model) -> (Vec<Fetch<'a>>, Ready) {
    let dir = root.join(model.folder).join(model.version);
    let ort =
        ort_elsewhere(root).unwrap_or_else(|| root.join(ORT_FOLDER).join(ORT_VERSION).join("ort"));
    let wanted = |files: &'a [ModelFile], dir: &Path| -> Vec<Fetch<'a>> {
        files
            .iter()
            .filter(|f| !is_there(dir, f))
            .map(|file| Fetch {
                file,
                dir: dir.to_path_buf(),
                unpack: None,
            })
            .collect()
    };
    let mut list = wanted(model.files, &dir);
    list.extend(wanted(ORT, &ort));
    let common = common_of(&ort);
    if !common.join("package.json").is_file() {
        list.push(Fetch {
            file: &ORT_COMMON,
            dir: ort.parent().unwrap_or(&ort).to_path_buf(),
            unpack: Some(common),
        });
    }
    (list, Ready { dir, ort })
}

/// The megabytes still to download before `model` runs; 0 once it can.
pub fn to_download(model: &Model) -> u64 {
    root().map_or(0, |r| {
        let bytes: u64 = missing(&r, model).0.iter().map(|f| f.file.size).sum();
        bytes.div_ceil(1_000_000)
    })
}

/// The model, downloading what is missing. `report` gets how far it is, from 0 to 1, and isn't called
/// when everything is there. One download at a time in the whole app: a second caller waits and then
/// finds the files.
pub fn ensure(
    model: &Model,
    cancelled: &AtomicBool,
    report: &dyn Fn(f64),
) -> Result<Ready, String> {
    static ONE: OnceLock<Mutex<()>> = OnceLock::new();
    let root = root()?;
    let _one = ONE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let (list, ready) = missing(&root, model);
    if list.is_empty() {
        return Ok(ready);
    }
    let total: u64 = list.iter().map(|f| f.file.size).sum();
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(20 * 60))
        .build()
        .map_err(|e| format!("Couldn't start the download: {e}"))?;
    let mut before = 0u64;
    report(0.0);
    for f in &list {
        let to = f.dir.join(f.file.name);
        download(&client, model.label, f.file, &to, cancelled, &|done| {
            report((before + done) as f64 / total as f64)
        })?;
        if let Some(into) = &f.unpack {
            let unpacked = unpack(&to, into);
            let _ = fs::remove_file(&to);
            unpacked?;
        }
        before += f.file.size;
    }
    Ok(ready)
}

/// The npm package's tarball into its folder: `package/...` becomes `to/...`.
fn unpack(tgz: &Path, to: &Path) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("Couldn't unpack {}: {e}", tgz.display());
    let staged = to.with_extension("partial");
    let _ = fs::remove_dir_all(&staged);
    fs::create_dir_all(&staged).map_err(fail)?;
    let file = fs::File::open(tgz).map_err(fail)?;
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(file));
    for entry in tar.entries().map_err(fail)? {
        let mut entry = entry.map_err(fail)?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry.path().map_err(fail)?.into_owned();
        let Ok(rel) = path.strip_prefix("package") else {
            continue;
        };
        if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
            continue;
        }
        let target = staged.join(rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(fail)?;
        }
        entry.unpack(&target).map_err(fail)?;
    }
    let _ = fs::remove_dir_all(to);
    fs::rename(&staged, to).map_err(fail)
}

fn download(
    client: &reqwest::blocking::Client,
    label: &str,
    file: &ModelFile,
    to: &Path,
    cancelled: &AtomicBool,
    progress: &dyn Fn(u64),
) -> Result<(), String> {
    let offline = |e: &dyn std::fmt::Display| {
        format!(
            "Couldn't download {label} ({}): {e}. Check the internet connection and try again: it's only needed the first time.",
            file.name
        )
    };
    let mut res = client.get(file.url).send().map_err(|e| offline(&e))?;
    if !res.status().is_success() {
        return Err(offline(&format!("HTTP {}", res.status())));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Couldn't create {}: {e}", parent.display()))?;
    }
    let part = to.with_extension("part");
    if let Err(e) = receive(&mut res, file, &part, cancelled, progress) {
        let _ = fs::remove_file(&part);
        return Err(match e {
            Stopped::Cancelled => "Cancelled.".to_string(),
            Stopped::Offline(e) => offline(&e),
            Stopped::Disk(e) => format!("Couldn't write {}: {e}", part.display()),
            Stopped::Unexpected(got) => format!(
                "What was downloaded for {label} isn't the expected file ({got}). Try again later."
            ),
        });
    }
    fs::rename(&part, to).map_err(|e| format!("Couldn't keep {}: {e}", file.name))
}

#[derive(Debug)]
enum Stopped {
    Cancelled,
    Offline(std::io::Error),
    Disk(std::io::Error),
    /// Another size or another content.
    Unexpected(String),
}

/// Writes what arrives to `part`, and checks it is the file it should be.
fn receive(
    from: &mut dyn Read,
    file: &ModelFile,
    part: &Path,
    cancelled: &AtomicBool,
    progress: &dyn Fn(u64),
) -> Result<(), Stopped> {
    let mut out = fs::File::create(part).map_err(Stopped::Disk)?;
    let mut hasher = Sha256::new();
    let mut done = 0u64;
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        if cancelled.load(Ordering::SeqCst) {
            return Err(Stopped::Cancelled);
        }
        let n = from.read(&mut buf).map_err(Stopped::Offline)?;
        if n == 0 {
            break;
        }
        done += n as u64;
        if done > file.size {
            return Err(Stopped::Unexpected(format!("over {} bytes", file.size)));
        }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n]).map_err(Stopped::Disk)?;
        progress(done);
    }
    out.flush().map_err(Stopped::Disk)?;
    let got = format!("{:x}", hasher.finalize());
    if done != file.size || got != file.sha256 {
        return Err(Stopped::Unexpected(format!("{done} bytes, sha256 {got}")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn temp() -> Temp {
        let dir = std::env::temp_dir().join(super::super::media::new_id("nyxs-models"));
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }

    const HELLO: ModelFile = ModelFile {
        name: "hello.bin",
        url: "",
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        size: 5,
    };
    const MODEL: Model = Model {
        folder: "toy",
        version: "1",
        label: "a toy",
        files: &[HELLO],
    };

    fn put_ort(ort: &Path) {
        fs::create_dir_all(ort).unwrap();
        for f in ORT {
            let file = fs::File::create(ort.join(f.name)).unwrap();
            file.set_len(f.size).unwrap();
        }
        let common = common_of(ort);
        fs::create_dir_all(&common).unwrap();
        fs::write(common.join("package.json"), "{}").unwrap();
    }

    #[test]
    fn keeps_only_the_expected_file() {
        let tmp = temp();
        let part = tmp.0.join("x.part");
        let go = AtomicBool::new(false);
        let seen = std::cell::Cell::new(0);
        let get = |mut text: &[u8], stop: &AtomicBool| {
            receive(&mut text, &HELLO, &part, stop, &|n| seen.set(n))
        };
        assert!(get(b"hello", &go).is_ok());
        assert_eq!(seen.get(), 5);
        assert_eq!(fs::read(&part).unwrap(), b"hello");
        assert!(matches!(get(b"hellO", &go), Err(Stopped::Unexpected(_))));
        assert!(matches!(get(b"hell", &go), Err(Stopped::Unexpected(_))));
        assert!(matches!(get(b"hello!", &go), Err(Stopped::Unexpected(_))));
        let stop = AtomicBool::new(true);
        assert!(matches!(get(b"hello", &stop), Err(Stopped::Cancelled)));
    }

    #[test]
    fn uses_the_runtime_another_part_downloaded() {
        let tmp = temp();
        let (list, ready) = missing(&tmp.0, &MODEL);
        // The model, the runtime's files and the package it imports.
        assert_eq!(list.len(), 1 + ORT.len() + 1);
        assert!(ready.ort.starts_with(tmp.0.join(ORT_FOLDER)));

        // Half a runtime is no runtime.
        let voice = tmp.0.join("voice-engine").join("kokoro").join("ort");
        fs::create_dir_all(&voice).unwrap();
        fs::write(voice.join(ORT[0].name), "x").unwrap();
        assert_eq!(missing(&tmp.0, &MODEL).0.len(), 1 + ORT.len() + 1);

        put_ort(&voice);
        let (list, ready) = missing(&tmp.0, &MODEL);
        assert_eq!(list.len(), 1);
        assert_eq!(ready.ort, voice);

        fs::create_dir_all(&ready.dir).unwrap();
        fs::write(ready.dir.join(HELLO.name), "hello").unwrap();
        assert!(missing(&tmp.0, &MODEL).0.is_empty());
    }
}
