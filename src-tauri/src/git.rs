//! Worktrees and pushes, done with the git program that is already installed.

use crate::settings::Repo;
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub repo: String,
    pub path: String,
    pub branch: String,
    pub main: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub branch: String,
    /// Commits that are not on the server yet.
    pub ahead: u32,
    pub changed: u32,
    pub pushed: bool,
}

pub fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    cmd
}

pub fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    git_raw(dir, args).map(|out| out.trim_end().to_string())
}

pub fn git_output(dir: &Path, args: &[&str]) -> Result<std::process::Output, String> {
    let mut cmd = Command::new("git");
    // Snow looks often, and must not lock the index while the user or Claude commits.
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    cmd.arg("-C").arg(dir).args(["-c", "core.quotepath=off"]).args(args).env("GIT_TERMINAL_PROMPT", "0").env("LC_ALL", "C");
    quiet(&mut cmd).output().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "Git was not found on this computer. Install it, then restart Snow.".to_string(),
        _ => format!("Git did not start: {e}"),
    })
}

/// Like `git`, but keeps the end of the output, which matters in patches.
pub fn git_raw(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = git_output(dir, args)?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    let line = err.lines().rev().find(|l| l.starts_with("fatal:") || l.starts_with("error:")).unwrap_or(err.trim());
    Err(format!("Git answered: {}", line.trim_start_matches("fatal: ").trim_start_matches("error: ")))
}

/// Looks at a folder the user picked.
pub fn inspect(path: &str) -> Result<Repo, String> {
    let top = git(Path::new(path), &["rev-parse", "--show-toplevel"]).map_err(|_| "That folder is not a git repository.".to_string())?;
    let dir = Path::new(&top);
    let base = git(dir, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
        .map(|b| b.trim_start_matches("origin/").to_string())
        .or_else(|_| git(dir, &["branch", "--show-current"]))?;
    Ok(Repo {
        name: dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| top.clone()),
        remote: git(dir, &["remote", "get-url", "origin"]).unwrap_or_default(),
        base,
        path: top,
    })
}

pub fn branches(repo: &Path) -> Result<Vec<String>, String> {
    let out = git(repo, &["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes/origin"])?;
    let mut list: Vec<String> = vec![];
    for line in out.lines() {
        let name = line.trim_start_matches("refs/heads/").trim_start_matches("refs/remotes/origin/");
        if name != "HEAD" && !list.iter().any(|n| n == name) {
            list.push(name.to_string());
        }
    }
    Ok(list)
}

pub fn worktrees(repo: &Path) -> Result<Vec<Worktree>, String> {
    let out = git(repo, &["worktree", "list", "--porcelain"])?;
    let mut list: Vec<Worktree> = vec![];
    for block in out.split("\n\n").filter(|b| !b.trim().is_empty()) {
        let field = |k: &str| block.lines().find_map(|l| l.strip_prefix(k)).unwrap_or("").trim().to_string();
        if block.lines().any(|l| l.starts_with("prunable") || l == "bare") {
            continue;
        }
        // Folders that the service makes for a moment to review a pull request.
        // Safa is what the app was called before.
        let made = |n: &std::ffi::OsStr| ["snow-review-", "safa-review-"].iter().any(|p| n.to_string_lossy().starts_with(p));
        if Path::new(&field("worktree ")).file_name().is_some_and(made) {
            continue;
        }
        list.push(Worktree {
            repo: repo.to_string_lossy().into_owned(),
            path: field("worktree "),
            branch: field("branch ").trim_start_matches("refs/heads/").to_string(),
            main: list.is_empty(),
        });
    }
    Ok(list)
}

fn check_branch(repo: &Path, name: &str) -> Result<(), String> {
    if name.starts_with('-') || git(repo, &["check-ref-format", "--branch", name]).is_err() {
        return Err(format!("\"{name}\" is not a valid branch name."));
    }
    Ok(())
}

fn exists(repo: &Path, name: &str) -> bool {
    git(repo, &["rev-parse", "--verify", "--quiet", name]).is_ok()
}

/// Creates "<repo>-worktrees/<ticket>" beside the repository.
pub fn create_worktree(repo: &Path, ticket: &str, base: &str, branch: &str) -> Result<Worktree, String> {
    check_branch(repo, branch)?;
    check_branch(repo, base)?;
    crate::sessions::check_ticket(ticket)?;
    if let Some(w) = worktrees(repo)?.into_iter().find(|w| w.branch == branch) {
        return Err(format!("That branch is already open in {}.", w.path));
    }
    let name = repo.file_name().ok_or("That repository folder has no name.")?.to_string_lossy();
    let parent = repo.parent().ok_or("That repository has no parent folder.")?.join(format!("{name}-worktrees"));
    let path: PathBuf = (1..100)
        .map(|n| parent.join(if n == 1 { ticket.to_string() } else { format!("{ticket}-{n}") }))
        .find(|p| !p.exists())
        .ok_or("There are too many worktrees for this ticket.")?;
    let target = path.to_string_lossy().into_owned();

    // Start from the newest version on the server. Offline, use what is here.
    let _ = git(repo, &["fetch", "--quiet", "origin", base]);
    let remote_base = format!("refs/remotes/origin/{base}");
    if exists(repo, &format!("refs/heads/{branch}")) {
        git(repo, &["worktree", "add", &target, branch])?;
    } else {
        let start = if exists(repo, &remote_base) { remote_base } else { format!("refs/heads/{base}") };
        git(repo, &["worktree", "add", "--no-track", "-b", branch, &target, &start])?;
    }
    worktrees(repo)?.into_iter().find(|w| w.branch == branch).ok_or_else(|| "Git did not create the worktree.".into())
}

/// Git itself refuses when the worktree holds changes that are not committed.
pub fn remove_worktree(repo: &Path, path: &str) -> Result<(), String> {
    git(repo, &["worktree", "remove", path]).map(drop)
}

/// The commit that "not pushed yet" is counted from.
fn pushed_point(dir: &Path, branch: &str, base: &str) -> (String, bool) {
    let own = format!("refs/remotes/origin/{branch}");
    if exists(dir, &own) {
        return (own, true);
    }
    for r in [format!("refs/remotes/origin/{base}"), format!("refs/heads/{base}")] {
        if exists(dir, &r) {
            return (r, false);
        }
    }
    ("HEAD".into(), false)
}

pub fn status(dir: &Path, base: &str) -> Result<Status, String> {
    let branch = git(dir, &["branch", "--show-current"])?;
    let (point, pushed) = pushed_point(dir, &branch, base);
    let ahead = git(dir, &["rev-list", "--count", &format!("{point}..HEAD")])?.parse().unwrap_or(0);
    Ok(Status {
        ahead,
        pushed,
        changed: git(dir, &["status", "--porcelain"])?.lines().count() as u32,
        branch,
    })
}

pub const MAX_DIFF: usize = 400_000;

/// Shortens a long patch, and says so.
pub fn cut(mut text: String, max: usize) -> String {
    if text.len() > max {
        let end = (0..=max).rev().find(|i| text.is_char_boundary(*i)).unwrap_or(0);
        text.truncate(end);
        text.push_str("\n\nThis change is too long to show in full.");
    }
    text
}

/// Everything that a push would send, as a patch.
pub fn unpushed_diff(dir: &Path, base: &str) -> Result<String, String> {
    let branch = git(dir, &["branch", "--show-current"])?;
    let (point, _) = pushed_point(dir, &branch, base);
    let diff = git(dir, &["diff", "--no-color", "--no-ext-diff", "--stat", "--patch", &format!("{point}...HEAD")])?;
    Ok(cut(diff, MAX_DIFF))
}

/// Pushes one ticket branch. It never forces, and never pushes the base branch.
pub fn push(dir: &Path, base: &str) -> Result<(), String> {
    let branch = git(dir, &["branch", "--show-current"])?;
    if branch.is_empty() || branch == base {
        return Err(format!("Snow pushes ticket branches only, not {}.", if branch.is_empty() { "a detached commit" } else { base }));
    }
    git(dir, &["push", "--set-upstream", "origin", &format!("refs/heads/{branch}:refs/heads/{branch}")]).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        git(root, &["init", "-q", "--bare", "-b", "main", "server.git"]).unwrap();
        git(root, &["clone", "-q", "server.git", "pay"]).unwrap();
        // The app always uses the path as git writes it.
        let repo = PathBuf::from(inspect(root.join("pay").to_str().unwrap()).unwrap().path);
        for (k, v) in [("user.name", "Test"), ("user.email", "t@example.test"), ("commit.gpgsign", "false")] {
            git(&repo, &["config", k, v]).unwrap();
        }
        git(&repo, &["checkout", "-q", "-B", "main"]).unwrap();
        commit(&repo, "a.txt", "one");
        git(&repo, &["push", "-q", "-u", "origin", "main"]).unwrap();
        (tmp, repo)
    }

    fn commit(dir: &Path, file: &str, text: &str) {
        fs::write(dir.join(file), text).unwrap();
        git(dir, &["add", "."]).unwrap();
        git(dir, &["commit", "-q", "-m", &format!("Change {file}")]).unwrap();
    }

    #[test]
    fn a_ticket_goes_from_worktree_to_push() {
        let (_tmp, repo) = setup();
        let info = inspect(repo.join(".").to_str().unwrap()).unwrap();
        assert_eq!((info.name.as_str(), info.base.as_str()), ("pay", "main"));
        assert!(info.remote.ends_with("server.git"));

        let w = create_worktree(&repo, "PAY-1", "main", "feature/PAY-1-x").unwrap();
        assert!(w.path.ends_with("PAY-1") && w.path.contains("pay-worktrees") && !w.main);
        let dir = PathBuf::from(&w.path);
        let s = status(&dir, "main").unwrap();
        assert_eq!((s.ahead, s.changed, s.pushed), (0, 0, false));

        fs::write(dir.join("b.txt"), "two").unwrap();
        assert_eq!(status(&dir, "main").unwrap().changed, 1);
        assert!(remove_worktree(&repo, &w.path).is_err(), "must keep uncommitted work");
        commit(&dir, "b.txt", "two");
        assert_eq!(status(&dir, "main").unwrap().ahead, 1);
        assert!(unpushed_diff(&dir, "main").unwrap().contains("+two"));

        push(&dir, "main").unwrap();
        let s = status(&dir, "main").unwrap();
        assert_eq!((s.ahead, s.pushed), (0, true));
        assert!(branches(&repo).unwrap().contains(&"feature/PAY-1-x".to_string()));

        assert!(create_worktree(&repo, "PAY-1", "main", "feature/PAY-1-x").unwrap_err().contains("already open"));
        let second = create_worktree(&repo, "PAY-1", "main", "feature/PAY-1-y").unwrap();
        assert!(second.path.ends_with("PAY-1-2"));
        let review = repo.with_file_name("snow-review-1");
        git(&repo, &["worktree", "add", "-q", "--detach", review.to_str().unwrap()]).unwrap();
        assert_eq!(worktrees(&repo).unwrap().len(), 3, "a review folder is not listed");
        git(&repo, &["worktree", "remove", "--force", review.to_str().unwrap()]).unwrap();
        remove_worktree(&repo, &w.path).unwrap();
        assert_eq!(worktrees(&repo).unwrap().len(), 2);
        // The branch is still there, so its worktree can come back.
        assert!(create_worktree(&repo, "PAY-1", "main", "feature/PAY-1-x").is_ok());
    }

    #[test]
    fn looking_does_not_lock_the_index() {
        let (_tmp, repo) = setup();
        let index = repo.join(".git/index");
        let before = fs::read(&index).unwrap();
        // The same text with another time is what makes git refresh its index.
        let file = fs::File::options().write(true).open(repo.join("a.txt")).unwrap();
        file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
        assert_eq!(status(&repo, "main").unwrap().changed, 0);
        assert!(before == fs::read(&index).unwrap(), "a commit at the same moment would fail");
    }

    #[test]
    fn unsafe_input_is_refused() {
        let (tmp, repo) = setup();
        for bad in ["--force", "a..b", "a b", "", "-x"] {
            assert!(create_worktree(&repo, "PAY-1", "main", bad).is_err(), "{bad}");
        }
        assert!(create_worktree(&repo, "../../x", "main", "ok").is_err());
        assert!(push(&repo, "main").unwrap_err().contains("ticket branches only"));
        assert!(inspect(tmp.path().to_str().unwrap()).is_err());
    }
}
