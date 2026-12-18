//! The files of the installed plugins, read in one call: the page asked for each folder and each
//! file by itself, one after another, before the first message could be sent.

use super::*;
use std::collections::BTreeMap;

/// Where a plugin keeps what it says of itself, when its manifest doesn't name another file.
const FIXED: [&str; 5] = [
    ".nyxs-plugin/plugin.json",
    ".claude-plugin/plugin.json",
    "plugin.json",
    "hooks/hooks.json",
    ".mcp.json",
];
const FOLDERS: [&str; 3] = ["commands", "agents", "output-styles"];

#[derive(Serialize)]
pub struct PluginFiles {
    /// By their path inside the plugin; "" for one that isn't there.
    files: BTreeMap<String, String>,
    /// The `.md` files of each folder, in the order they load.
    folders: BTreeMap<String, Vec<String>>,
}

/// The names in a folder, its folders first; none when it can't be read.
fn names_in(dir: &str) -> Vec<String> {
    if confine(dir, None).is_err() {
        return Vec::new();
    }
    let mut entries: Vec<(bool, String)> = vfs::read_dir(dir)
        .map(|found| found.into_iter().map(|e| (!e.is_dir, e.name)).collect())
        .unwrap_or_default();
    entries.sort();
    entries.into_iter().map(|(_, name)| name).collect()
}

fn read(root: &str, rel: &str) -> String {
    nyxs_read_text(vfs::join(root, rel)).unwrap_or_default()
}

#[tauri::command(async)]
pub fn nyxs_plugin_files(roots: Vec<String>) -> Vec<PluginFiles> {
    roots.iter().map(|root| plugin_files(root)).collect()
}

fn plugin_files(root: &str) -> PluginFiles {
    let mut files = BTreeMap::new();
    let mut folders = BTreeMap::new();
    for rel in FIXED {
        files.insert(rel.to_string(), read(root, rel));
    }
    for folder in FOLDERS {
        let names: Vec<String> = names_in(&vfs::join(root, folder))
            .into_iter()
            .filter(|n| n.to_lowercase().ends_with(".md"))
            .collect();
        for name in &names {
            let rel = format!("{folder}/{name}");
            let text = read(root, &rel);
            files.insert(rel, text);
        }
        folders.insert(folder.to_string(), names);
    }
    PluginFiles { files, folders }
}

#[derive(Serialize)]
pub struct PluginSkill {
    name: String,
    content: String,
}

/// Each plugin's `skills/<name>/SKILL.md`, in the order of `roots`.
#[tauri::command(async)]
pub fn nyxs_plugin_skills(roots: Vec<String>) -> Vec<Vec<PluginSkill>> {
    roots
        .iter()
        .map(|root| {
            names_in(&vfs::join(root, "skills"))
                .into_iter()
                .map(|name| PluginSkill {
                    content: read(root, &format!("skills/{name}/SKILL.md")),
                    name,
                })
                .filter(|s| !s.content.trim().is_empty())
                .collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_a_plugin_has_and_says_what_it_lacks() {
        let root = std::env::temp_dir().join(format!("nyxs-pluginfiles-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for (rel, text) in [
            (".claude-plugin/plugin.json", "{}"),
            ("commands/b.md", "B"),
            ("commands/a.MD", "A"),
            ("commands/notes.txt", "no"),
            ("skills/one/SKILL.md", "One"),
            ("skills/empty/other.md", "no"),
            ("skills/stray.md", "no"),
        ] {
            let path = root.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let at = root.to_string_lossy().to_string();
        crate::agent::scope::set_scope_roots_for_tests("plugin-files", std::slice::from_ref(&at));
        let got = plugin_files(&at);
        assert_eq!(got.files[".claude-plugin/plugin.json"], "{}");
        assert_eq!(got.files["hooks/hooks.json"], "");
        assert_eq!(got.folders["commands"], ["a.MD", "b.md"]);
        assert_eq!(got.files["commands/b.md"], "B");
        assert!(got.folders["agents"].is_empty());
        let skills = nyxs_plugin_skills(vec![at]);
        assert_eq!(skills[0].len(), 1);
        assert_eq!(skills[0][0].name, "one");
        assert_eq!(skills[0][0].content, "One");
        fs::remove_dir_all(&root).unwrap();
    }
}
