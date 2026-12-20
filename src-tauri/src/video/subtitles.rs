//! Writes a subtitle file (.srt, .vtt): where the user picked in the system's dialog, or where an
//! agent asked, which keeps to the folders it may write in.

use std::path::Path;

use crate::agent::{confine_write, vfs};

pub fn write(path: &str, content: &str, picked: bool) -> Result<(), String> {
    let known = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("srt") || e.eq_ignore_ascii_case("vtt"));
    if !known {
        return Err(format!("{path:?} isn't a .srt or .vtt file."));
    }
    if !picked {
        confine_write(path, None, false)?;
    }
    if !crate::remote::is_remote(path) {
        if let Some(parent) = Path::new(path).parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Couldn't create {}: {e}", parent.display()))?;
        }
    }
    vfs::write_atomic(path, content.as_bytes()).map_err(|e| format!("Couldn't write {path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("nyxs-subtitles-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn writes_a_subtitle_file_over_another_and_nothing_else() {
        let dir = TempDir::new("write");
        // One in another encoding, as old programs left them, is simply replaced.
        let file = dir.0.join("new").join("Título.es.srt");
        let path = file.to_string_lossy().into_owned();
        write(&path, "1\r\n", true).unwrap();
        std::fs::write(&file, [0xff, 0xfe, 0x31, 0x00]).unwrap();
        write(&path, "1\r\n00:00:01,000 --> 00:00:02,000\r\nSí\r\n", true).unwrap();
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "1\r\n00:00:01,000 --> 00:00:02,000\r\nSí\r\n"
        );
        let other = dir.0.join("notes.txt");
        assert!(write(&other.to_string_lossy(), "x", true).is_err());
        assert!(!other.exists());
    }

    #[test]
    fn an_agent_cant_climb_out_of_its_folders() {
        assert!(write("relative.srt", "x", false).is_err());
        let dir = TempDir::new("climb");
        let sneaky = dir.0.join("..").join("out.srt");
        assert!(write(&sneaky.to_string_lossy(), "x", false).is_err());
    }
}
