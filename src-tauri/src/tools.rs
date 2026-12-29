//! Finds Claude Code and Codex, and prepares how they are started.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

/// The PATH from the user's shell. Apps opened from a dock or menu often get a
/// shorter one, which would hide programs such as claude and node.
#[cfg(unix)]
pub fn shell_path() -> String {
    use std::{
        process::{Command, Stdio},
        sync::mpsc,
        time::Duration,
    };
    let current = std::env::var("PATH").unwrap_or_default();
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let out = Command::new(shell).args(["-ilc", "printf '\\n__SNOW__%s__SNOW__' \"$PATH\""]).stdin(Stdio::null()).stderr(Stdio::null()).output();
        let _ = tx.send(out);
    });
    let text = match rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(out)) => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => return current,
    };
    match text.split("__SNOW__").nth(1) {
        Some(p) if !p.is_empty() => p.to_string(),
        _ => current,
    }
}

#[cfg(windows)]
pub fn shell_path() -> String {
    std::env::var("PATH").unwrap_or_default()
}

pub fn find(path: &str) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    for name in ["claude", "codex"] {
        if let Ok(p) = which::which_in(name, Some(path), std::env::temp_dir()) {
            found.insert(name.to_string(), p.to_string_lossy().into_owned());
        }
    }
    found
}

/// Names of environment variables that would make an AI program bill an API key.
pub const KEY_NAMES: [&str; 4] = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"];

#[derive(Debug, PartialEq)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<String>,
}

/// What a step needs beyond its prompt.
pub struct Run<'a> {
    pub id: &'a str,
    /// The only folder outside the worktree that the AI may write to.
    pub output: &'a Path,
    /// Hooks that record what happens, added to the user's own settings.
    pub settings: &'a Path,
    /// A run that reproduces a ticket's issue in the running app.
    pub reproduce: bool,
    /// Claude in Chrome works with a plan sign-in only.
    pub chrome: bool,
}

/// What the user talks about in the terminal of a task.
pub struct Talk<'a> {
    pub prompt: &'a str,
    /// Goes on from a copy of this session, so that the old one stays as it is.
    pub resume: Option<&'a str>,
}

fn additions(run: &Run) -> String {
    let out = run.output.display();
    if !run.reproduce {
        return format!(
            "Commit your work when it is ready. Do not push, open pull requests or post messages: I do that in Snow.\n\
             Save any plan, report or other document as a Markdown file in {out}.\n\
             Save screenshots and other pictures for me to look at there too. If a tool saves one elsewhere, copy it there."
        );
    }
    format!(
        "Do not commit or push anything, and do not post messages.\n\
         - Use your browser tools. If you have none, use Playwright through npx, with its script in {out}.\n\
         - Save each screenshot in {out}. If a tool saves it elsewhere, copy it there.\n\
         - Keep {out}/progress.md up to date, one line per step: \"done: …\" or \"now: …\".\n\
         - When finished, write {out}/result.json: {{\"happened\": true, \"summary\": \"…\", \"screenshots\": [{{\"file\": \"…\", \"title\": \"…\", \"caption\": \"…\"}}]}}.\n\
         - Stop the services that you started."
    )
}

/// A permission rule that lets Claude write its documents without asking.
fn edit_rule(dir: &Path) -> String {
    let mut path = dir.to_string_lossy().replace('\\', "/");
    // "C:/x" is written "//c/x" in a rule, and "/x" is written "//x".
    if path.as_bytes().get(1) == Some(&b':') {
        path = format!("/{}{}", path[..1].to_lowercase(), &path[2..]);
    }
    format!("Edit(/{path}/**)")
}

/// How to open a workflow step in a terminal. Pushing is left to Snow's own
/// button: Claude Code is told not to push, and Codex's sandbox has no network.
pub fn step(ai: &str, tools: &BTreeMap<String, String>, prompt: &str, run: &Run) -> Result<Launch, String> {
    let program = program(ai, tools)?;
    let prompt = format!("{}\n\n{}", prompt.trim(), additions(run));
    if prompt.starts_with('-') {
        return Err("A prompt cannot start with a dash.".into());
    }
    // A .cmd file on Windows goes through a command line that could run parts of the prompt.
    let ext = program.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if ext == "cmd" || ext == "bat" {
        return Err("Snow needs the version of this program that is installed with its own installer, not with npm.".into());
    }
    let output = run.output.to_string_lossy().into_owned();
    let args = if ai == "codex" {
        vec!["--sandbox".into(), "workspace-write".into(), "--add-dir".into(), output, prompt]
    } else {
        let mut args = vec![prompt, "--disallowedTools".into(), "Bash(git push),Bash(git push *)".into()];
        args.extend(["--settings".into(), run.settings.to_string_lossy().into_owned(), "--session-id".into(), run.id.into(), "--add-dir".into(), output, "--allowedTools".into(), edit_rule(run.output)]);
        if run.chrome {
            args.push("--chrome".into());
        }
        args
    };
    Ok(Launch { program, args })
}

/// How to open a terminal in which the user talks with the AI about a task.
pub fn talk(ai: &str, tools: &BTreeMap<String, String>, talk: &Talk, run: &Run) -> Result<Launch, String> {
    let mut launch = step(ai, tools, talk.prompt, run)?;
    let at = if ai == "codex" { launch.args.len() - 1 } else { 0 };
    let out = run.output.display();
    let rules = format!(
        "This is about one of my own tasks. Do not push, open pull requests or post messages. \
         When I ask you to save something with this task, write it as a Markdown file in {out}."
    );
    if ai == "codex" {
        launch.args[at] = format!("{}\n\n{rules}", talk.prompt.trim());
        return Ok(launch);
    }
    launch.args[at] = talk.prompt.trim().into();
    if let Some(id) = talk.resume {
        uuid::Uuid::parse_str(id).map_err(|_| "That session is not known.".to_string())?;
        if talk.prompt.trim().is_empty() {
            launch.args.remove(at);
        }
        launch.args.extend(["--resume".into(), id.into(), "--fork-session".into()]);
    }
    launch.args.extend(["--append-system-prompt".into(), rules]);
    Ok(launch)
}

pub fn login(ai: &str, tools: &BTreeMap<String, String>) -> Result<Launch, String> {
    let args = if ai == "codex" { vec!["login".into()] } else { vec!["auth".into(), "login".into()] };
    Ok(Launch { program: program(ai, tools)?, args })
}

fn program(ai: &str, tools: &BTreeMap<String, String>) -> Result<PathBuf, String> {
    let (key, title) = if ai == "codex" { ("codex", "Codex") } else { ("claude", "Claude Code") };
    tools.get(key).map(PathBuf::from).ok_or(format!("{title} was not found on this computer. Install it, then restart Snow."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tools(p: &str) -> BTreeMap<String, String> {
        [("claude".to_string(), p.to_string()), ("codex".to_string(), p.to_string())].into()
    }

    fn run() -> Run<'static> {
        Run { id: "0b0e7a3e-0000-4000-8000-000000000000", output: Path::new("/data/out"), settings: Path::new("/data/s.json"), reproduce: false, chrome: false }
    }

    #[test]
    fn a_step_never_pushes() {
        let l = step("claude", &tools("/bin/claude"), " Fix PAY-1; $(rm x) ", &run()).unwrap();
        assert!(l.args[0].starts_with("Fix PAY-1; $(rm x)\n"), "the prompt is one argument");
        assert!(l.args[0].contains("in /data/out.\n") && l.args[0].contains("Save screenshots"));
        assert!(l.args[2].contains("git push"));
        assert_eq!(l.args[3..], ["--settings", "/data/s.json", "--session-id", run().id, "--add-dir", "/data/out", "--allowedTools", "Edit(//data/out/**)"]);
        let codex = step("codex", &tools("/bin/codex"), "Fix", &run()).unwrap();
        assert_eq!(codex.args[..4], ["--sandbox", "workspace-write", "--add-dir", "/data/out"]);
        let repro = step("claude", &tools("/bin/claude"), "Reproduce it", &Run { reproduce: true, chrome: true, ..run() }).unwrap();
        assert!(repro.args[0].contains("result.json") && !repro.args[0].contains("Commit your work"));
        assert_eq!(repro.args.last().unwrap(), "--chrome");
        assert_eq!(edit_rule(Path::new("C:\\Users\\q\\out")), "Edit(//c/Users/q/out/**)");
    }

    #[test]
    fn a_talk_continues_from_a_copy() {
        let id = "0b0e7a3e-0000-4000-8000-000000000001";
        let new = talk("claude", &tools("/bin/claude"), &Talk { prompt: "Help me", resume: None }, &run()).unwrap();
        assert!(new.args[0] == "Help me" && new.args[2].contains("git push") && new.args.last().unwrap().contains("in /data/out."));
        let old = talk("claude", &tools("/bin/claude"), &Talk { prompt: "", resume: Some(id) }, &run()).unwrap();
        assert_eq!(old.args[0], "--disallowedTools");
        assert!(old.args.windows(3).any(|w| w == ["--resume", id, "--fork-session"]));
        assert!(talk("claude", &tools("/bin/claude"), &Talk { prompt: "x", resume: Some("--continue") }, &run()).is_err());
        let codex = talk("codex", &tools("/bin/codex"), &Talk { prompt: "Help me", resume: None }, &run()).unwrap();
        assert!(codex.args.len() == 5 && codex.args[4].starts_with("Help me\n"));
    }

    #[test]
    fn risky_starts_are_refused() {
        assert!(step("claude", &tools("/bin/claude"), "--dangerously-skip-permissions", &run()).is_err());
        assert!(step("claude", &tools("C:/npm/claude.CMD"), "Fix", &run()).is_err());
        assert!(step("claude", &BTreeMap::new(), "Fix", &run()).unwrap_err().contains("not found"));
    }
}
