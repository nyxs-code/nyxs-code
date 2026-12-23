//! Which of the two apps the user wants. Both are this same program, so one that wasn't chosen only
//! lacks its shortcuts: adding it later makes them, with nothing to download.
//!
//! Windows' installer asks (`windows/installer-hooks.nsh`). macOS and Linux have none, so the app
//! asks the first time it opens on a computer (`AppsGate`), and there the choice also decides what
//! the program opens as when nobody says which (`opens_as`).

/// Whether the other app was installed too: the button that opens it offers to add it otherwise.
#[tauri::command(async)]
pub fn other_app_added() -> bool {
    #[cfg(windows)]
    let choice = imp::choice();
    #[cfg(not(windows))]
    let choice = asked::choice();
    added(choice.as_deref(), crate::app_kind::current().other())
}

/// Adds the other app: its shortcuts, where this one has its own.
#[tauri::command(async)]
pub fn add_other_app() -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::add(crate::app_kind::current().other())
    }
    #[cfg(not(windows))]
    {
        asked::choose("both")
    }
}

/// Whether the page has to ask which apps the user wants.
#[tauri::command(async)]
pub fn apps_to_choose() -> bool {
    #[cfg(windows)]
    {
        false
    }
    #[cfg(not(windows))]
    {
        !crate::headless::is_headless() && asked::choice().as_deref() == Some(asked::ASK)
    }
}

/// The answer: "code", "video" or "both". Without this app in it, the other one opens and this one
/// closes. Returns whether this one stays.
#[tauri::command(async)]
pub fn choose_apps(app: tauri::AppHandle, choice: String) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let _ = (app, choice);
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        asked::choose(&choice)?;
        if added(Some(&choice), crate::app_kind::current()) {
            return Ok(true);
        }
        if let Err(e) = crate::other_app::open_other_app(None) {
            // Nothing opened: asked again rather than left without either.
            let _ = asked::write(asked::ASK);
            return Err(e);
        }
        crate::exit_after_main_closed(&app);
        Ok(false)
    }
}

/// Before anything of the app makes its folders: on a computer where neither app ever ran, the page
/// will ask. Kept in the file, so closing the window without answering asks again next time.
#[cfg(not(windows))]
pub fn note_first_start() {
    if crate::test_data_dir::active() || crate::headless::is_headless() {
        return;
    }
    if asked::choice().is_none() && !crate::identifier::has_run() {
        if let Err(e) = asked::write(asked::ASK) {
            eprintln!("[nyxs] couldn't keep the question of the first start: {e}");
        }
    }
}

/// The app a start with no arguments opens: Nyxs Video when it's the only one chosen. Anything else
/// on the command line (a link, a helper's flag) is Nyxs Code's.
#[cfg(any(not(windows), test))]
fn opens_as(args: &[String], choice: Option<&str>) -> crate::app_kind::AppKind {
    use crate::app_kind::AppKind;
    // macOS used to add its own to a program opened from the Finder.
    let plain = args.iter().skip(1).all(|a| a.starts_with("-psn_"));
    if plain && choice == Some("video") {
        AppKind::Video
    } else {
        AppKind::Code
    }
}

/// `opens_as` for this start.
pub fn default_app(args: &[String]) -> crate::app_kind::AppKind {
    #[cfg(windows)]
    {
        let _ = args;
        crate::app_kind::AppKind::Code
    }
    #[cfg(not(windows))]
    {
        opens_as(args, asked::choice().as_deref())
    }
}

/// Nothing written, or something unknown, is an install from before the question: it has both.
fn added(choice: Option<&str>, app: crate::app_kind::AppKind) -> bool {
    use crate::app_kind::AppKind;
    match choice {
        Some("code") => app == AppKind::Code,
        Some("video") => app == AppKind::Video,
        _ => true,
    }
}

#[cfg(windows)]
mod imp {
    use std::path::{Path, PathBuf};

    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{
        FOLDERID_Desktop, FOLDERID_Programs, IShellLinkW, SHGetKnownFolderPath, ShellLink,
        KF_FLAG_DEFAULT,
    };
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
    use winreg::RegKey;

    use crate::app_kind::{video_identifier, AppKind};
    use crate::identifier::{IDENTIFIER, INSTALL_KEY};

    /// The installer writes it next to the install's folder: "code", "video" or "both".
    pub const VALUE: &str = "NyxsApps";

    /// The installer's key, when it is this program's: a development build isn't what the
    /// installer put on the computer.
    fn install(access: u32) -> Option<RegKey> {
        let key = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(INSTALL_KEY, access)
            .ok()?;
        let folder: String = key.get_value("").ok()?;
        let program = std::env::current_exe().ok()?;
        let same = |a: &Path, b: &Path| matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b);
        same(program.parent()?, Path::new(&folder)).then_some(key)
    }

    pub fn choice() -> Option<String> {
        install(KEY_READ)?.get_value(VALUE).ok()
    }

    /// As the installer names each shortcut: Nyxs Code's carries the product's name.
    fn shortcut_name(app: AppKind) -> &'static str {
        match app {
            AppKind::Code => "Nyxs.lnk",
            AppKind::Video => "Nyxs Video.lnk",
        }
    }

    pub fn add(app: AppKind) -> Result<(), String> {
        let key = install(KEY_READ | KEY_SET_VALUE).ok_or("this isn't an installed Nyxs")?;
        let program = std::env::current_exe().map_err(|e| e.to_string())?;
        // On a thread of its own: the shell's objects want COM started their way.
        std::thread::spawn(move || {
            // SAFETY: undone at the end of the same thread.
            unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.ok()?;
            let made = make_shortcuts(app, &program);
            unsafe { CoUninitialize() };
            made
        })
        .join()
        .map_err(|_| "the shortcut's thread failed".to_string())?
        .map_err(|e| format!("couldn't make its shortcut: {e}"))?;
        key.set_value(VALUE, &"both").map_err(|e| e.to_string())
    }

    fn make_shortcuts(app: AppKind, program: &Path) -> windows::core::Result<()> {
        shortcut(
            &known_folder(&FOLDERID_Programs)?.join(shortcut_name(app)),
            app,
            program,
        )?;
        let desktop = known_folder(&FOLDERID_Desktop)?;
        if desktop.join(shortcut_name(app.other())).exists() {
            shortcut(&desktop.join(shortcut_name(app)), app, program)?;
        }
        Ok(())
    }

    fn known_folder(id: &windows::core::GUID) -> windows::core::Result<PathBuf> {
        // SAFETY: the string is the shell's, freed once copied.
        unsafe {
            let path = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None)?;
            let folder = path.to_string();
            CoTaskMemFree(Some(path.0 as _));
            Ok(PathBuf::from(folder?))
        }
    }

    /// The same shortcut the installer makes: its arguments, its icon and the identifier the app's
    /// window carries, without which a pinned one and the window would take two taskbar buttons.
    pub fn shortcut(at: &Path, app: AppKind, program: &Path) -> windows::core::Result<()> {
        let id = match app {
            AppKind::Code => IDENTIFIER.to_string(),
            AppKind::Video => video_identifier(IDENTIFIER),
        };
        // SAFETY: COM is started on this thread and every string lives through its call.
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&HSTRING::from(program))?;
            link.SetArguments(&HSTRING::from(app.args().join(" ")))?;
            if let Some(folder) = program.parent() {
                link.SetWorkingDirectory(&HSTRING::from(folder))?;
            }
            let icon = program.with_file_name(crate::video_window::ICON_FILE);
            if app == AppKind::Video && icon.exists() {
                link.SetIconLocation(&HSTRING::from(icon.as_path()), 0)?;
            }
            let store: IPropertyStore = link.cast()?;
            crate::video_window::set_app_id(&store, &id)?;
            store.Commit()?;
            link.cast::<IPersistFile>()?.Save(&HSTRING::from(at), true)
        }
    }
}

/// macOS and Linux: the choice is a file both apps read, and on Linux a package's two entries of the
/// applications menu follow it.
#[cfg(not(windows))]
mod asked {
    use std::path::PathBuf;

    /// Written until the user answers.
    pub const ASK: &str = "ask";
    const FILE: &str = "chosen-apps";

    /// Read before a test run's folders are set (`app_kind::current`), so it finds its own.
    fn file() -> Option<PathBuf> {
        match crate::test_data_dir::dir() {
            Some(dir) => Some(
                dir.join("home")
                    .join(crate::app_kind::AppKind::Code.dir_name()),
            ),
            None => crate::app_kind::shared_home(),
        }
        .map(|home| home.join(FILE))
    }

    pub fn choice() -> Option<String> {
        let text = std::fs::read_to_string(file()?).ok()?;
        Some(text.trim().to_string())
    }

    pub fn write(choice: &str) -> Result<(), String> {
        let file = file().ok_or("there is no home folder")?;
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        }
        std::fs::write(&file, choice).map_err(|e| format!("couldn't keep the choice: {e}"))
    }

    pub fn choose(choice: &str) -> Result<(), String> {
        if !matches!(choice, "code" | "video" | "both") {
            return Err(format!("unknown choice: {choice}"));
        }
        write(choice)?;
        #[cfg(target_os = "linux")]
        super::menu::follow(choice);
        Ok(())
    }
}

/// The applications menu of a Linux package. Its entries belong to the system, so the one that isn't
/// wanted is covered by a copy in the user's own folder that says not to show it.
#[cfg(any(target_os = "linux", test))]
mod menu {
    use std::path::Path;

    use crate::app_kind::AppKind;

    /// Marks the copy as this app's: one the user made is never touched.
    const MARK: &str =
        "# Hidden by Nyxs: this app wasn't chosen. Opening it from the other one brings it back.";

    /// As the package names them: Tauri's own after the product, and `linux/nyxs-video.desktop`.
    fn entry(app: AppKind) -> &'static str {
        match app {
            AppKind::Code => "Nyxs.desktop",
            AppKind::Video => "nyxs-video.desktop",
        }
    }

    #[cfg(target_os = "linux")]
    pub fn follow(choice: &str) {
        // An AppImage has no entries of its own.
        if std::env::var_os("APPIMAGE").is_some() || crate::test_data_dir::active() {
            return;
        }
        let Some(user) = dirs::data_dir() else { return };
        follow_in(
            choice,
            Path::new("/usr/share/applications"),
            &user.join("applications"),
        );
    }

    pub fn follow_in(choice: &str, system: &Path, user: &Path) {
        for app in [AppKind::Code, AppKind::Video] {
            let copy = user.join(entry(app));
            let done = if super::added(Some(choice), app) {
                match std::fs::read_to_string(&copy) {
                    Ok(text) if text.contains(MARK) => std::fs::remove_file(&copy),
                    _ => Ok(()),
                }
            } else {
                match std::fs::read_to_string(system.join(entry(app))) {
                    Ok(text) if !copy.exists() => std::fs::create_dir_all(user)
                        .and_then(|()| std::fs::write(&copy, hidden(&text))),
                    _ => Ok(()),
                }
            };
            if let Err(e) = done {
                log::warn!(
                    "couldn't change {} in the applications menu: {e}",
                    entry(app)
                );
            }
        }
    }

    /// The entry, not shown. The rest stays: the links it opens and the window's icon go by it.
    fn hidden(entry: &str) -> String {
        let mut out = String::new();
        for line in entry.lines().filter(|l| !l.starts_with("NoDisplay")) {
            out.push_str(line);
            out.push('\n');
            if line.trim() == "[Desktop Entry]" {
                out.push_str(MARK);
                out.push_str("\nNoDisplay=true\n");
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_kind::AppKind;

    #[test]
    fn only_a_plain_start_opens_nyxs_video_by_itself() {
        let args = |rest: &[&str]| -> Vec<String> {
            std::iter::once("nyxs")
                .chain(rest.iter().copied())
                .map(String::from)
                .collect()
        };
        assert_eq!(opens_as(&args(&[]), Some("video")), AppKind::Video);
        assert_eq!(
            opens_as(&args(&["-psn_0_1234"]), Some("video")),
            AppKind::Video
        );
        for choice in [None, Some("ask"), Some("code"), Some("both")] {
            assert_eq!(opens_as(&args(&[]), choice), AppKind::Code);
        }
        for other in ["nyxs://open", "--nyxs-command-check", "-p"] {
            assert_eq!(opens_as(&args(&[other]), Some("video")), AppKind::Code);
        }
    }

    #[test]
    fn the_menu_of_a_package_shows_only_the_chosen_apps() {
        let dir = std::env::temp_dir().join(format!("nyxs-menu-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (system, user) = (dir.join("system"), dir.join("user"));
        std::fs::create_dir_all(&system).unwrap();
        let video = include_str!("../linux/nyxs-video.desktop");
        std::fs::write(system.join("nyxs-video.desktop"), video).unwrap();
        std::fs::write(
            system.join("Nyxs.desktop"),
            "[Desktop Entry]\nExec=app %u\nMimeType=x-scheme-handler/nyxs;\n",
        )
        .unwrap();
        let copy = |name: &str| std::fs::read_to_string(user.join(name)).ok();

        menu::follow_in("code", &system, &user);
        let hidden = copy("nyxs-video.desktop").unwrap();
        assert!(hidden.contains("\nNoDisplay=true\n") && hidden.contains("Exec=app --video"));
        assert_eq!(copy("Nyxs.desktop"), None);

        menu::follow_in("video", &system, &user);
        assert_eq!(copy("nyxs-video.desktop"), None);
        // Its links still open it.
        assert!(copy("Nyxs.desktop")
            .unwrap()
            .contains("x-scheme-handler/nyxs"));

        menu::follow_in("both", &system, &user);
        assert_eq!(
            (copy("Nyxs.desktop"), copy("nyxs-video.desktop")),
            (None, None)
        );

        // One the user made stays as it is.
        std::fs::write(user.join("Nyxs.desktop"), "[Desktop Entry]\nName=Mine\n").unwrap();
        menu::follow_in("video", &system, &user);
        menu::follow_in("both", &system, &user);
        assert!(copy("Nyxs.desktop").unwrap().contains("Name=Mine"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_app_is_missing_only_when_the_installer_was_told_so() {
        assert!(added(Some("code"), AppKind::Code));
        assert!(!added(Some("code"), AppKind::Video));
        assert!(added(Some("video"), AppKind::Video));
        assert!(!added(Some("video"), AppKind::Code));
        for both in [None, Some("both"), Some("")] {
            assert!(added(both, AppKind::Code) && added(both, AppKind::Video));
        }
    }

    #[cfg(windows)]
    #[test]
    fn the_installer_writes_the_same_value() {
        let hooks = include_str!("../windows/installer-hooks.nsh");
        assert!(hooks.contains(&format!("!define NYXS_APPS \"{}\"", imp::VALUE)));
        assert!(hooks.contains(&format!(
            "!define NYXS_VIDEO_ICON \"{}\"",
            crate::video_window::ICON_FILE
        )));
        for choice in ["code", "video", "both"] {
            assert!(hooks.contains(&format!("StrCpy $R0 \"{choice}\"")));
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_shortcut_starts_nyxs_video() {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
        let dir = std::env::temp_dir().join(format!("nyxs-shortcut-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let at = dir.join("Nyxs Video.lnk");
        let program = std::env::current_exe().unwrap();
        std::thread::spawn({
            let at = at.clone();
            move || {
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.unwrap();
                imp::shortcut(&at, AppKind::Video, &program).unwrap();
            }
        })
        .join()
        .unwrap();
        // A .lnk keeps its strings in UTF-16.
        let bytes = std::fs::read(&at).unwrap();
        let has = |text: &str| {
            let wide: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
            bytes.windows(wide.len()).any(|w| w == wide)
        };
        assert!(has("--video"));
        assert!(has("com.nyxs.desktop.video"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
