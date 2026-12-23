//! The JavaScript a project's own command-line tool runs, so that the checks after an edit start
//! it with `node` rather than through `npx`, which takes some 0.4 s to find the same file.
//!
//! It answers only when `npx --no-install <tool>` would run that very file, and nothing it sets up
//! around it is asked for. In doubt it says nothing and the caller uses `npx`, as it always did.

use super::*;

/// npm's settings that change how `npx` starts a tool.
const RUN_SETTINGS: [&str; 2] = ["node-options", "script-shell"];
/// Set in the environment, npm reads its settings from other files than the ones looked at here.
const OTHER_FILES: [&str; 2] = ["userconfig", "globalconfig"];

fn json_at(path: &Path) -> Option<serde_json::Value> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// Where a package says its command `tool` is: `"bin": {"tool": "path"}`, or `"bin": "path"` in a
/// package called like it.
fn bin_of(package: &serde_json::Value, tool: &str) -> Option<String> {
    match package.get("bin")? {
        serde_json::Value::String(path) => {
            let name = package.get("name")?.as_str()?;
            (name.rsplit('/').next() == Some(tool)).then(|| path.clone())
        }
        bins => bins.get(tool)?.as_str().map(String::from),
    }
}

/// Whether an `.npmrc` sets one of `RUN_SETTINGS`. One that can't be read may.
fn sets_how_to_run(npmrc: &Path) -> bool {
    match fs::read_to_string(npmrc) {
        Ok(text) => text.lines().any(|line| {
            let key = line.split('=').next().unwrap_or("").trim().to_lowercase();
            RUN_SETTINGS.contains(&key.replace('_', "-").as_str())
        }),
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    }
}

/// Only plain `node` scripts: some packages put a native program in that place when installed, and
/// a line with options for node would lose them.
fn is_plain_node_script(path: &Path) -> bool {
    let mut head = Vec::new();
    let read = fs::File::open(path).and_then(|f| f.take(256).read_to_end(&mut head));
    if read.is_err() {
        return false;
    }
    let first = head.split(|b| *b == b'\n').next().unwrap_or_default();
    String::from_utf8_lossy(first).trim_end() == "#!/usr/bin/env node"
}

/// The script of `tool`, of the npm package `package`, for a command run in `dir`.
fn local_tool(dir: &Path, package: &str, tool: &str, user_npmrc: Option<&Path>) -> Option<PathBuf> {
    if user_npmrc.is_some_and(sets_how_to_run) {
        return None;
    }
    let mut found: Option<&Path> = None;
    for level in dir.ancestors() {
        if sets_how_to_run(&level.join(".npmrc")) {
            return None;
        }
        let own = level.join("package.json");
        if own.is_file() {
            let own = json_at(&own)?;
            // The project's own command, or a workspace's: npm looks for those its own way.
            if own.get("workspaces").is_some() && found.is_some_and(|f| f != level) {
                return None;
            }
            if bin_of(&own, tool).is_some() {
                return None;
            }
        }
        if level.join("node_modules/.bin").join(tool).is_file() {
            if found.is_some() {
                // Two versions: which one npx takes depends on what it calls the project's root.
                return None;
            }
            found = Some(level);
        }
    }
    let package_dir = found?.join("node_modules").join(package);
    let bin = bin_of(&json_at(&package_dir.join("package.json"))?, tool)?;
    let script = package_dir.join(bin.trim_start_matches("./"));
    let inside = script
        .components()
        .all(|c| c != std::path::Component::ParentDir);
    (inside && is_plain_node_script(&script)).then_some(script)
}

/// The script `npx --no-install <tool>` would run in `workspace`, or null when that can't be told
/// for sure. Not kept: installing the packages again may change it, and it takes under a millisecond.
#[tauri::command(async)]
pub fn agent_local_tool(workspace: String, package: String, tool: String) -> Option<String> {
    if crate::remote::is_remote(&workspace) || confine(&workspace, None).is_err() {
        return None;
    }
    let npm_env = std::env::vars_os().any(|(k, _)| {
        let key = k.to_string_lossy().to_lowercase().replace('_', "-");
        key.strip_prefix("npm-config-")
            .is_some_and(|k| RUN_SETTINGS.contains(&k) || OTHER_FILES.contains(&k))
    });
    if npm_env {
        return None;
    }
    let npmrc = crate::project_paths::home_dir().map(|h| h.join(".npmrc"));
    let script = local_tool(Path::new(&workspace), &package, &tool, npmrc.as_deref())?;
    Some(script.to_str()?.replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Project(PathBuf);

    impl Project {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "nyxs-local-tool-{name}-{}-{:?}",
                std::process::id(),
                std::thread::current().id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self, rel: &str, text: &str) -> &Self {
            let path = self.0.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
            self
        }

        /// Installs `tool` in the `node_modules` of the folder `at`.
        fn installed(&self, at: &str, tool: &str, head: &str) -> &Self {
            self.file(&format!("{at}node_modules/.bin/{tool}"), "shim")
                .file(
                    &format!("{at}node_modules/{tool}/package.json"),
                    &format!(r#"{{"name":"{tool}","bin":{{"{tool}":"bin/{tool}.js"}}}}"#),
                )
                .file(&format!("{at}node_modules/{tool}/bin/{tool}.js"), head)
        }

        fn find(&self, from: &str, tool: &str) -> Option<PathBuf> {
            local_tool(&self.0.join(from), tool, tool, None)
        }
    }

    impl Drop for Project {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const NODE: &str = "#!/usr/bin/env node\nrun()\n";

    #[test]
    fn finds_the_projects_own_tool() {
        let p = Project::new("own");
        p.file("package.json", "{}").installed("", "eslint", NODE);
        let script = p.0.join("node_modules/eslint").join("bin/eslint.js");
        assert_eq!(p.find("", "eslint"), Some(script.clone()));
        // From a folder inside the project too, as npx does.
        p.file("src/a.ts", "");
        assert_eq!(p.find("src", "eslint"), Some(script));
        assert_eq!(p.find("", "prettier"), None);
    }

    #[test]
    fn takes_a_windows_line_ending_and_a_bin_that_is_a_text() {
        let p = Project::new("crlf");
        p.installed("", "tsc", "#!/usr/bin/env node\r\nrun()\r\n")
            .file(
                "node_modules/tsc/package.json",
                "\u{feff}{\"name\":\"@scope/tsc\",\"bin\":\"./bin/tsc.js\"}",
            );
        assert!(p.find("", "tsc").is_some_and(|s| s.is_file()));
    }

    #[test]
    fn leaves_to_npx_what_it_may_answer_otherwise() {
        // Two versions: npx takes the root's in a workspace, the closest one elsewhere.
        let two = Project::new("two");
        two.installed("", "eslint", NODE)
            .installed("packages/a/", "eslint", NODE);
        assert_eq!(two.find("packages/a", "eslint"), None);

        // Only in a workspace's own folder: npx looks from the root.
        let inner = Project::new("inner");
        inner
            .file("package.json", r#"{"workspaces":["packages/*"]}"#)
            .installed("packages/a/", "eslint", NODE);
        assert_eq!(inner.find("packages/a", "eslint"), None);

        // In the root of the workspaces: the same one for both.
        let root = Project::new("root");
        root.file("package.json", r#"{"workspaces":["packages/*"]}"#)
            .file("packages/a/package.json", "{}")
            .installed("", "eslint", NODE);
        assert!(root.find("packages/a", "eslint").is_some());

        // The project is that very tool.
        let own = Project::new("itself");
        own.file("package.json", r#"{"name":"eslint","bin":"x.js"}"#)
            .installed("", "eslint", NODE);
        assert_eq!(own.find("", "eslint"), None);

        let broken = Project::new("broken");
        broken
            .file("package.json", "{ not json")
            .installed("", "eslint", NODE);
        assert_eq!(broken.find("", "eslint"), None);
    }

    #[test]
    fn leaves_to_npx_what_npm_runs_in_a_special_way() {
        for (i, line) in ["node-options=--import tsx", "script_shell = pwsh"]
            .iter()
            .enumerate()
        {
            let p = Project::new(&format!("npmrc{i}"));
            p.installed("", "eslint", NODE)
                .file(".npmrc", &format!("# mine\n{line}\n"));
            assert_eq!(p.find("", "eslint"), None, "{line}");
        }
        let plain = Project::new("npmrc-plain");
        plain
            .installed("", "eslint", NODE)
            .file(".npmrc", "save-exact=true\n");
        assert!(plain.find("", "eslint").is_some());
        let users = plain.0.join("user.npmrc");
        fs::write(&users, "node-options=--no-warnings").unwrap();
        let asked = local_tool(&plain.0, "eslint", "eslint", Some(&users));
        assert_eq!(asked, None);
    }

    #[test]
    fn only_plain_node_scripts() {
        for (i, head) in [
            "MZ\u{0}native",
            "#!/usr/bin/env -S node --experimental-x\n",
            "#!/bin/sh\n",
        ]
        .iter()
        .enumerate()
        {
            let p = Project::new(&format!("head{i}"));
            p.installed("", "biome", head);
            assert_eq!(p.find("", "biome"), None, "{head}");
        }
        let gone = Project::new("gone");
        gone.file("node_modules/.bin/eslint", "shim");
        assert_eq!(gone.find("", "eslint"), None);
        let out = Project::new("outside");
        out.installed("", "eslint", NODE).file(
            "node_modules/eslint/package.json",
            r#"{"bin":{"eslint":"../../x.js"}}"#,
        );
        assert_eq!(out.find("", "eslint"), None);
    }
}
