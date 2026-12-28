//! Evaluates Claude's sessions by itself: once a session ends, or once Claude
//! has finished and nobody has written to it for a while. Plain rules check the
//! errors and the tests. Claude judges the rest from what was recorded.

use crate::{
    files,
    sessions::{self, clip, first, Event, Meta, Problem},
    settings,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Check {
    /// "asked", "tests", "scope", "rules" or "errors".
    pub id: String,
    /// "pass", "partly", "fail" or "none".
    pub result: String,
    pub reason: String,
    pub evidence: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Eval {
    /// "busy", "ready" or "failed".
    pub status: String,
    pub at: u64,
    /// How much had happened in the session by then.
    pub events: usize,
    pub summary: String,
    pub checks: Vec<Check>,
    pub error: String,
}

/// What is being watched and evaluated now.
#[derive(Default)]
pub struct Runner {
    /// Sessions whose terminal is open, by id, with their ticket.
    pub open: Mutex<BTreeMap<String, String>>,
    busy: Mutex<BTreeSet<String>>,
    /// Held during an evaluation, so that they run one after another.
    turn: Mutex<()>,
    /// Snow is closing, so no new evaluation may start.
    pub closing: AtomicBool,
}

/// How long Claude must be done before a session that is still open counts as finished.
const QUIET_MS: u64 = 5 * 60_000;

fn file(dir: &Path) -> PathBuf {
    dir.join("eval.json")
}

pub fn read(dir: &Path) -> Option<Eval> {
    serde_json::from_slice(&fs::read(file(dir)).ok()?).ok()
}

/// Run at start: an evaluation that Snow's end cut off counts as not made.
pub fn tidy(dir: &Path) {
    if read(dir).is_some_and(|e| e.status == "busy") {
        let _ = fs::remove_file(file(dir));
    }
}

/// The end of a session is not something that happened in it.
pub fn count(all: &[Event]) -> usize {
    all.iter().filter(|e| e.event != "SessionEnd").count()
}

/// Sessions from before evaluations have no prompt, and an empty one has no work.
pub fn ready(meta: &Meta, all: &[Event]) -> bool {
    !meta.prompt.is_empty() && all.iter().any(|e| !["SessionEnd", "UserPromptSubmit"].contains(&e.event.as_str()))
}

/// Whether Snow should evaluate this session now, without being asked.
fn due(meta: &Meta, all: &[Event], eval: Option<&Eval>, now: u64) -> bool {
    let done =
        meta.ended_at.is_some() || all.last().is_some_and(|e| ["Stop", "StopFailure"].contains(&e.event.as_str()) && now.saturating_sub(e.at) >= QUIET_MS);
    done && ready(meta, all) && eval.is_none_or(|e| e.status != "busy" && e.events != count(all))
}

fn check(id: &str, result: &str, reason: String, evidence: String) -> Check {
    Check { id: id.into(), result: result.into(), reason, evidence }
}

fn errors_check(all: &[Event], problems: &[Problem]) -> Check {
    let last = all.iter().rev().find(|e| !["SessionEnd", "UserPromptSubmit"].contains(&e.event.as_str()));
    if let Some(e) = last.filter(|e| e.event == "StopFailure") {
        return check("errors", "fail", "Claude stopped with an error, so it did not finish.".into(), first(&e.error));
    }
    let Some(worst) = problems.iter().find(|p| p.chip.starts_with("Waited")).or(problems.iter().max_by_key(|p| p.count)) else {
        return check("errors", "pass", "No command failed, and Claude did not wait long for you.".into(), String::new());
    };
    let evidence = format!("{}: {}", worst.title, worst.chip.to_lowercase());
    if worst.count >= 3 || worst.chip.starts_with("Waited") {
        return check("errors", "partly", "Claude lost time on the errors below.".into(), evidence);
    }
    check("errors", "pass", "Some commands failed, but Claude went on after them.".into(), evidence)
}

/// The last test run, if its exit code says enough. With a pipe or in the
/// background, the code is not that of the tests, so Claude reads the output.
fn tests_check(all: &[Event]) -> Option<Check> {
    let Some(e) = all.iter().rev().find(|e| e.test && !e.interrupted && e.event.starts_with("PostToolUse")) else {
        return Some(check("tests", "none", "No tests ran in this session.".into(), String::new()));
    };
    let plain = e.command.replace("&&", "");
    if e.background || plain.trim().contains(['|', ';', '&', '\n', '…']) {
        return None;
    }
    Some(match e.event.as_str() {
        "PostToolUse" => check("tests", "pass", "The last test run passed.".into(), e.command.clone()),
        _ => check("tests", "fail", "The last test run ended with an error.".into(), format!("$ {}\n{}", e.command, clip(&e.error, 600))),
    })
}

/// What Claude ran, one line each. The newest 300 are enough to judge by.
fn commands(all: &[Event]) -> String {
    let lines: Vec<String> = all
        .iter()
        .filter(|e| e.event.starts_with("PostToolUse"))
        .map(|e| {
            let end = match e.event.as_str() {
                "PostToolUse" => "worked".to_string(),
                _ if e.interrupted => "stopped by the user".into(),
                _ => format!("failed: {}", clip(&e.error, 200).replace('\n', " ")),
            };
            let output = if e.test && !e.text.is_empty() { format!("\n  end of its output: {}", e.text.replace('\n', "\n  ")) } else { String::new() };
            format!("- {} {}: {end}{output}", e.tool, clip(&e.command, 200).replace('\n', " "))
        })
        .collect();
    lines[lines.len().saturating_sub(300)..].join("\n")
}

/// The rules that Claude Code reads by itself, from the project and the user.
fn rules(dir: &Path, claude: &Path) -> String {
    let mut found = vec![];
    for name in ["CLAUDE.md", ".claude/CLAUDE.md"] {
        if let Ok(text) = files::read_file(dir, name) {
            found.push(format!("{name}:\n{}", clip(&text, 12_000)));
        }
    }
    if let Ok(text) = fs::read_to_string(claude.join("CLAUDE.md")) {
        found.push(format!("~/.claude/CLAUDE.md:\n{}", clip(&text, 12_000)));
    }
    found.join("\n\n")
}

fn documents(record: &Path) -> String {
    let output = record.join("output");
    let mut names: Vec<String> = fs::read_dir(&output).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    let texts = names.iter().take(30).map(|name| {
        let text = if [".md", ".txt", ".json"].iter().any(|end| name.ends_with(end)) { sessions::read_in(&output, name, 8000) } else { None };
        format!("{name}\n{}", String::from_utf8_lossy(&text.unwrap_or_default()))
    });
    texts.collect::<Vec<_>>().join("\n\n")
}

/// Everything that Claude needs to judge a session.
fn facts(meta: &Meta, record: &Path, all: &[Event], claude: &Path) -> Value {
    let dir = Path::new(&meta.path);
    // Claude Code reports the first prompt too, with what Snow added to it.
    let start: String = meta.prompt.chars().take(100).collect();
    let later = all.iter().filter(|e| e.event == "UserPromptSubmit" && !e.text.starts_with(&start)).map(|e| e.text.clone());
    let mut asked: Vec<String> = later.collect();
    asked = asked.split_off(asked.len().saturating_sub(20));
    asked.insert(0, meta.prompt.clone());
    let (changes, long) = files::since(dir, &meta.point, &meta.before).unwrap_or_else(|_| ("Snow could not read what changed.".into(), true));
    json!({
        "step": meta.name, "asked": asked, "commands": commands(all), "changes": changes, "cut": long,
        "documents": documents(record), "rules": rules(dir, claude),
        "last": all.iter().rev().find(|e| e.event == "Stop").map(|e| e.text.clone()).unwrap_or_default(),
    })
}

fn judge(meta: &Meta, record: &Path, all: &[Event], claude: &Path, call: impl FnOnce(Value) -> Result<Value, String>) -> Result<Eval, String> {
    let said = call(json!({ "path": meta.path, "key": meta.ticket, "session": facts(meta, record, all, claude) }))?;
    let from = |id: &str| {
        let text = |name: &str| said[id][name].as_str().unwrap_or_default().to_string();
        check(id, &text("result"), text("reason"), text("evidence"))
    };
    let problems = sessions::problems(all, false, sessions::now());
    Ok(Eval {
        status: "ready".into(),
        summary: said["summary"].as_str().unwrap_or_default().into(),
        checks: vec![from("asked"), tests_check(all).unwrap_or_else(|| from("tests")), from("scope"), from("rules"), errors_check(all, &problems)],
        ..Default::default()
    })
}

impl Runner {
    /// Evaluates a session and saves the result with it. `forced` is for the
    /// button; without it, only a finished session with new work is evaluated.
    pub fn evaluate(&self, record: &Path, claude: &Path, forced: bool, call: impl FnOnce(Value) -> Result<Value, String>) -> Result<(), String> {
        let meta = sessions::read_meta(record).ok_or("That session is no longer kept.")?;
        let all = sessions::events(record);
        if self.closing.load(Ordering::Relaxed) || !(forced || due(&meta, &all, read(record).as_ref(), sessions::now())) {
            return Ok(());
        }
        if !ready(&meta, &all) {
            return Err("Snow has no record of what Claude did in this session, so there is nothing to evaluate.".into());
        }
        if !self.busy.lock().unwrap().insert(meta.id.clone()) {
            return Ok(());
        }
        let result = self.work(&meta, record, &all, claude, call);
        self.busy.lock().unwrap().remove(&meta.id);
        result
    }

    fn work(&self, meta: &Meta, record: &Path, all: &[Event], claude: &Path, call: impl FnOnce(Value) -> Result<Value, String>) -> Result<(), String> {
        let events = count(all);
        settings::store(&file(record), &Eval { status: "busy".into(), at: sessions::now(), events, ..Default::default() })?;
        let _turn = self.turn.lock().unwrap_or_else(|e| e.into_inner());
        let mut eval = judge(meta, record, all, claude, call).unwrap_or_else(|error| Eval { status: "failed".into(), error, ..Default::default() });
        (eval.at, eval.events) = (sessions::now(), events);
        settings::store(&file(record), &eval)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git;

    fn event(at: u64, event: &str, command: &str) -> Event {
        Event { at, event: event.into(), tool: "Bash".into(), command: command.into(), test: command.contains("test"), ..Default::default() }
    }

    #[test]
    fn knows_when_a_session_is_finished() {
        let mut meta = Meta { prompt: "Do it".into(), ..Default::default() };
        let mut all = vec![event(1000, "PostToolUse", "ls"), event(2000, "Stop", "")];
        assert!(!due(&meta, &all, None, 3000), "Claude may get an answer soon");
        assert!(due(&meta, &all, None, 2000 + QUIET_MS));
        let eval = Eval { status: "ready".into(), events: 2, ..Default::default() };
        assert!(!due(&meta, &all, Some(&eval), 2000 + QUIET_MS), "it was evaluated already");
        all.push(event(3000, "SessionEnd", ""));
        meta.ended_at = Some(3000);
        assert!(!due(&meta, &all, Some(&eval), 3000), "ending adds no work");
        assert!(due(&meta, &all, Some(&Eval { events: 1, ..eval }), 3000));
        assert!(!due(&meta, &[event(1, "UserPromptSubmit", ""), event(2, "SessionEnd", "")], None, 3000), "nothing happened");
        all.truncate(1);
        meta.ended_at = None;
        assert!(!due(&meta, &all, None, 9 * QUIET_MS), "Claude is still working");
    }

    #[test]
    fn checks_tests_and_errors_by_rule() {
        let result = |all: &[Event]| tests_check(all).map(|c| c.result);
        assert_eq!(result(&[event(1, "PostToolUse", "ls")]).unwrap(), "none");
        assert_eq!(result(&[event(1, "PostToolUseFailure", "npm test"), event(2, "PostToolUse", "cd a && npm test")]).unwrap(), "pass");
        assert_eq!(result(&[event(1, "PostToolUse", "npm test"), event(2, "PostToolUseFailure", "npm test")]).unwrap(), "fail");
        assert_eq!(result(&[event(1, "PostToolUse", "npm test | tail")]), None);
        assert_eq!(result(&[Event { background: true, ..event(1, "PostToolUse", "npm test") }]), None);

        let result = |all: &[Event]| errors_check(all, &sessions::problems(all, false, 0)).result;
        assert_eq!(result(&[event(1, "PostToolUse", "ls")]), "pass");
        assert_eq!(result(&[event(1, "PostToolUseFailure", "x"), event(2, "Stop", "")]), "pass");
        assert_eq!(result(&[event(1, "PostToolUseFailure", "x"), event(2, "PostToolUseFailure", "x"), event(3, "PostToolUseFailure", "x")]), "partly");
        assert_eq!(result(&[event(1, "PermissionRequest", "x"), event(90_000, "PostToolUse", "x")]), "partly");
        assert_eq!(result(&[event(1, "StopFailure", ""), event(2, "SessionEnd", "")]), "fail");
    }

    #[test]
    fn evaluates_a_session_once_and_keeps_the_result() {
        let tmp = tempfile::tempdir().unwrap();
        let tree = tmp.path().join("w");
        fs::create_dir(&tree).unwrap();
        git::git(&tree, &["init", "-q", "-b", "main"]).unwrap();
        for (k, v) in [("user.name", "Test"), ("user.email", "t@example.test"), ("commit.gpgsign", "false")] {
            git::git(&tree, &["config", k, v]).unwrap();
        }
        fs::write(tree.join("CLAUDE.md"), "Use tabs.\n").unwrap();
        git::git(&tree, &["add", "."]).unwrap();
        git::git(&tree, &["commit", "-q", "-m", "First"]).unwrap();
        let (id, record) = sessions::create(&tmp.path().join("s"), "PAY-1", "Write the code", tree.to_str().unwrap(), "Add a limit", "claude").unwrap();
        fs::write(tree.join("limit.go"), "const Limit = 5\n").unwrap();
        fs::write(record.join("output/plan.md"), "# Plan\n").unwrap();
        let lines = [
            r#"{"at":1,"event":"UserPromptSubmit","text":"Add a limit\n\nCommit your work"}"#,
            r#"{"at":2,"event":"UserPromptSubmit","text":"Make it 5"}"#,
            r#"{"at":3,"event":"PostToolUse","tool":"Bash","command":"go test ./... | tail","test":true,"text":"ok pay 0.1s"}"#,
            r#"{"at":4,"event":"Stop","text":"All done"}"#,
        ];
        fs::write(record.join("events.jsonl"), lines.join("\n")).unwrap();
        sessions::ended(&record, 0);

        let runner = Runner::default();
        let good = json!({ "result": "pass", "reason": "r", "evidence": "limit.go:1" });
        let mut sent = Value::Null;
        let answer = |sent: &mut Value, p: Value| {
            *sent = p;
            Ok(json!({ "summary": "Added a limit.", "asked": good, "tests": good, "scope": good, "rules": good }))
        };
        runner.evaluate(&record, tmp.path(), false, |p| answer(&mut sent, p)).unwrap();
        let s = &sent["session"];
        assert_eq!(s["asked"], json!(["Add a limit", "Make it 5"]));
        assert_eq!((s["last"].as_str().unwrap(), s["cut"].as_bool().unwrap()), ("All done", false));
        for (name, want) in [("changes", "+const Limit = 5"), ("rules", "Use tabs."), ("documents", "# Plan"), ("commands", "ok pay 0.1s")] {
            assert!(s[name].as_str().unwrap().contains(want), "{name}: {}", s[name]);
        }
        let seen = sessions::list(&tmp.path().join("s"), "PAY-1", 10).remove(0);
        let eval = seen.eval.unwrap();
        assert_eq!((seen.id, eval.status.as_str(), eval.checks.len(), seen.stale), (id, "ready", 5, false));

        runner.evaluate(&record, tmp.path(), false, |_| panic!("nothing is new")).unwrap();
        runner.evaluate(&record, tmp.path(), true, |_| Err("no answer".into())).unwrap();
        assert_eq!(read(&record).unwrap().error, "no answer");
        runner.closing.store(true, Ordering::Relaxed);
        runner.evaluate(&record, tmp.path(), true, |_| panic!("Snow is closing")).unwrap();
    }
}
