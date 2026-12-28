//! Saves a suggested fix, and only to the files that shape future Claude runs:
//! CLAUDE.md, skills, commands and the allow list in settings. The user has seen
//! the change before it gets here.

use crate::files::inside;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

/// What was in each saved file before and after, so it can be undone.
#[derive(Default)]
pub struct Saved(Mutex<HashMap<PathBuf, (Option<String>, String)>>);

const REFUSED: &str = "Snow only changes CLAUDE.md, skills, commands and the allow list in settings.";

fn allowed(relative: &str, global: bool) -> bool {
    let relative = if global { Some(relative) } else { relative.strip_prefix(".claude/") };
    match relative {
        Some(r) => r == "CLAUDE.md" || (!global && r == "settings.json") || ((r.starts_with("skills/") || r.starts_with("commands/")) && r.ends_with(".md")),
        None => false,
    }
}

/// The file that a fix names. "~/.claude/…" is global, all else is in the
/// worktree. A link may not lead to some other file.
fn target(worktree: &Path, claude: &Path, file: &str) -> Result<PathBuf, String> {
    let (root, relative, global) = match file.strip_prefix("~/.claude/") {
        Some(rest) => (claude, rest, true),
        None => (worktree, file, false),
    };
    if !(allowed(relative, global) || !global && relative == "CLAUDE.md") {
        return Err(REFUSED.into());
    }
    if global {
        fs::create_dir_all(root).map_err(|e| e.to_string())?;
    }
    let full = inside(root, relative).map_err(|_| REFUSED.to_string())?;
    let mut there = full.as_path();
    while there.symlink_metadata().is_err() {
        there = there.parent().ok_or(REFUSED)?;
    }
    let real = there.canonicalize().map_err(|_| REFUSED.to_string())?;
    let expected =
        root.canonicalize().map_err(|_| REFUSED.to_string())?.join(there.strip_prefix(root.canonicalize().map_err(|e| e.to_string())?).map_err(|_| REFUSED)?);
    if real != expected {
        return Err(format!("{file} is a link to another file, so Snow does not change it."));
    }
    Ok(full)
}

/// Whether a permission pattern, with "*" for anything, covers `text`.
fn covers(pattern: &str, text: &str) -> bool {
    match pattern.split_once('*') {
        None => pattern == text,
        Some((start, rest)) => {
            text.strip_prefix(start).is_some_and(|tail| (0..=tail.len()).filter(|i| tail.is_char_boundary(*i)).any(|i| covers(rest, &tail[i..])))
        }
    }
}

fn too_broad(rule: &str) -> bool {
    let rule = rule.trim();
    let Some((tool, pattern)) = rule.split_once('(') else { return ["*", "Bash", "Edit", "Write"].contains(&rule) };
    if tool.trim() != "Bash" {
        return pattern.trim_end_matches(')').trim_matches(['*', '/', '~', ':']).is_empty();
    }
    let pattern = pattern.strip_suffix(')').unwrap_or(pattern).trim().replace(":*", " *");
    pattern.trim_matches(['*', ' ', ':']).is_empty()
        || pattern.contains("git push")
        || ["git push", "git push origin main"]
            .iter()
            .any(|c| covers(&pattern, c) || pattern.strip_suffix(" *").is_some_and(|p| c.starts_with(&format!("{p} ")) || *c == p))
}

/// Settings may gain narrow allow rules, and nothing else may change.
fn check_settings(before: &str, after: &str) -> Result<(), String> {
    let parse = |text: &str| -> Result<(Value, Vec<String>), String> {
        let mut value: Value = if text.trim().is_empty() {
            serde_json::json!({})
        } else {
            serde_json::from_str(text).map_err(|_| "The settings file would not be valid JSON.".to_string())?
        };
        let object = value.as_object_mut().ok_or("The settings file must hold a JSON object.")?;
        let mut allow = vec![];
        if let Some(permissions) = object.get_mut("permissions") {
            let permissions = permissions.as_object_mut().ok_or("\"permissions\" must be an object.")?;
            if let Some(list) = permissions.remove("allow") {
                for rule in list.as_array().ok_or("\"allow\" must be a list.")? {
                    allow.push(rule.as_str().ok_or("Each rule must be text.")?.to_string());
                }
            }
            if permissions.is_empty() {
                object.remove("permissions");
            }
        }
        Ok((value, allow))
    };
    let (old, old_allow) = parse(before)?;
    let (new, new_allow) = parse(after)?;
    if old != new {
        return Err("Snow only changes the allow list in settings.".into());
    }
    if let Some(rule) = new_allow.iter().find(|r| !old_allow.contains(r) && too_broad(r)) {
        return Err(format!("The rule \"{rule}\" allows too much, so Snow does not save it."));
    }
    Ok(())
}

/// The new text of a file: `old` is replaced, or `new` is added at the end.
fn change(before: &str, old: &str, new: &str) -> Result<String, String> {
    if old.is_empty() {
        let gap = if before.is_empty() || before.ends_with('\n') { "" } else { "\n" };
        let end = if new.ends_with('\n') { "" } else { "\n" };
        return Ok(format!("{before}{gap}{new}{end}"));
    }
    match before.matches(old).count() {
        1 => Ok(before.replacen(old, new, 1)),
        _ => Err("The file has changed since this fix was suggested. Ask for it again.".into()),
    }
}

fn read(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Snow could not read that file: {e}")),
    }
}

impl Saved {
    pub fn save(&self, worktree: &Path, claude: &Path, file: &str, old: &str, new: &str) -> Result<(), String> {
        let path = target(worktree, claude, file)?;
        let before = read(&path)?;
        let after = change(before.as_deref().unwrap_or_default(), old, new)?;
        if path.file_name().is_some_and(|n| n == "settings.json") {
            check_settings(before.as_deref().unwrap_or_default(), &after)?;
        }
        let write = || -> std::io::Result<()> {
            fs::create_dir_all(path.parent().unwrap_or(worktree))?;
            fs::write(&path, &after)
        };
        write().map_err(|e| format!("Snow could not save {file}: {e}"))?;
        self.0.lock().unwrap().insert(path, (before, after));
        Ok(())
    }

    /// Puts the old text back, unless someone has changed the file since.
    pub fn undo(&self, worktree: &Path, claude: &Path, file: &str) -> Result<(), String> {
        let path = target(worktree, claude, file)?;
        let mut saved = self.0.lock().unwrap();
        let (before, after) = saved.get(&path).ok_or("Snow can only undo a change until it is closed. Edit the file yourself.")?;
        if read(&path)?.as_deref() != Some(after) {
            return Err(format!("{file} has changed since, so Snow did not undo it."));
        }
        match before {
            Some(text) => fs::write(&path, text),
            None => fs::remove_file(&path),
        }
        .map_err(|e| e.to_string())?;
        saved.remove(&path);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_only_what_shapes_claude_and_undoes_it() {
        let tmp = tempfile::tempdir().unwrap();
        let (tree, claude) = (tmp.path().join("tree"), tmp.path().join("claude"));
        fs::create_dir(&tree).unwrap();
        let saved = Saved::default();

        for good in
            ["CLAUDE.md", ".claude/CLAUDE.md", ".claude/skills/a/SKILL.md", ".claude/commands/b.md", "~/.claude/CLAUDE.md", "~/.claude/skills/a/SKILL.md"]
        {
            saved.save(&tree, &claude, good, "", "Use make test.").unwrap_or_else(|e| panic!("{good}: {e}"));
        }
        for bad in [
            "src/main.rs",
            "README.md",
            ".claude/hooks.sh",
            ".claude/skills/a/run.sh",
            "../CLAUDE.md",
            ".claude/skills/../../x.md",
            "~/.claude/settings.json",
            "~/notes.md",
            "/etc/CLAUDE.md",
        ] {
            assert!(saved.save(&tree, &claude, bad, "", "x").is_err(), "{bad}");
        }

        saved.save(&tree, &claude, "CLAUDE.md", "make test", "make check").unwrap();
        assert_eq!(fs::read_to_string(tree.join("CLAUDE.md")).unwrap(), "Use make check.\n");
        assert!(saved.save(&tree, &claude, "CLAUDE.md", "not there", "x").is_err());
        saved.undo(&tree, &claude, "CLAUDE.md").unwrap();
        assert_eq!(fs::read_to_string(tree.join("CLAUDE.md")).unwrap(), "Use make test.\n");
        saved.undo(&tree, &claude, ".claude/commands/b.md").unwrap();
        assert!(!tree.join(".claude/commands/b.md").exists());
        fs::write(tree.join(".claude/CLAUDE.md"), "mine now").unwrap();
        assert!(saved.undo(&tree, &claude, ".claude/CLAUDE.md").is_err());

        #[cfg(unix)]
        {
            fs::write(tree.join("run.sh"), "").unwrap();
            fs::create_dir_all(tree.join(".claude/skills/l")).unwrap();
            std::os::unix::fs::symlink(tree.join("run.sh"), tree.join(".claude/skills/l/SKILL.md")).unwrap();
            assert!(saved.save(&tree, &claude, ".claude/skills/l/SKILL.md", "", "x").is_err());
        }
    }

    #[test]
    fn settings_gain_narrow_rules_only() {
        let tmp = tempfile::tempdir().unwrap();
        let saved = Saved::default();
        let file = ".claude/settings.json";
        saved.save(tmp.path(), tmp.path(), file, "", r#"{"permissions":{"allow":["Bash(npm test)"]}}"#).unwrap();
        let add = |rule: &str| saved.save(tmp.path(), tmp.path(), file, r#""Bash(npm test)""#, &format!(r#""Bash(npm test)",{rule:?}"#));
        for bad in ["*", "Bash", "Bash(*)", "Bash(:*)", "Bash(git push)", "Bash(git push:*)", "Bash(git *)", "Bash(git:*)", "Bash(g*)", "Edit", "Edit(//**)"] {
            assert!(add(bad).is_err(), "{bad}");
        }
        for text in [r#"{"hooks":{}}"#, r#"{"permissions":{"deny":[]}}"#, "not json"] {
            assert!(saved.save(tmp.path(), tmp.path(), file, r#"{"permissions":{"allow":["Bash(npm test)"]}}"#, text).is_err(), "{text}");
        }
        add("Bash(git status:*)").unwrap();
    }
}
