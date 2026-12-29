//! A folder for each Claude step, so its documents, screenshots and errors stay
//! with the ticket: `<app data>/sessions/<ticket>/<id>/`.

use crate::{
    evals::{self, Eval},
    files::inside,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Meta {
    pub id: String,
    pub ticket: String,
    pub name: String,
    pub path: String,
    /// Milliseconds since 1970.
    pub started_at: u64,
    pub ended_at: Option<u64>,
    pub code: Option<u32>,
    /// What the user asked for.
    pub prompt: String,
    /// "claude" or "codex". Empty in older records, which are all of Claude.
    pub ai: String,
    /// The files when it started, to tell what it changed.
    pub point: String,
    pub before: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Item {
    /// Empty for a file of the worktree.
    pub session: String,
    /// The worktree that holds it. Empty for a file of a session.
    pub tree: String,
    pub file: String,
    /// "shot" or "doc".
    pub kind: &'static str,
    pub title: String,
    pub caption: String,
    /// The name of the step that made it.
    pub from: String,
    pub at: u64,
    #[serde(skip)]
    size: u64,
}

#[derive(Debug, Serialize, Default)]
pub struct Line {
    pub done: bool,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct Outcome {
    pub happened: bool,
    pub summary: String,
    pub screenshots: u32,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub running: bool,
    pub progress: Vec<Line>,
    pub result: Option<Outcome>,
}

/// A Claude step, how it went, and whether it can be told something now.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub name: String,
    pub started_at: u64,
    pub running: bool,
    /// Claude is waiting for an answer to a permission question.
    pub asking: bool,
    pub eval: Option<Eval>,
    /// Claude did more after it was evaluated.
    pub stale: bool,
    /// There is something to evaluate.
    pub ready: bool,
    pub problems: Vec<Problem>,
    pub ai: String,
    pub path: String,
    /// What the user asked last, to tell one talk from another.
    pub about: String,
}

/// Errors that look alike.
#[derive(Debug, Serialize)]
pub struct Problem {
    pub key: String,
    pub title: String,
    pub chip: String,
    pub log: String,
    pub count: u32,
    pub at: u64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Event {
    pub at: u64,
    pub event: String,
    pub tool: String,
    pub command: String,
    pub error: String,
    pub interrupted: bool,
    pub background: bool,
    pub test: bool,
    pub text: String,
}

const LONG_WAIT_MS: u64 = 60_000;

/// One word of a command line that a shell reads. On Windows that is Git Bash
/// or PowerShell, and only a path with a space needs quotes there.
fn word(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        let text = text.replace('\\', "/");
        return if text.contains(' ') { format!("\"{text}\"") } else { text };
    }
    format!("'{}'", text.replace('\'', "'\\''"))
}

/// The commands that run `snowd hook` for each event of one session, and
/// `snowd status` for its status line, which knows the tokens and the limits.
pub fn hook_settings(program: &Path, record: &Path) -> Value {
    let events = record.join("events.jsonl");
    let hooks = serde_json::json!([{ "hooks": [{ "type": "command", "command": program, "args": ["hook", events], "timeout": 5 }] }]);
    let each = ["UserPromptSubmit", "PostToolUseFailure", "PermissionRequest", "PostToolUse", "StopFailure", "Stop", "SessionEnd"];
    let line = format!("{} status {}", word(program), word(record));
    serde_json::json!({
        "hooks": each.iter().map(|e| (e.to_string(), hooks.clone())).collect::<serde_json::Map<_, _>>(),
        "statusLine": { "type": "command", "command": line },
    })
}

pub fn events(dir: &Path) -> Vec<Event> {
    let mut text = vec![];
    if let Ok(file) = fs::File::open(dir.join("events.jsonl")) {
        let _ = file.take(5 << 20).read_to_end(&mut text);
    }
    String::from_utf8_lossy(&text).lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

pub fn first(text: &str) -> String {
    text.lines().next().unwrap_or_default().chars().take(200).collect()
}

/// Puts one event with the others like it.
fn note(list: &mut Vec<Problem>, found: Problem, waited: u64) {
    match list.iter_mut().find(|p| p.key == found.key) {
        Some(p) => {
            p.count += 1;
            if found.at >= p.at {
                (p.at, p.log) = (found.at, found.log);
            }
            if waited == 0 && p.chip != "Stopped Claude" {
                p.chip = format!("Failed {} times", p.count);
            }
        }
        None => list.push(found),
    }
}

/// The errors of a session. Plain rules, no AI.
pub fn problems(all: &[Event], running: bool, now: u64) -> Vec<Problem> {
    let mut problems: Vec<Problem> = vec![];
    for (i, e) in all.iter().enumerate() {
        let what = if e.command.is_empty() { e.tool.clone() } else { first(&e.command) };
        let shown = if e.command.is_empty() { e.error.clone() } else { format!("$ {}\n{}", e.command, e.error).trim_end().to_string() };
        let problem = |key: String, title: String, chip: &str, log: String| Problem { key, title, chip: chip.into(), log, count: 1, at: e.at };
        match e.event.as_str() {
            "PostToolUseFailure" if !e.interrupted => {
                let key = format!("{}\u{1f}{}\u{1f}{}", e.tool, first(&e.command), first(&e.error));
                note(&mut problems, problem(key, format!("`{what}` failed"), "Failed once", shown), 0);
            }
            "StopFailure" => {
                let key = format!("stop\u{1f}{}", first(&e.error));
                note(&mut problems, problem(key, "Claude stopped with an error".into(), "Stopped Claude", e.error.clone()), 0);
            }
            "PermissionRequest" => {
                let until = all.get(i + 1).map_or(if running { now } else { e.at }, |next| next.at);
                let waited = until.saturating_sub(e.at);
                if waited >= LONG_WAIT_MS {
                    let key = format!("wait\u{1f}{}\u{1f}{}", e.tool, first(&e.command));
                    let title = format!("Claude waited for permission to run `{what}`");
                    note(&mut problems, problem(key, title, &format!("Waited {} min", waited / 60_000), shown), waited);
                }
            }
            _ => {}
        }
    }
    problems.sort_by(|a, b| b.at.cmp(&a.at));
    problems
}

fn about(meta: &Meta, all: &[Event]) -> String {
    let start: String = meta.prompt.chars().take(100).collect();
    let asked = all.iter().rev().find(|e| e.event == "UserPromptSubmit" && (start.is_empty() || !e.text.starts_with(&start)));
    asked.map(|e| first(&e.text)).unwrap_or_default()
}

/// A ticket's sessions with their evaluations and errors, newest first.
pub fn list(root: &Path, ticket: &str, now: u64) -> Vec<Session> {
    let each = of_ticket(root, ticket).into_iter().map(|(meta, dir)| {
        let all = events(&dir);
        let running = meta.ended_at.is_none();
        let eval = evals::read(&dir);
        Session {
            running,
            asking: running && all.last().is_some_and(|e| e.event == "PermissionRequest"),
            stale: eval.as_ref().is_some_and(|e| e.status != "busy" && e.events != evals::count(&all)),
            ready: evals::ready(&meta, &all),
            eval,
            problems: problems(&all, running, now),
            about: about(&meta, &all),
            ai: meta.ai,
            path: meta.path,
            id: meta.id,
            name: meta.name,
            started_at: meta.started_at,
        }
    });
    each.collect()
}

const KEEP_MS: u64 = 60 * 24 * 3600 * 1000;
const MAX_IMAGE: u64 = 10 << 20;
const MAX_TEXT: u64 = 1 << 20;

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

pub fn check_ticket(ticket: &str) -> Result<(), String> {
    if ticket.is_empty() || !ticket.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("That ticket key is not valid.".into());
    }
    Ok(())
}

pub fn folder(root: &Path, ticket: &str, id: &str) -> Result<PathBuf, String> {
    check_ticket(ticket)?;
    uuid::Uuid::parse_str(id).map_err(|_| "That session is not known.".to_string())?;
    Ok(root.join(ticket).join(id))
}

pub fn read_meta(dir: &Path) -> Option<Meta> {
    serde_json::from_slice(&fs::read(dir.join("meta.json")).ok()?).ok()
}

fn write_meta(dir: &Path, meta: &Meta) -> Result<(), String> {
    crate::settings::store(&dir.join("meta.json"), meta)
}

pub fn create(root: &Path, ticket: &str, name: &str, path: &str, prompt: &str, ai: &str) -> Result<(String, PathBuf), String> {
    check_ticket(ticket)?;
    let id = uuid::Uuid::new_v4().to_string();
    let dir = folder(root, ticket, &id)?;
    fs::create_dir_all(dir.join("output")).map_err(|e| format!("Snow could not make a folder for this session: {e}"))?;
    let (point, before) = crate::files::snapshot(Path::new(path));
    let meta = Meta { id: id.clone(), ticket: ticket.into(), name: name.into(), path: path.into(), prompt: prompt.trim().into(), ai: ai.into(), point, before, started_at: now(), ..Default::default() };
    write_meta(&dir, &meta)?;
    Ok((id, dir))
}

pub fn ended(dir: &Path, code: u32) {
    if let Some(mut meta) = read_meta(dir) {
        meta.ended_at = Some(now());
        meta.code = Some(code);
        let _ = write_meta(dir, &meta);
    }
}

/// The sessions of a ticket, newest first.
pub fn of_ticket(root: &Path, ticket: &str) -> Vec<(Meta, PathBuf)> {
    if check_ticket(ticket).is_err() {
        return vec![];
    }
    let mut list: Vec<(Meta, PathBuf)> =
        fs::read_dir(root.join(ticket)).into_iter().flatten().flatten().filter_map(|e| Some((read_meta(&e.path())?, e.path()))).collect();
    list.sort_by(|a, b| b.0.started_at.cmp(&a.0.started_at));
    list
}

/// Run at start: no session outlives Snow, and old ones are deleted.
pub fn tidy(root: &Path) {
    for ticket in fs::read_dir(root).into_iter().flatten().flatten() {
        for entry in fs::read_dir(ticket.path()).into_iter().flatten().flatten() {
            let dir = entry.path();
            let Some(mut meta) = read_meta(&dir) else { continue };
            if now().saturating_sub(meta.started_at) > KEEP_MS {
                let _ = fs::remove_dir_all(&dir);
                continue;
            }
            evals::tidy(&dir);
            if meta.ended_at.is_none() {
                meta.ended_at = Some(meta.started_at);
                let _ = write_meta(&dir, &meta);
            }
        }
        let _ = fs::remove_dir(ticket.path()); // only if it is empty
    }
}

fn extension(file: &str) -> String {
    Path::new(file).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn image_type(file: &str) -> Option<&'static str> {
    match extension(file).as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn is_text(file: &str) -> bool {
    ["md", "txt"].contains(&extension(file).as_str())
}

/// Reads at most `max` bytes of a file that Claude wrote.
pub fn read_in(dir: &Path, file: &str, max: u64) -> Option<Vec<u8>> {
    let full = inside(dir, file).ok()?;
    if !fs::metadata(&full).ok()?.is_file() {
        return None;
    }
    let mut bytes = vec![];
    fs::File::open(full).ok()?.take(max).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

pub fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

/// "result.json", if Claude wrote one that has the expected shape.
fn result_file(output: &Path) -> Option<Value> {
    let value: Value = serde_json::from_slice(&read_in(output, "result.json", 64 * 1024)?).ok()?;
    value.is_object().then_some(value)
}

/// Reads what a picture or document is called, and when it was made.
fn item(dir: &Path, file: String) -> Option<Item> {
    let kind = if image_type(&file).is_some() {
        "shot"
    } else if is_text(&file) {
        "doc"
    } else {
        return None;
    };
    let info = fs::metadata(inside(dir, &file).ok()?).ok().filter(|m| m.is_file())?;
    let at = info.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    let mut title = Path::new(&file).file_stem().map(|s| s.to_string_lossy().replace(['-', '_'], " ")).unwrap_or_default();
    if kind == "doc" {
        let text = read_in(dir, &file, 4096).unwrap_or_default();
        if let Some(heading) = String::from_utf8_lossy(&text).lines().find_map(|l| l.strip_prefix("# ")) {
            title = clip(heading, 100);
        }
    }
    Some(Item { session: String::new(), tree: String::new(), file, kind, title, caption: String::new(), from: String::new(), at, size: info.len() })
}

/// The pictures and Markdown files among the new files of a worktree, newest
/// first. This finds what Claude made in any terminal. What a session already
/// keeps a copy of, in `kept`, is left out.
pub fn in_tree(dir: &Path, new: Vec<String>, kept: &[Item]) -> Vec<Item> {
    let name = |file: &str| Path::new(file).file_name().map(|n| n.to_os_string());
    // Other text files, such as requirements.txt, are part of the project.
    let mut list: Vec<Item> = new.into_iter().filter(|f| extension(f) != "txt").filter_map(|f| item(dir, f)).collect();
    list.retain(|i| !kept.iter().any(|k| k.size == i.size && name(&k.file) == name(&i.file)));
    list.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.file.cmp(&b.file)));
    list.truncate(200);
    for i in &mut list {
        i.tree = dir.to_string_lossy().into_owned();
    }
    list
}

pub fn outputs(root: &Path, ticket: &str) -> Vec<Item> {
    let mut list = vec![];
    for (meta, dir) in of_ticket(root, ticket) {
        let output = dir.join("output");
        let result = result_file(&output);
        let mut names: Vec<String> = fs::read_dir(&output).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        for file in names.into_iter().take(200) {
            if file == "progress.md" || file == "result.json" {
                continue;
            }
            let Some(mut found) = item(&output, file) else { continue };
            if let Some(said) = result.as_ref().filter(|_| found.kind == "shot").and_then(|r| r["screenshots"].as_array()?.iter().find(|s| s["file"] == found.file.as_str())) {
                if let Some(t) = said["title"].as_str().filter(|t| !t.trim().is_empty()) {
                    found.title = clip(t, 100);
                }
                found.caption = clip(said["caption"].as_str().unwrap_or_default(), 500);
            }
            (found.session, found.from) = (meta.id.clone(), meta.name.clone());
            list.push(found);
        }
    }
    list
}

/// How far a reproduce run has come.
pub fn report(root: &Path, ticket: &str, id: &str) -> Result<Report, String> {
    let dir = folder(root, ticket, id)?;
    let meta = read_meta(&dir).ok_or("That session is no longer kept.")?;
    let output = dir.join("output");
    let progress = String::from_utf8_lossy(&read_in(&output, "progress.md", 16 * 1024).unwrap_or_default())
        .lines()
        .filter_map(|l| {
            let l = l.trim().trim_start_matches(['-', '*', ' ']);
            let (state, text) = l.split_once(':')?;
            match state.to_ascii_lowercase().as_str() {
                "done" => Some(Line { done: true, text: clip(text, 160) }),
                "now" => Some(Line { done: false, text: clip(text, 160) }),
                _ => None,
            }
        })
        .take(30)
        .collect();
    let result = result_file(&output).and_then(|r| {
        Some(Outcome {
            happened: r["happened"].as_bool()?,
            summary: clip(r["summary"].as_str().unwrap_or_default(), 1000),
            screenshots: outputs(root, ticket).iter().filter(|i| i.session == id && i.kind == "shot").count() as u32,
        })
    });
    Ok(Report { running: meta.ended_at.is_none(), progress, result })
}

fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (*b as u32) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() { ABC[(n >> (18 - 6 * i)) as usize & 63] as char } else { '=' });
        }
    }
    out
}

/// The full path of one picture or document in `dir`: the output folder of a
/// session, or a worktree.
pub fn output_file(dir: &Path, file: &str) -> Result<PathBuf, String> {
    if image_type(file).is_none() && !is_text(file) {
        return Err("Snow shows images and text documents only.".into());
    }
    let full = inside(dir, file)?;
    if !fs::metadata(&full).is_ok_and(|m| m.is_file()) {
        return Err("That file is no longer there.".into());
    }
    Ok(full)
}

/// A document as text, or an image as a "data:" address.
pub fn read_output(dir: &Path, file: &str) -> Result<String, String> {
    let full = output_file(dir, file)?;
    let size = fs::metadata(&full).map_err(|e| e.to_string())?.len();
    let image = image_type(file);
    if size > if image.is_some() { MAX_IMAGE } else { MAX_TEXT } {
        return Err("This file is too large to show. Open the folder to see it.".into());
    }
    let bytes = fs::read(full).map_err(|e| e.to_string())?;
    Ok(match image {
        Some(kind) => format!("data:{kind};base64,{}", base64(&bytes)),
        None => String::from_utf8_lossy(&bytes).into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_errors_and_long_waits() {
        let tmp = tempfile::tempdir().unwrap();
        let (_, dir) = create(tmp.path(), "PAY-1", "Write the code", "/w", "Do it", "claude").unwrap();
        let lines = [
            r#"{"at":1000,"event":"PostToolUseFailure","tool":"Bash","command":"npm test","error":"Exit code 1\nboom"}"#,
            r#"{"at":2000,"event":"PostToolUseFailure","tool":"Bash","command":"npm test","error":"Exit code 1\nbang"}"#,
            r#"{"at":3000,"event":"PostToolUseFailure","tool":"Bash","command":"sleep 9","error":"stopped","interrupted":true}"#,
            r#"{"at":4000,"event":"PermissionRequest","tool":"Bash","command":"make db"}"#,
            r#"{"at":364000,"event":"PostToolUse","tool":"Bash"}"#,
            r#"{"at":365000,"event":"PermissionRequest","tool":"Bash","command":"ls"}"#,
            r#"{"at":366000,"event":"PostToolUse","tool":"Bash"}"#,
            "half a li",
            r#"{"at":400000,"event":"PermissionRequest","tool":"Write","command":"/w/a"}"#,
        ];
        fs::write(dir.join("events.jsonl"), lines.join("\n")).unwrap();
        let found = list(tmp.path(), "PAY-1", 401_000).remove(0);
        let seen: Vec<_> = found.problems.iter().map(|p| (p.title.as_str(), p.chip.as_str())).collect();
        assert_eq!(seen, [("Claude waited for permission to run `make db`", "Waited 6 min"), ("`npm test` failed", "Failed 2 times")]);
        assert_eq!(found.problems[1].log, "$ npm test\nExit code 1\nbang");
        assert!(found.asking && found.running && found.ready && found.eval.is_none());
        ended(&dir, 0);
        assert!(!list(tmp.path(), "PAY-1", 900_000)[0].asking);
        let hooks = hook_settings(Path::new("/a b/snowd"), Path::new("/it's/1"));
        assert_eq!(hooks["hooks"]["Stop"][0]["hooks"][0]["args"][0], "hook");
        #[cfg(unix)]
        assert_eq!(hooks["statusLine"]["command"], r"'/a b/snowd' status '/it'\''s/1'");
    }

    #[test]
    fn keeps_and_guards_what_a_session_made() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sessions");
        let (id, dir) = create(&root, "PAY-1", "Reproduce", "/w", "Do it", "claude").unwrap();
        let out = dir.join("output");
        fs::write(out.join("plan.md"), "intro\n# The plan\n").unwrap();
        fs::write(out.join("refund-page.png"), b"abcd").unwrap();
        fs::write(out.join("progress.md"), "done: The api is running\n- now: Refunding\nnoise\n").unwrap();
        fs::write(out.join("run.sh"), "x").unwrap();
        fs::write(tmp.path().join("secret.md"), "secret").unwrap();

        let r = report(&root, "PAY-1", &id).unwrap();
        assert!(r.running && r.result.is_none() && r.progress.len() == 2 && r.progress[0].done && !r.progress[1].done);
        fs::write(out.join("result.json"), r#"{"happened":true,"summary":"Off by a cent","screenshots":[{"file":"refund-page.png","title":"Refund page","caption":"$9.99"}]}"#).unwrap();
        let r = report(&root, "PAY-1", &id).unwrap().result.unwrap();
        assert_eq!((r.happened, r.summary.as_str(), r.screenshots), (true, "Off by a cent", 1));

        let items = outputs(&root, "PAY-1");
        let seen: Vec<_> = items.iter().map(|i| (i.kind, i.title.as_str(), i.caption.as_str())).collect();
        assert_eq!(seen, [("doc", "The plan", ""), ("shot", "Refund page", "$9.99")]);
        assert_eq!(read_output(&out, "refund-page.png").unwrap(), "data:image/png;base64,YWJjZA==");
        for bad in ["../meta.json", "../../../../secret.md", "run.sh", "result.json"] {
            assert!(read_output(&out, bad).is_err(), "{bad}");
        }
        assert!(folder(&root, "../PAY-1", &id).is_err() && folder(&root, "PAY-1", "..").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(tmp.path().join("secret.md"), out.join("leak.md")).unwrap();
            assert!(read_output(&out, "leak.md").is_err() && outputs(&root, "PAY-1").len() == 2);
        }
        // What Claude left in the worktree, without what the session has already.
        let tree = tmp.path().join("tree");
        fs::create_dir_all(tree.join("docs")).unwrap();
        fs::write(tree.join("docs/notes.md"), "# My notes\n").unwrap();
        fs::write(tree.join("refund-page.png"), b"abcd").unwrap();
        fs::write(tree.join("other.png"), b"abcd").unwrap();
        fs::write(tree.join("requirements.txt"), "x").unwrap();
        let new = ["docs/notes.md", "refund-page.png", "other.png", "requirements.txt", "gone.md", "../secret.md"].map(String::from).to_vec();
        let mut seen: Vec<_> = in_tree(&tree, new, &items).into_iter().map(|i| (i.file, i.title, i.session)).collect();
        seen.sort();
        assert_eq!(seen, [("docs/notes.md", "My notes", ""), ("other.png", "other", "")].map(|(a, b, c)| (a.to_string(), b.to_string(), c.to_string())));
        assert!(read_output(&tree, "docs/notes.md").is_ok() && read_output(&tree, "../secret.md").is_err());
        // Broken results are passed over.
        fs::write(out.join("result.json"), r#"{"happened":"yes"}"#).unwrap();
        assert!(report(&root, "PAY-1", &id).unwrap().result.is_none());

        tidy(&root);
        assert!(!report(&root, "PAY-1", &id).unwrap().running);
        let mut old = read_meta(&dir).unwrap();
        old.started_at = 0;
        write_meta(&dir, &old).unwrap();
        tidy(&root);
        assert!(!dir.exists());
    }
}
