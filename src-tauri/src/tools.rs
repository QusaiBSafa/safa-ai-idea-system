//! Finds Claude Code and Codex, and prepares how they are started.

use std::{collections::BTreeMap, path::PathBuf};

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
        let out = Command::new(shell).args(["-ilc", "printf '\\n__SAFA__%s__SAFA__' \"$PATH\""]).stdin(Stdio::null()).stderr(Stdio::null()).output();
        let _ = tx.send(out);
    });
    let text = match rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(out)) => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => return current,
    };
    match text.split("__SAFA__").nth(1) {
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

/// How to open a workflow step in a terminal. Pushing is left to Safa's own
/// button: Claude Code is told not to push, and Codex's sandbox has no network.
pub fn step(ai: &str, tools: &BTreeMap<String, String>, prompt: &str) -> Result<Launch, String> {
    let program = program(ai, tools)?;
    let prompt = format!("{}\n\nCommit your work when it is ready. Do not push, open pull requests or post messages: I do that in Safa.", prompt.trim());
    if prompt.starts_with('-') {
        return Err("A prompt cannot start with a dash.".into());
    }
    // A .cmd file on Windows goes through a command line that could run parts of the prompt.
    let ext = program.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if ext == "cmd" || ext == "bat" {
        return Err("Safa needs the version of this program that is installed with its own installer, not with npm.".into());
    }
    let args = if ai == "codex" {
        vec!["--sandbox".into(), "workspace-write".into(), prompt]
    } else {
        vec![prompt, "--disallowedTools".into(), "Bash(git push),Bash(git push *)".into()]
    };
    Ok(Launch { program, args })
}

pub fn login(ai: &str, tools: &BTreeMap<String, String>) -> Result<Launch, String> {
    let args = if ai == "codex" { vec!["login".into()] } else { vec!["auth".into(), "login".into()] };
    Ok(Launch { program: program(ai, tools)?, args })
}

fn program(ai: &str, tools: &BTreeMap<String, String>) -> Result<PathBuf, String> {
    let (key, title) = if ai == "codex" { ("codex", "Codex") } else { ("claude", "Claude Code") };
    tools.get(key).map(PathBuf::from).ok_or(format!("{title} was not found on this computer. Install it, then restart Safa."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tools(p: &str) -> BTreeMap<String, String> {
        [("claude".to_string(), p.to_string()), ("codex".to_string(), p.to_string())].into()
    }

    #[test]
    fn a_step_never_pushes() {
        let l = step("claude", &tools("/bin/claude"), " Fix PAY-1; $(rm x) ").unwrap();
        assert!(l.args[0].starts_with("Fix PAY-1; $(rm x)\n"), "the prompt is one argument");
        assert!(l.args[2].contains("git push"));
        assert_eq!(step("codex", &tools("/bin/codex"), "Fix").unwrap().args[1], "workspace-write");
    }

    #[test]
    fn risky_starts_are_refused() {
        assert!(step("claude", &tools("/bin/claude"), "--dangerously-skip-permissions").is_err());
        assert!(step("claude", &tools("C:/npm/claude.CMD"), "Fix").is_err());
        assert!(step("claude", &BTreeMap::new(), "Fix").unwrap_err().contains("not found"));
    }
}
