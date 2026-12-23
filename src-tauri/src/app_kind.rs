//! Which of the two apps this process is. Nyxs Code and Nyxs Video are one program: `--video`
//! starts the second. They share the installer and this code, and nothing while they run: each has
//! its own process, identifier, account, settings, sessions and folders.
//!
//! Every folder in the user's home that Nyxs writes to is named here, and nowhere else.

use std::path::PathBuf;
use std::sync::OnceLock;

/// The argument that starts Nyxs Video.
pub const VIDEO_ARG: &str = "--video";

/// What Nyxs Video's identifier adds to Nyxs Code's.
const VIDEO_SUFFIX: &str = ".video";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppKind {
    Code,
    Video,
}

impl AppKind {
    pub fn other(self) -> Self {
        match self {
            AppKind::Code => AppKind::Video,
            AppKind::Video => AppKind::Code,
        }
    }

    /// What the system shows it as. A name, the same in every language.
    pub fn name(self) -> &'static str {
        match self {
            AppKind::Code => "Nyxs",
            AppKind::Video => "Nyxs Video",
        }
    }

    /// Short, for file names.
    pub fn key(self) -> &'static str {
        match self {
            AppKind::Code => "code",
            AppKind::Video => "video",
        }
    }

    /// Its folder in the user's home, on this computer and on a remote one.
    pub fn dir_name(self) -> &'static str {
        match self {
            AppKind::Code => ".nyxs",
            AppKind::Video => ".nyxs-video",
        }
    }

    /// The arguments that start it.
    pub fn args(self) -> &'static [&'static str] {
        match self {
            AppKind::Code => &[],
            AppKind::Video => &[VIDEO_ARG],
        }
    }
}

/// Whether this command line asks for Nyxs Video (the program's own path comes first).
fn wants_video<S: AsRef<str>>(args: &[S]) -> bool {
    args.iter().skip(1).any(|a| a.as_ref() == VIDEO_ARG)
}

/// The app this process is. The helpers Nyxs starts itself with (`--nyxs-command-check`) answer
/// for the app that started them, which passes them `--video`. A headless run is always Nyxs Code.
pub fn current() -> AppKind {
    static KIND: OnceLock<AppKind> = OnceLock::new();
    *KIND.get_or_init(|| {
        let args: Vec<String> = std::env::args_os()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        if crate::headless::is_headless() {
            AppKind::Code
        } else if wants_video(&args) {
            AppKind::Video
        } else {
            crate::chosen_apps::default_app(&args)
        }
    })
}

pub fn is_video() -> bool {
    current() == AppKind::Video
}

/// Nyxs Video's identifier, from the one the program was built with (Nyxs Code's).
pub fn video_identifier(code: &str) -> String {
    format!("{code}{VIDEO_SUFFIX}")
}

/// Nyxs Code's identifier, from either app's.
pub fn code_identifier(identifier: &str) -> &str {
    identifier.strip_suffix(VIDEO_SUFFIX).unwrap_or(identifier)
}

/// An app's folder in the user's home.
pub fn home_of(kind: AppKind) -> Option<PathBuf> {
    crate::project_paths::home_dir().map(|h| h.join(kind.dir_name()))
}

/// This app's folder in the user's home: its sessions, settings, account, attachments and bridge.
/// `~/.nyxs` for Nyxs Code, `~/.nyxs-video` for Nyxs Video.
pub fn home() -> Option<PathBuf> {
    home_of(current())
}

/// Where what only the video editor uses is kept, in both apps: the engine, the models, the
/// libraries and what is derived from each project. It was in `~/.nyxs` before Nyxs Video was an
/// app of its own, weighs gigabytes and holds each video's history, so it stays there.
pub fn video_store() -> Option<PathBuf> {
    home_of(AppKind::Code)
}

/// What belongs to the computer's user and to neither app: the agent CLIs' saved sign-ins and the
/// locks that keep two processes from renewing one at once, and where the two apps find each other.
pub fn shared_home() -> Option<PathBuf> {
    home_of(AppKind::Code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_its_argument_starts_the_video_app() {
        assert!(wants_video(&["nyxs.exe", "--video"]));
        assert!(wants_video(&[
            "nyxs.exe",
            "--nyxs-command-check",
            "C:/ws",
            "--video"
        ]));
        assert!(!wants_video(&["nyxs.exe"]));
        assert!(!wants_video(&["nyxs.exe", "--videos"]));
        // The program's own path never counts, whatever it is called.
        assert!(!wants_video(&["--video"]));
    }

    #[test]
    fn each_app_has_a_folder_of_its_own() {
        let (code, video) = (home_of(AppKind::Code), home_of(AppKind::Video));
        assert!(code.as_ref().unwrap().ends_with(".nyxs"));
        assert!(video.as_ref().unwrap().ends_with(".nyxs-video"));
        // What was already there for the videos stays where it was.
        assert_eq!(video_store(), code);
        assert_eq!(AppKind::Video.other(), AppKind::Code);
        assert_eq!(AppKind::Code.other(), AppKind::Video);
    }

    #[test]
    fn the_identifiers_go_both_ways() {
        let video = video_identifier("com.nyxs.desktop");
        assert_eq!(video, "com.nyxs.desktop.video");
        assert_eq!(code_identifier(&video), "com.nyxs.desktop");
        assert_eq!(code_identifier("com.nyxs.desktop"), "com.nyxs.desktop");
    }

    /// The shortcuts the installer makes carry the identifier Nyxs Video's window uses: with
    /// another, a pinned shortcut and the open window would take two taskbar buttons.
    #[test]
    fn the_installer_names_the_same_identifier() {
        let hooks = include_str!("../windows/installer-hooks.nsh");
        let id = video_identifier(crate::identifier::IDENTIFIER);
        assert!(hooks.contains(&format!("!define NYXS_VIDEO_AUMID \"{id}\"")));
        assert!(hooks.contains(&format!("\"{VIDEO_ARG}\"")));
        let entry = include_str!("../linux/nyxs-video.desktop");
        assert!(entry.contains(&format!("Exec=app {VIDEO_ARG}")));
    }
}
