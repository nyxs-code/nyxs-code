//! The texts a project keeps for the agent (agents, rules, each folder's instructions), read in
//! one call: the page asked for them file by file, and Read waited for every answer.

use super::*;

/// What a folder's instructions may be called; the first one with text stands for the folder.
const INSTRUCTION_FILES: [&str; 3] = ["NYXS.md", "AGENTS.md", "CLAUDE.md"];

#[derive(Debug, PartialEq, Serialize)]
pub struct NamedText {
    name: String,
    text: String,
}

fn text_of(dir: &str, name: &str, scope: Option<&str>) -> Option<NamedText> {
    let text = agent_read_text(vfs::join(dir, name), scope.map(String::from), None)
        .ok()??
        .into_text();
    (!text.trim().is_empty()).then(|| NamedText {
        name: name.to_string(),
        text,
    })
}

/// The `.md` files with text of each folder, by name; none for a folder that can't be read.
#[tauri::command(async)]
pub fn nyxs_markdown_files(dirs: Vec<String>) -> Vec<Vec<NamedText>> {
    dirs.iter().map(|dir| markdown_in(dir)).collect()
}

fn markdown_in(dir: &str) -> Vec<NamedText> {
    if confine(dir, None).is_err() {
        return Vec::new();
    }
    let mut names: Vec<String> = vfs::read_dir(dir)
        .unwrap_or_default()
        .into_iter()
        .filter(|e| !e.is_dir && e.name.to_lowercase().ends_with(".md"))
        .map(|e| e.name)
        .collect();
    names.sort();
    names.iter().filter_map(|n| text_of(dir, n, None)).collect()
}

/// The instructions of each folder, in the order of `dirs`; `None` for a folder without any.
#[tauri::command(async)]
pub fn agent_folder_instructions(
    dirs: Vec<String>,
    scope: Option<String>,
) -> Vec<Option<NamedText>> {
    let scope = scope.as_deref();
    let allowed: Vec<bool> = dirs.iter().map(|d| confine(d, scope).is_ok()).collect();
    // Most folders have none of them: looking at all the paths first is a single trip to a remote
    // machine, and only the files that are there cost another.
    let paths: Vec<String> = dirs
        .iter()
        .zip(&allowed)
        .filter(|(_, ok)| **ok)
        .flat_map(|(dir, _)| INSTRUCTION_FILES.map(|name| vfs::join(dir, name)))
        .collect();
    let found = vfs::metadata_many(&paths);
    let mut found = found.chunks(INSTRUCTION_FILES.len());
    dirs.iter()
        .zip(&allowed)
        .map(|(dir, ok)| {
            let there = if *ok { found.next()? } else { return None };
            INSTRUCTION_FILES
                .iter()
                .zip(there)
                .filter(|(_, meta)| meta.is_some_and(|m| m.is_file))
                .find_map(|(name, _)| text_of(dir, name, scope))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Project(PathBuf);

    impl Project {
        fn new(name: &str, files: &[(&str, &str)]) -> Self {
            let root =
                std::env::temp_dir().join(format!("nyxs-projfiles-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).unwrap();
            for (rel, text) in files {
                let path = root.join(rel);
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(path, text).unwrap();
            }
            Project(root)
        }

        fn at(&self, rel: &str) -> String {
            self.0.join(rel).to_string_lossy().to_string()
        }
    }

    impl Drop for Project {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn named(name: &str, text: &str) -> NamedText {
        NamedText {
            name: name.into(),
            text: text.into(),
        }
    }

    #[test]
    fn markdown_files_come_by_name_with_their_text() {
        let p = Project::new(
            "md",
            &[
                ("in/agents/b.md", "B"),
                ("in/agents/a.MD", "A"),
                ("in/agents/blank.md", " \n"),
                ("in/agents/notes.txt", "no"),
                ("in/agents/folder.md/x.md", "no"),
                ("out/secret.md", "no"),
            ],
        );
        crate::agent::scope::set_scope_roots_for_tests("project-files-md", &[p.at("in")]);
        let got = nyxs_markdown_files(vec![p.at("in/missing"), p.at("in/agents"), p.at("out")]);
        assert_eq!(
            got,
            [vec![], vec![named("a.MD", "A"), named("b.md", "B")], vec![]]
        );
    }

    #[test]
    fn the_first_instructions_with_text_stand_for_each_folder() {
        let p = Project::new(
            "instructions",
            &[
                ("in/all/NYXS.md", "nyxs"),
                ("in/all/AGENTS.md", "agents"),
                ("in/blank/NYXS.md", "\n"),
                ("in/blank/AGENTS.md/x", "a folder"),
                ("in/blank/CLAUDE.md", "claude"),
                ("in/none/a.ts", "code"),
                ("out/NYXS.md", "no"),
            ],
        );
        let scope = "project-files-instructions";
        crate::agent::scope::set_scope_roots_for_tests(scope, &[p.at("in")]);
        let dirs = ["out", "in/blank", "in/none", "in/all"].map(|d| p.at(d));
        assert_eq!(
            agent_folder_instructions(dirs.to_vec(), Some(scope.into())),
            [
                None,
                Some(named("CLAUDE.md", "claude")),
                None,
                Some(named("NYXS.md", "nyxs"))
            ]
        );
        let unknown = agent_folder_instructions(dirs.to_vec(), Some("not-registered".into()));
        assert!(unknown.iter().all(Option::is_none));
    }
}
