//! Lists the skills and commands that Claude Code would find for a worktree.

use serde::Serialize;
use serde_json::Value;
use std::{fs, io::Read, path::Path};

#[derive(Debug, Serialize, PartialEq)]
pub struct Skill {
    /// What follows the slash, such as "run-app" or "plugin:skill".
    pub name: String,
    pub description: String,
    /// "repo" or "global".
    pub group: &'static str,
}

const MAX_SKILLS: usize = 500;

fn read_start(file: &Path) -> Option<String> {
    let mut bytes = vec![];
    fs::File::open(file).ok()?.take(64 * 1024).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).replace("\r\n", "\n"))
}

#[derive(Default)]
struct Front {
    name: String,
    description: String,
    hidden: bool,
}

/// Reads the few fields Snow needs from the YAML at the top of a Markdown file.
fn front(text: &str) -> Front {
    let mut out = Front::default();
    let text = text.trim_start_matches('\u{feff}');
    let body = text.strip_prefix("---\n").and_then(|rest| rest.split_once("\n---"));
    let Some((yaml, _)) = body else {
        out.description = text.lines().map(|l| l.trim_start_matches('#').trim()).find(|l| !l.is_empty()).unwrap_or_default().to_string();
        return out;
    };
    let mut lines = yaml.lines().peekable();
    while let Some(line) = lines.next() {
        if line.starts_with([' ', '\t']) {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else { continue };
        let mut value = value.trim().to_string();
        if value.starts_with(['>', '|']) {
            value.clear();
        }
        // Indented lines below carry on the value.
        while let Some(next) = lines.peek().filter(|l| l.starts_with([' ', '\t']) || l.is_empty()) {
            value = format!("{value} {}", next.trim()).trim().to_string();
            lines.next();
        }
        if value.len() > 1 && (value.starts_with('"') && value.ends_with('"') || value.starts_with('\'') && value.ends_with('\'')) {
            value = value[1..value.len() - 1].to_string();
        }
        match key.trim() {
            "name" => out.name = value,
            "description" => out.description = value,
            "user-invocable" => out.hidden = value == "false",
            _ => {}
        }
    }
    out
}

fn usable(name: &str) -> bool {
    !name.is_empty() && name.len() < 100 && !name.starts_with('-') && name.chars().all(|c| c.is_alphanumeric() || "-_.:".contains(c))
}

fn add(list: &mut Vec<Skill>, group: &'static str, name: String, front: Front) {
    // Skills are added first, so a command with the same name is left out.
    if !front.hidden && usable(&name) && list.len() < MAX_SKILLS && !list.iter().any(|s| s.name == name) {
        let description = front.description.chars().take(300).collect();
        list.push(Skill { name, description, group });
    }
}

fn entries(dir: &Path) -> Vec<std::path::PathBuf> {
    let mut list: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect();
    list.sort();
    list
}

fn skills_in(list: &mut Vec<Skill>, group: &'static str, prefix: &str, dir: &Path) {
    for folder in entries(dir) {
        let Some(text) = read_start(&folder.join("SKILL.md")) else { continue };
        let front = front(&text);
        let own = if front.name.is_empty() { folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() } else { front.name.clone() };
        add(list, group, format!("{prefix}{own}"), front);
    }
}

fn commands_in(list: &mut Vec<Skill>, group: &'static str, prefix: &str, dir: &Path, depth: u8) {
    for path in entries(dir) {
        let Some(stem) = path.file_stem().map(|n| n.to_string_lossy().into_owned()) else { continue };
        if path.is_dir() {
            if depth < 3 {
                commands_in(list, group, &format!("{prefix}{stem}:"), &path, depth + 1);
            }
        } else if path.extension().is_some_and(|e| e == "md") {
            if let Some(text) = read_start(&path) {
                add(list, group, format!("{prefix}{stem}"), front(&text));
            }
        }
    }
}

/// Plugins are listed under Global. Their file is internal to Claude Code, so
/// anything unexpected in it is passed over.
fn plugins(list: &mut Vec<Skill>, config: &Path, repo: &Path) {
    let Some(known) = read_start(&config.join("plugins/installed_plugins.json")).and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return };
    let Some(known) = known["plugins"].as_object() else { return };
    let settings = read_start(&config.join("settings.json")).and_then(|t| serde_json::from_str::<Value>(&t).ok()).unwrap_or_default();
    for (id, installs) in known {
        // A plugin that the user turned off offers no skills.
        if settings["enabledPlugins"][id.as_str()] == false {
            continue;
        }
        let plugin = id.split('@').next().unwrap_or_default();
        let installs = installs.as_array().cloned().unwrap_or_else(|| vec![installs.clone()]);
        for install in installs {
            // A plugin installed for one project belongs to that project only.
            if install["projectPath"].as_str().is_some_and(|p| Path::new(p) != repo) {
                continue;
            }
            if let Some(path) = install["installPath"].as_str() {
                skills_in(list, "global", &format!("{plugin}:"), &Path::new(path).join("skills"));
            }
        }
    }
}

/// `config` is the user's Claude Code folder, usually "~/.claude".
pub fn list(worktree: &Path, repo: &Path, config: &Path) -> Vec<Skill> {
    let mut own = vec![];
    skills_in(&mut own, "repo", "", &worktree.join(".claude/skills"));
    commands_in(&mut own, "repo", "", &worktree.join(".claude/commands"), 0);
    let mut global = vec![];
    skills_in(&mut global, "global", "", &config.join("skills"));
    commands_in(&mut global, "global", "", &config.join("commands"), 0);
    plugins(&mut global, config, repo);
    own.extend(global);
    own
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, file: &str, text: &str) {
        let path = root.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn finds_skills_commands_and_plugins() {
        let tmp = tempfile::tempdir().unwrap();
        let (tree, config, plugin) = (tmp.path().join("tree"), tmp.path().join("config"), tmp.path().join("plugin"));
        write(&tree, ".claude/skills/run-app/SKILL.md", "---\nname: run-app\ndescription: >\n  Starts the app\n  and waits.\n---\nBody");
        write(&tree, ".claude/skills/secret/SKILL.md", "---\nuser-invocable: false\n---\n");
        write(&tree, ".claude/commands/run-app.md", "A command with the same name");
        write(&tree, ".claude/commands/db/reset.md", "---\ndescription: \"Empty the database\"\n---\n");
        write(&config, "skills/review/SKILL.md", "---\r\ndescription: |\r\n  Reads the diff.\r\n---\r\n");
        write(&plugin, "skills/shout/SKILL.md", "# Shout\n");
        write(&config, "plugins/installed_plugins.json", &format!(r#"{{"version":2,"plugins":{{"tools@market":[{{"installPath":{:?}}}]}}}}"#, plugin));
        let found = list(&tree, &tree, &config);
        let seen: Vec<_> = found.iter().map(|s| (s.name.as_str(), s.description.as_str(), s.group)).collect();
        assert_eq!(
            seen,
            [
                ("run-app", "Starts the app and waits.", "repo"),
                ("db:reset", "Empty the database", "repo"),
                ("review", "Reads the diff.", "global"),
                ("tools:shout", "Shout", "global"),
            ]
        );
        write(&config, "settings.json", r#"{"enabledPlugins":{"tools@market":false}}"#);
        assert_eq!(list(&tree, &tree, &config).len(), 3);
        write(&config, "plugins/installed_plugins.json", "not json");
        assert_eq!(list(&tree, &tree, &config).len(), 3);
    }
}
