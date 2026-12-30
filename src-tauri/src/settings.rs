//! Settings in a plain file, tokens in the system keychain.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, fs, path::Path};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub ai: String,
    /// "plan" or "key", for the AI in use. The other AI has its own.
    pub ai_auth: String,
    pub other_auth: String,
    pub schedule: String,
    pub daily_at: String,
    pub auto_switch: bool,
    pub jira: Site,
    pub bitbucket: Site,
    pub repos: Vec<Repo>,
    pub review: Review,
    pub auto_review: AutoReview,
    /// What the user switched off, such as "reviews" or "evals".
    pub hidden: Vec<String>,
    /// What the user wants in each suggested workflow, in their own words.
    pub workflow: String,
    /// Folders that the user chose for reviews, by "host:owner/name".
    pub review_folders: BTreeMap<String, String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            ai: "claude".into(),
            ai_auth: "plan".into(),
            other_auth: "plan".into(),
            schedule: "hourly".into(),
            daily_at: "09:00".into(),
            auto_switch: true,
            jira: Site::default(),
            bitbucket: Site::default(),
            repos: vec![],
            review: Review::default(),
            auto_review: AutoReview::default(),
            hidden: vec![],
            workflow: String::new(),
            review_folders: BTreeMap::new(),
        }
    }
}

impl Settings {
    pub fn hides(&self, name: &str) -> bool {
        self.hidden.iter().any(|h| h == name)
    }
}

/// How a pull request is reviewed, unless the user changes it for one review.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Review {
    pub model: String,
    pub effort: String,
    /// "terminal" for a summary, or "comments".
    pub show: String,
    pub prompt: String,
}

impl Default for Review {
    fn default() -> Self {
        Self {
            model: "sonnet".into(),
            effort: "medium".into(),
            show: "terminal".into(),
            prompt: "Give a high level review of this pull request. Say what it changes, whether the approach is right, and what could break. Skip small style points.".into(),
        }
    }
}

/// Reviews that start by themselves. Off until the user turns them on.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AutoReview {
    pub on: bool,
    /// "wait", "comment" or "decide".
    pub after: String,
    pub max_lines: u32,
    /// "serious", "any" or "never".
    pub request_when: String,
    pub rules: Vec<Rule>,
    pub prompt: String,
    pub model: String,
    pub effort: String,
    /// Folders of connected repositories. None means that nothing is reviewed.
    pub repos: Vec<String>,
    pub skip_drafts: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Rule {
    pub name: String,
    pub on: bool,
}

impl Default for AutoReview {
    fn default() -> Self {
        let rules = [("Bugs and broken cases", true), ("Security", true), ("Missing tests", true), ("Money and rounding", true), ("Speed", false), ("Clear names", false)];
        Self {
            on: false,
            after: "wait".into(),
            max_lines: 200,
            request_when: "serious".into(),
            rules: rules.map(|(name, on)| Rule { name: name.into(), on }).into(),
            prompt: "Review this pull request as a senior engineer on this team. Explain each problem in one or two sentences, and suggest a fix. Do not comment on formatting.".into(),
            model: "sonnet".into(),
            effort: "medium".into(),
            repos: vec![],
            skip_drafts: true,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Site {
    pub url: String,
    pub email: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Repo {
    pub path: String,
    pub name: String,
    pub base: String,
    pub remote: String,
}

/// The services whose tokens Snow keeps, and the API keys of both AIs.
pub const SERVICES: [&str; 6] = ["slack", "jira", "bitbucket", "github", "claude", "codex"];
/// The one API key that older versions kept, for whichever AI was in use.
const OLD_KEY: &str = "ai";

const APP: &str = "Snow";
/// What the app was called before. Its tokens are used until Snow has its own.
const OLD_APP: &str = "Safa";

fn entry(app: &str, service: &str) -> Result<keyring::Entry, String> {
    if !SERVICES.contains(&service) && service != OLD_KEY {
        return Err("Unknown service.".into());
    }
    keyring::Entry::new(app, service).map_err(keychain_problem)
}

fn keychain_problem(e: keyring::Error) -> String {
    format!("Snow could not use this computer's keychain: {e}")
}

pub fn save_secret(service: &str, secret: &str) -> Result<(), String> {
    entry(APP, service)?.set_password(secret).map_err(keychain_problem)
}

/// Also deletes the token of Safa, or it would come back at the next start.
pub fn delete_secret(service: &str) -> Result<(), String> {
    for app in [OLD_APP, APP] {
        match entry(app, service)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(keychain_problem(e)),
        }
    }
    Ok(())
}

fn read_secret(app: &str, service: &str) -> Result<Option<String>, String> {
    match entry(app, service)?.get_password() {
        Ok(s) => Ok(Some(s)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(keychain_problem(e)),
    }
}

/// Reads a token, and brings it over from Safa if Snow does not have it yet.
fn find_secret(service: &str) -> Result<Option<String>, String> {
    if let Some(s) = read_secret(APP, service)? {
        return Ok(Some(s));
    }
    let old = read_secret(OLD_APP, service)?;
    if let Some(s) = &old {
        save_secret(service, s)?;
    }
    Ok(old)
}

/// Gives the key of an older version to the AI that used it.
fn move_old_key(ai: &str) -> Result<(), String> {
    let Some(key) = find_secret(OLD_KEY)? else { return Ok(()) };
    if find_secret(ai)?.is_none() {
        save_secret(ai, &key)?;
    }
    delete_secret(OLD_KEY)
}

/// Reads every saved token. The second part says what went wrong, if anything.
/// `ai` is the AI in use.
pub fn read_secrets(ai: &str) -> (BTreeMap<String, String>, Option<String>) {
    let mut found = BTreeMap::new();
    let mut problem = move_old_key(if ai == "codex" { "codex" } else { "claude" }).err();
    for service in SERVICES {
        match find_secret(service) {
            Ok(Some(s)) => drop(found.insert(service.to_string(), s)),
            Ok(None) => {}
            Err(e) => problem = Some(e),
        }
    }
    (found, problem)
}

pub fn load<T: Default + for<'a> Deserialize<'a>>(file: &Path) -> T {
    fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn store<T: Serialize>(file: &Path, value: &T) -> Result<(), String> {
    let write = || -> std::io::Result<()> {
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = file.with_extension("tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
        fs::rename(tmp, file)
    };
    write().map_err(|e| format!("Snow could not save {}: {e}", file.display()))
}

/// What Snow remembers for each ticket: its prompts, its summary and its worktree.
pub type Work = BTreeMap<String, Value>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_survive_a_restart_and_older_files_still_load() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("new/settings.json");
        assert_eq!(load::<Settings>(&file), Settings::default());
        let s = Settings { schedule: "daily".into(), repos: vec![Repo { path: "/a".into(), ..Default::default() }], ..Default::default() };
        store(&file, &s).unwrap();
        assert_eq!(load::<Settings>(&file), s);
        fs::write(&file, r#"{"schedule":"manual"}"#).unwrap();
        let old = load::<Settings>(&file);
        assert_eq!((old.schedule.as_str(), old.ai.as_str(), old.auto_switch), ("manual", "claude", true));
        assert!(!old.hides("reviews"));
        store(&file, &Settings { hidden: vec!["reviews".into()], ..old }).unwrap();
        assert!(load::<Settings>(&file).hides("reviews"));
    }

    #[test]
    fn only_known_services_reach_the_keychain() {
        assert!(save_secret("other", "x").is_err());
    }
}
