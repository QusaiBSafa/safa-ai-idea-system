//! Reads the files of a worktree and what changed in them. Every file name from
//! the window goes through `inside`, so nothing outside the worktree is read.

use crate::git::{cut, git, git_output, git_raw, MAX_DIFF};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    fs,
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Serialize, PartialEq)]
pub struct Changed {
    pub path: String,
    /// The earlier name of a renamed file.
    pub old: String,
    pub kind: &'static str,
    pub added: u32,
    pub removed: u32,
    pub binary: bool,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Found {
    pub path: String,
    pub line: u32,
    pub text: String,
}

const MAX_FILE: u64 = 1 << 20;
const MAX_FOUND: usize = 200;
const REFUSED: &str = "That file is not part of this worktree.";

fn plain(path: &Path) -> bool {
    path.components().all(|c| matches!(c, Component::Normal(n) if !n.eq_ignore_ascii_case(".git")))
}

/// The full path of a file in `root`. The file need not exist, but neither its
/// name nor a link on the way may lead out of the worktree or into ".git".
pub fn inside(root: &Path, file: &str) -> Result<PathBuf, String> {
    let relative = Path::new(file);
    if file.is_empty() || !plain(relative) {
        return Err(REFUSED.into());
    }
    let root = root.canonicalize().map_err(|_| REFUSED.to_string())?;
    let full = root.join(relative);
    let mut there = full.as_path();
    while there.symlink_metadata().is_err() {
        there = there.parent().ok_or(REFUSED)?;
    }
    let real = there.canonicalize().map_err(|_| REFUSED.to_string())?;
    if !real.strip_prefix(&root).is_ok_and(plain) {
        return Err(REFUSED.into());
    }
    Ok(full)
}

/// The commit that changes are counted from: where the branch started, or the
/// last commit.
fn point(dir: &Path, base: &str, against: &str) -> String {
    if against == "base" {
        for name in [format!("refs/remotes/origin/{base}"), format!("refs/heads/{base}")] {
            if let Ok(found) = git(dir, &["merge-base", "HEAD", &name]) {
                return found;
            }
        }
    }
    "HEAD".into()
}

fn untracked(dir: &Path) -> Result<Vec<String>, String> {
    Ok(git_raw(dir, &["ls-files", "--others", "--exclude-standard", "-z"])?.split('\0').filter(|p| !p.is_empty()).map(String::from).collect())
}

/// The text of a file that is safe and small enough to show.
fn text_of(dir: &Path, file: &str) -> Result<String, String> {
    let full = inside(dir, file)?;
    let meta = fs::metadata(&full).map_err(|_| "That file is no longer there.".to_string())?;
    if !meta.is_file() {
        return Err(REFUSED.into());
    }
    if meta.len() > MAX_FILE {
        return Err("This file is too long to show. Open it in your editor.".into());
    }
    let bytes = fs::read(&full).map_err(|e| format!("Snow could not read that file: {e}"))?;
    match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => Ok(text),
        _ => Err("This is not a text file.".into()),
    }
}

pub fn changed_files(dir: &Path, base: &str, against: &str) -> Result<Vec<Changed>, String> {
    let point = point(dir, base, against);
    let mut counts: HashMap<String, (u32, u32, bool)> = HashMap::new();
    let numbers = git_raw(dir, &["diff", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", &point, "--"])?;
    let mut parts = numbers.split('\0');
    while let Some(entry) = parts.next() {
        let mut fields = entry.splitn(3, '\t');
        let (Some(added), Some(removed), Some(name)) = (fields.next(), fields.next(), fields.next()) else { continue };
        // A renamed file has no name here. Its old and new names follow.
        let name = if name.is_empty() {
            parts.next();
            parts.next().unwrap_or_default()
        } else {
            name
        };
        counts.insert(name.to_string(), (added.parse().unwrap_or(0), removed.parse().unwrap_or(0), added == "-"));
    }

    let mut list = vec![];
    let names = git_raw(dir, &["diff", "--name-status", "-z", "-M", "--no-ext-diff", &point, "--"])?;
    let mut parts = names.split('\0').filter(|p| !p.is_empty());
    while let Some(status) = parts.next() {
        let kind = match status.chars().next() {
            Some('A') => "New",
            Some('D') => "Deleted",
            Some('R') => "Renamed",
            _ => "Changed",
        };
        let old = if kind == "Renamed" { parts.next().unwrap_or_default().to_string() } else { String::new() };
        let Some(path) = parts.next() else { break };
        let (added, removed, binary) = counts.get(path).copied().unwrap_or_default();
        list.push(Changed { path: path.to_string(), old, kind, added, removed, binary });
    }
    for path in untracked(dir)? {
        // A link is not followed, because it could lead anywhere.
        let link = dir.join(&path).symlink_metadata().is_ok_and(|m| m.is_symlink());
        let text = if link { None } else { text_of(dir, &path).ok() };
        let added = text.as_deref().map_or(0, |t| t.lines().count() as u32);
        list.push(Changed { path, old: String::new(), kind: "New", added, removed: 0, binary: !link && text.is_none() });
    }
    list.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(list)
}

/// The files that are new since `base`, committed or not.
pub fn new_files(dir: &Path, base: &str) -> Result<Vec<String>, String> {
    let added = git_raw(dir, &["diff", "--name-only", "--diff-filter=A", "-z", "-M", "--no-ext-diff", &point(dir, base, "base"), "--"])?;
    let mut list: Vec<String> = added.split('\0').filter(|p| !p.is_empty()).map(String::from).collect();
    list.extend(untracked(dir)?);
    Ok(list)
}

/// A file that git does not know yet, as a patch.
fn new_file(dir: &Path, file: &str) -> String {
    if dir.join(file).symlink_metadata().is_ok_and(|m| m.is_symlink()) {
        return "This is a new link.".into();
    }
    let text = match text_of(dir, file) {
        Ok(text) => text,
        Err(why) => return why,
    };
    let mut patch = format!("@@ -0,0 +1,{} @@\n", text.lines().count());
    for line in text.lines() {
        patch.push('+');
        patch.push_str(line);
        patch.push('\n');
    }
    patch
}

/// The files as they are now: a commit that holds changes not committed yet
/// (made without touching the worktree), and the files that git does not know.
pub fn snapshot(dir: &Path) -> (String, Vec<String>) {
    let held = git(dir, &["stash", "create"]).ok().filter(|c| !c.is_empty());
    let point = held.or_else(|| git(dir, &["rev-parse", "HEAD"]).ok()).unwrap_or_default();
    (point, untracked(dir).unwrap_or_default())
}

/// Everything that changed after a snapshot, as a patch, and whether it was cut.
pub fn since(dir: &Path, point: &str, before: &[String]) -> Result<(String, bool), String> {
    let mut patch = git_raw(dir, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", point, "--"])?;
    for file in untracked(dir)? {
        if patch.len() > MAX_DIFF {
            break;
        }
        if !before.contains(&file) {
            patch.push_str(&format!("\nNew file {file}\n{}", new_file(dir, &file)));
        }
    }
    let long = patch.len() > MAX_DIFF;
    Ok((cut(patch, MAX_DIFF), long))
}

/// One file's changes, as a patch.
pub fn file_diff(dir: &Path, base: &str, file: &str, against: &str) -> Result<String, String> {
    inside(dir, file).or_else(|e| {
        // A link that leads out may still be listed, but is never followed.
        if plain(Path::new(file)) && dir.join(file).symlink_metadata().is_ok_and(|m| m.is_symlink()) {
            Ok(PathBuf::new())
        } else {
            Err(e)
        }
    })?;
    if untracked(dir)?.iter().any(|p| p == file) {
        return Ok(cut(new_file(dir, file), MAX_DIFF));
    }
    let point = point(dir, base, against);
    // The old name of a renamed file is needed for git to see the rename.
    let old = changed_files(dir, base, against)?.into_iter().find(|c| c.path == file).map(|c| c.old).unwrap_or_default();
    let mut args = vec!["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", &point, "--", file];
    if !old.is_empty() {
        args.push(&old);
    }
    Ok(cut(git_raw(dir, &args)?, MAX_DIFF))
}

/// Every file of the worktree. Ignored folders such as node_modules stay out.
pub fn list_files(dir: &Path) -> Result<Vec<String>, String> {
    let out = git_raw(dir, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"])?;
    let files: BTreeSet<&str> = out.split('\0').filter(|p| !p.is_empty() && dir.join(p).symlink_metadata().is_ok()).collect();
    Ok(files.into_iter().map(String::from).collect())
}

pub fn read_file(dir: &Path, file: &str) -> Result<String, String> {
    text_of(dir, file)
}

/// Classes and functions whose name contains `query`.
pub fn find_symbols(dir: &Path, query: &str) -> Result<Vec<Found>, String> {
    let word: String = query.chars().filter(|c| c.is_alphanumeric() || *c == '_').collect();
    if word.is_empty() {
        return Ok(vec![]);
    }
    let pattern = format!(
        "(class|struct|interface|enum|trait|type|def|func|fn|fun|function|record|object|module)[[:space:]]+([(][^)]*[)][[:space:]]*)?[A-Za-z0-9_]*{word}"
    );
    let out = git_output(dir, &["grep", "-n", "-z", "-I", "-i", "--untracked", "--no-color", "-E", "-e", &pattern])?;
    // Git answers 1 when nothing matches.
    if !out.status.success() && out.status.code() != Some(1) {
        return Err("Git could not search this worktree.".into());
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let mut fields = l.splitn(3, '\0');
            Some(Found { path: fields.next()?.to_string(), line: fields.next()?.parse().ok()?, text: fields.next()?.trim().chars().take(160).collect() })
        })
        .take(MAX_FOUND)
        .collect())
}

/// Editors that Snow knows, in the order it tries them. The file is never opened
/// with the system's default program, because that could run a script.
pub const EDITORS: [&str; 7] = ["cursor", "code", "windsurf", "zed", "subl", "idea", "webstorm"];

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("repo");
        fs::create_dir(&dir).unwrap();
        git(&dir, &["init", "-q", "-b", "main"]).unwrap();
        for (k, v) in [("user.name", "Test"), ("user.email", "t@example.test"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
            git(&dir, &["config", k, v]).unwrap();
        }
        fs::write(dir.join("keys.go"), "package keys\n\nfunc Expire() {}\n").unwrap();
        fs::write(dir.join("old name.txt"), "one\ntwo\nthree\nfour\n").unwrap();
        fs::write(dir.join("gone.txt"), "bye\n").unwrap();
        fs::write(dir.join(".gitignore"), "node_modules\n").unwrap();
        git(&dir, &["add", "."]).unwrap();
        git(&dir, &["commit", "-q", "-m", "First"]).unwrap();
        git(&dir, &["checkout", "-q", "-b", "feature"]).unwrap();
        (tmp, dir)
    }

    fn kinds(list: &[Changed]) -> Vec<(&str, &str)> {
        list.iter().map(|c| (c.path.as_str(), c.kind)).collect()
    }

    #[test]
    fn lists_every_kind_of_change() {
        let (_tmp, dir) = setup();
        fs::write(dir.join("keys.go"), "package keys\n\nfunc Expire() {}\nfunc WarnSoon() {}\n").unwrap();
        git(&dir, &["mv", "old name.txt", "نام new.txt"]).unwrap();
        git(&dir, &["commit", "-q", "-am", "Change"]).unwrap();
        fs::remove_file(dir.join("gone.txt")).unwrap();
        fs::write(dir.join("added now.txt"), "a\nb\n").unwrap();
        fs::write(dir.join("logo.bin"), [0u8, 1, 2]).unwrap();
        fs::create_dir(dir.join("node_modules")).unwrap();
        fs::write(dir.join("node_modules/x.js"), "x").unwrap();

        let all = changed_files(&dir, "main", "base").unwrap();
        assert_eq!(
            kinds(&all),
            [("added now.txt", "New"), ("gone.txt", "Deleted"), ("keys.go", "Changed"), ("logo.bin", "New"), ("نام new.txt", "Renamed")]
        );
        assert_eq!((all[0].added, all[2].added, all[3].binary, all[4].old.as_str()), (2, 1, true, "old name.txt"));
        assert_eq!(new_files(&dir, "main").unwrap(), ["added now.txt", "logo.bin"]);
        assert_eq!(kinds(&changed_files(&dir, "main", "commit").unwrap()), [("added now.txt", "New"), ("gone.txt", "Deleted"), ("logo.bin", "New")]);

        assert!(file_diff(&dir, "main", "keys.go", "base").unwrap().contains("+func WarnSoon() {}"));
        assert!(file_diff(&dir, "main", "added now.txt", "base").unwrap().starts_with("@@ -0,0 +1,2 @@\n+a\n+b\n"));
        assert!(file_diff(&dir, "main", "gone.txt", "base").unwrap().contains("-bye"));
        assert!(file_diff(&dir, "main", "نام new.txt", "base").unwrap().contains("rename from old name.txt"));
        assert!(file_diff(&dir, "main", "logo.bin", "base").unwrap().contains("not a text file"));

        let files = list_files(&dir).unwrap();
        assert!(files.contains(&"added now.txt".to_string()) && !files.iter().any(|f| f.contains("node_modules") || f == "gone.txt"), "{files:?}");
        let found = find_symbols(&dir, "warn").unwrap();
        assert_eq!((found[0].path.as_str(), found[0].line), ("keys.go", 4));
        assert!(find_symbols(&dir, "nothing").unwrap().is_empty() && find_symbols(&dir, ".*").unwrap().is_empty());
    }

    #[test]
    fn tells_what_changed_after_a_snapshot() {
        let (_tmp, dir) = setup();
        fs::write(dir.join("keys.go"), "package keys\n\nfunc Early() {}\n").unwrap();
        fs::write(dir.join("notes.txt"), "mine\n").unwrap();
        let (point, before) = snapshot(&dir);
        assert_eq!(before, ["notes.txt"]);
        assert!(since(&dir, &point, &before).unwrap().0.is_empty());
        assert_eq!(git(&dir, &["stash", "list"]).unwrap(), "", "the user's stashes stay as they are");
        fs::write(dir.join("keys.go"), "package keys\n\nfunc Early() {}\nfunc Late() {}\n").unwrap();
        fs::write(dir.join("new.txt"), "fresh\n").unwrap();
        git(&dir, &["commit", "-q", "-am", "Late"]).unwrap();
        let (patch, long) = since(&dir, &point, &before).unwrap();
        assert!(patch.contains("+func Late()") && !patch.contains("+func Early()") && patch.contains("+fresh") && !patch.contains("mine") && !long, "{patch}");
    }

    #[test]
    fn stays_inside_the_worktree() {
        let (tmp, dir) = setup();
        fs::write(tmp.path().join("secret.txt"), "secret").unwrap();
        let absolute = tmp.path().join("secret.txt");
        for bad in ["../secret.txt", "a/../../secret.txt", absolute.to_str().unwrap(), ".git/config", ".GIT/config", ""] {
            assert!(read_file(&dir, bad).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&absolute, dir.join("link.txt")).unwrap();
            std::os::unix::fs::symlink(tmp.path(), dir.join("up")).unwrap();
            std::os::unix::fs::symlink(dir.join(".git"), dir.join("inner")).unwrap();
            for bad in ["link.txt", "up/secret.txt", "up/new.txt", "inner/config"] {
                assert!(read_file(&dir, bad).is_err(), "{bad}");
            }
            assert!(!file_diff(&dir, "main", "link.txt", "base").unwrap().contains("secret"));
        }
        assert_eq!(read_file(&dir, "gone.txt").unwrap(), "bye\n");
    }
}
