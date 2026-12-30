mod evals;
mod files;
mod fixes;
mod git;
mod moved;
mod service;
mod sessions;
mod settings;
mod skills;
mod term;
mod tools;

use serde::Serialize;
use serde_json::{json, Value};
use settings::{Repo, Settings, Work};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{
    ipc::{Channel, Response},
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, RunEvent, State, WindowEvent,
};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

struct Snow {
    dir: PathBuf,
    path: String,
    tools: BTreeMap<String, String>,
    settings: Mutex<Settings>,
    secrets: Mutex<BTreeMap<String, String>>,
    work: Mutex<Work>,
    service: service::Service,
    terminals: term::Terminals,
    fixes: fixes::Saved,
    evals: evals::Runner,
    problem: Mutex<Option<String>>,
}

impl Snow {
    fn sessions(&self) -> PathBuf {
        self.dir.join("sessions")
    }

    /// The folder for tasks that belong to no project. The service uses it too.
    fn tasks(&self) -> PathBuf {
        self.dir.join("tasks")
    }

    fn configure(&self) -> Result<Value, String> {
        let settings = self.settings.lock().unwrap().clone();
        let mut secrets = self.secrets.lock().unwrap().clone();
        // The service gets the key of the AI in use only.
        let keys = [("claude", secrets.remove("claude")), ("codex", secrets.remove("codex"))];
        if let Some(key) = keys.into_iter().find(|(ai, _)| *ai == settings.ai).and_then(|(_, key)| key) {
            secrets.insert("ai".into(), key);
        }
        let params = json!({
            "settings": settings,
            "secrets": secrets,
            "dataDir": self.dir, "tools": self.tools, "path": self.path,
        });
        self.service.call("configure", params)
    }

    fn change(&self, edit: impl FnOnce(&mut Settings)) -> Result<(), String> {
        {
            let mut s = self.settings.lock().unwrap();
            let mut new = s.clone();
            edit(&mut new);
            settings::store(&self.dir.join("settings.json"), &new)?;
            *s = new;
        }
        self.configure().map(drop)
    }

    fn repo(&self, path: &str) -> Result<Repo, String> {
        let s = self.settings.lock().unwrap();
        s.repos.iter().find(|r| r.path == path).cloned().ok_or("Add this repository in Settings first.".into())
    }

    /// A folder that a terminal may open in.
    fn terminal_folder(&self, path: &str) -> Result<PathBuf, String> {
        let tasks = self.tasks();
        if Path::new(path) == tasks {
            std::fs::create_dir_all(&tasks).map_err(|e| format!("Snow could not make a folder for your tasks: {e}"))?;
            return Ok(tasks);
        }
        // Claude Code finds an older talk only from the folder it ran in.
        let old = moved::old_dir(&self.dir).join("tasks");
        if Path::new(path) == old && old.is_dir() {
            return Ok(old);
        }
        self.folder(path).map(|(dir, _)| dir)
    }

    /// Accepts a folder only if it is a connected repository or one of its worktrees.
    fn folder(&self, path: &str) -> Result<(PathBuf, Repo), String> {
        let repos = self.settings.lock().unwrap().repos.clone();
        for r in repos {
            if git::worktrees(Path::new(&r.path)).unwrap_or_default().iter().any(|w| w.path == path) {
                return Ok((path.into(), r));
            }
        }
        Err("That folder is not part of a connected repository.".into())
    }

    /// Where a file of the Output tab is: in its worktree, or kept with its session.
    fn output_folder(&self, ticket: &str, session: &str, tree: &str) -> Result<PathBuf, String> {
        if !tree.is_empty() {
            return self.folder(tree).map(|(dir, _)| dir);
        }
        Ok(sessions::folder(&self.sessions(), ticket, session)?.join("output"))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Boot {
    settings: Settings,
    connected: Vec<String>,
    tools: Vec<String>,
    work: Work,
    state: Value,
    problem: Option<String>,
    tasks_dir: PathBuf,
}

#[tauri::command(async)]
fn boot(snow: State<Snow>) -> Result<Boot, String> {
    let state = snow.service.call("state", Value::Null)?;
    Ok(Boot {
        settings: snow.settings.lock().unwrap().clone(),
        connected: snow.secrets.lock().unwrap().keys().cloned().collect(),
        tools: snow.tools.keys().cloned().collect(),
        work: snow.work.lock().unwrap().clone(),
        problem: snow.problem.lock().unwrap().clone(),
        tasks_dir: snow.tasks(),
        state,
    })
}

/// Requests that the window may send to the service as they are.
const ALLOWED: [&str; 29] = [
    "state", "sync", "tickets.refresh", "reproduce.prompt", "skills.suggest", "review.start", "review.ask", "review.post", "review.verdict",
    "review.clear", "item.done", "item.snooze", "item.reply", "item.draft", "ticket.get", "ticket.comment", "ticket.move", "workflow.suggest",
    "pr.create", "task.save", "task.delete", "task.done", "task.snooze", "task.run", "task.pause", "task.answer", "task.read", "usage.get",
    "ticket.summary",
];

#[tauri::command(async)]
fn service(snow: State<Snow>, method: String, params: Value) -> Result<Value, String> {
    if !ALLOWED.contains(&method.as_str()) {
        return Err("Snow's window may not do that.".into());
    }
    snow.service.call(&method, params)
}

/// The settings that the window changes together.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    ai: String,
    ai_auth: String,
    other_auth: String,
    schedule: String,
    daily_at: String,
    auto_switch: bool,
    hidden: Vec<String>,
    workflow: String,
    review_folders: BTreeMap<String, String>,
}

#[tauri::command(async)]
fn set_preferences(snow: State<Snow>, preferences: Preferences) -> Result<(), String> {
    let p = preferences;
    snow.change(|s| {
        (s.ai, s.ai_auth, s.other_auth) = (p.ai, p.ai_auth, p.other_auth);
        (s.schedule, s.daily_at, s.auto_switch, s.hidden) = (p.schedule, p.daily_at, p.auto_switch, p.hidden);
        (s.workflow, s.review_folders) = (p.workflow, p.review_folders);
    })
}

#[tauri::command(async)]
fn set_review(snow: State<Snow>, review: settings::Review) -> Result<(), String> {
    snow.change(|s| s.review = review)
}

#[tauri::command(async)]
fn set_auto_review(snow: State<Snow>, auto_review: settings::AutoReview) -> Result<(), String> {
    snow.change(|s| s.auto_review = auto_review)
}

/// Tests a token, and saves it only when the service accepts it.
#[tauri::command(async)]
fn connect(snow: State<Snow>, service: String, secret: String, url: String, email: String) -> Result<String, String> {
    let secret = secret.trim().to_string();
    if secret.is_empty() {
        return Err("Paste a token first.".into());
    }
    let mut next = snow.settings.lock().unwrap().clone();
    let site = settings::Site { url: url.trim().into(), email: email.trim().into() };
    match service.as_str() {
        "jira" => next.jira = site,
        "bitbucket" => next.bitbucket = site,
        _ => {}
    }
    let name = if service == "claude" || service == "codex" {
        "API key".to_string()
    } else {
        let answer = snow.service.call("test", json!({ "service": service, "secret": secret, "settings": next }))?;
        answer.as_str().unwrap_or_default().to_string()
    };
    settings::save_secret(&service, &secret)?;
    snow.secrets.lock().unwrap().insert(service, secret);
    snow.change(|s| (s.jira, s.bitbucket) = (next.jira, next.bitbucket))?;
    Ok(name)
}

#[tauri::command(async)]
fn disconnect(snow: State<Snow>, service: String) -> Result<(), String> {
    settings::delete_secret(&service)?;
    snow.secrets.lock().unwrap().remove(&service);
    snow.configure().map(drop)
}

#[tauri::command(async)]
fn add_repo(snow: State<Snow>, path: String) -> Result<Repo, String> {
    let repo = git::inspect(&path)?;
    let added = repo.clone();
    snow.change(|s| {
        s.repos.retain(|r| r.path != added.path);
        s.repos.push(added);
    })?;
    Ok(repo)
}

#[tauri::command(async)]
fn remove_repo(snow: State<Snow>, path: String) -> Result<(), String> {
    snow.change(|s| s.repos.retain(|r| r.path != path))
}

#[tauri::command(async)]
fn save_work(snow: State<Snow>, ticket: String, value: Value) -> Result<(), String> {
    let mut work = snow.work.lock().unwrap();
    work.insert(ticket, value);
    settings::store(&snow.dir.join("work.json"), &*work)
}

#[tauri::command(async)]
fn branches(snow: State<Snow>, repo: String) -> Result<Vec<String>, String> {
    git::branches(Path::new(&snow.repo(&repo)?.path))
}

#[tauri::command(async)]
fn worktrees(snow: State<Snow>) -> Vec<git::Worktree> {
    let repos = snow.settings.lock().unwrap().repos.clone();
    repos.iter().flat_map(|r| git::worktrees(Path::new(&r.path)).unwrap_or_default()).collect()
}

#[tauri::command(async)]
fn create_worktree(snow: State<Snow>, repo: String, ticket: String, base: String, branch: String) -> Result<git::Worktree, String> {
    git::create_worktree(Path::new(&snow.repo(&repo)?.path), &ticket, &base, &branch)
}

#[tauri::command(async)]
fn remove_worktree(snow: State<Snow>, path: String) -> Result<(), String> {
    let (_, repo) = snow.folder(&path)?;
    git::remove_worktree(Path::new(&repo.path), &path)
}

#[tauri::command(async)]
fn git_status(snow: State<Snow>, path: String) -> Result<git::Status, String> {
    let (dir, repo) = snow.folder(&path)?;
    git::status(&dir, &repo.base)
}

#[tauri::command(async)]
fn git_diff(snow: State<Snow>, path: String) -> Result<String, String> {
    let (dir, repo) = snow.folder(&path)?;
    git::unpushed_diff(&dir, &repo.base)
}

#[tauri::command(async)]
fn git_push(snow: State<Snow>, path: String) -> Result<(), String> {
    let (dir, repo) = snow.folder(&path)?;
    git::push(&dir, &repo.base)
}

#[tauri::command(async)]
fn changed_files(snow: State<Snow>, path: String, against: String) -> Result<Vec<files::Changed>, String> {
    let (dir, repo) = snow.folder(&path)?;
    files::changed_files(&dir, &repo.base, &against)
}

#[tauri::command(async)]
fn file_diff(snow: State<Snow>, path: String, file: String, against: String) -> Result<String, String> {
    let (dir, repo) = snow.folder(&path)?;
    files::file_diff(&dir, &repo.base, &file, &against)
}

#[tauri::command(async)]
fn list_files(snow: State<Snow>, path: String) -> Result<Vec<String>, String> {
    files::list_files(&snow.folder(&path)?.0)
}

#[tauri::command(async)]
fn read_file(snow: State<Snow>, path: String, file: String) -> Result<String, String> {
    files::read_file(&snow.folder(&path)?.0, &file)
}

#[tauri::command(async)]
fn find_symbols(snow: State<Snow>, path: String, query: String) -> Result<Vec<files::Found>, String> {
    files::find_symbols(&snow.folder(&path)?.0, &query)
}

#[tauri::command(async)]
fn open_in_editor(app: AppHandle, snow: State<Snow>, path: String, file: String) -> Result<(), String> {
    let (dir, _) = snow.folder(&path)?;
    let full = files::inside(&dir, &file)?;
    for name in files::EDITORS {
        if let Ok(program) = which::which_in(name, Some(&snow.path), &dir) {
            // A program found inside the worktree belongs to the project, not to the user.
            if program.starts_with(&dir) {
                continue;
            }
            let mut cmd = std::process::Command::new(program);
            cmd.arg(&full).env("PATH", &snow.path);
            let mut child = git::quiet(&mut cmd).spawn().map_err(|e| format!("The editor did not start: {e}"))?;
            std::thread::spawn(move || child.wait());
            return Ok(());
        }
    }
    app.opener().reveal_item_in_dir(full).map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct Opened {
    id: u32,
    /// The record of a step, which holds its documents and errors.
    session: Option<String>,
}

/// Opens a terminal. `kind` is "shell", "step" or "reproduce" (both run
/// `prompt`), "talk" (about a task, and may `resume` a session), or "login"
/// (to the AI in `prompt`).
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn term_open(
    app: AppHandle,
    snow: State<Snow>,
    kind: String,
    path: String,
    prompt: String,
    ticket: String,
    name: String,
    resume: Option<String>,
    cols: u16,
    rows: u16,
    output: Channel<Response>,
) -> Result<Opened, String> {
    let s = snow.settings.lock().unwrap().clone();
    let is_talk = kind == "talk";
    let is_step = is_talk || kind == "step" || kind == "reproduce";
    let mut session = None;
    let (dir, launch) = match kind.as_str() {
        "login" => (app.path().home_dir().map_err(|e| e.to_string())?, Some(tools::login(&prompt, &snow.tools)?)),
        "step" | "reproduce" | "talk" => {
            let dir = snow.terminal_folder(&path)?;
            let (id, record) = sessions::create(&snow.sessions(), &ticket, &name, &path, &prompt, &s.ai)?;
            let reproduce = kind == "reproduce";
            let hooks = record.join("settings.json");
            let run = tools::Run { id: &id, output: &record.join("output"), settings: &hooks, reproduce, chrome: reproduce && s.ai_auth == "plan" };
            let launch = service::program()
                .and_then(|snowd| settings::store(&hooks, &sessions::hook_settings(&snowd, &record)))
                .and_then(|_| match is_talk {
                    true => tools::talk(&s.ai, &snow.tools, &tools::Talk { prompt: &prompt, resume: resume.as_deref() }, &run),
                    false => tools::step(&s.ai, &snow.tools, &prompt, &run),
                })
                .inspect_err(|_| drop(std::fs::remove_dir_all(&record)))?;
            session = Some((id, record));
            (dir, Some(launch))
        }
        _ => (snow.terminal_folder(&path)?, None),
    };
    let secret = snow.secrets.lock().unwrap().get(&s.ai).cloned();
    let key = match (&secret, s.ai_auth.as_str(), is_step) {
        (Some(k), "key", true) => Some((if s.ai == "codex" { "CODEX_API_KEY" } else { "ANTHROPIC_API_KEY" }, k.as_str())),
        _ => None,
    };
    let record = session.as_ref().map(|(_, dir)| dir.clone());
    // Listed first, because the program could end before the call below returns.
    // Only the work on a ticket is evaluated, not a talk about a task.
    if let Some((id, _)) = session.as_ref().filter(|_| !is_talk) {
        snow.evals.open.lock().unwrap().insert(id.clone(), ticket.clone());
    }
    let ended = session.as_ref().filter(|_| !is_talk).map(|(id, _)| (id.clone(), ticket.clone()));
    let opened = snow.terminals.open(
        &dir,
        launch,
        &snow.path,
        key,
        cols,
        rows,
        move |bytes| drop(output.send(Response::new(bytes))),
        move |id, code| {
            if let Some(record) = record {
                sessions::ended(&record, code);
            }
            drop(app.emit("term-exit", json!({ "id": id, "code": code })));
            if let Some((session, ticket)) = ended {
                app.state::<Snow>().evals.open.lock().unwrap().remove(&session);
                let _ = evaluate(&app, &ticket, &session, false);
            }
        },
    );
    match opened {
        Ok(id) => Ok(Opened { id, session: session.map(|(id, _)| id) }),
        Err(e) => {
            if let Some((id, record)) = session {
                snow.evals.open.lock().unwrap().remove(&id);
                let _ = std::fs::remove_dir_all(record);
            }
            Err(e)
        }
    }
}

#[tauri::command(async)]
fn list_skills(app: AppHandle, snow: State<Snow>, path: String) -> Result<Vec<skills::Skill>, String> {
    let (dir, repo) = snow.folder(&path)?;
    Ok(skills::list(&dir, Path::new(&repo.path), &claude_dir(&app)?))
}

/// The user's Claude Code folder.
fn claude_dir(app: &AppHandle) -> Result<PathBuf, String> {
    match std::env::var_os("CLAUDE_CONFIG_DIR") {
        Some(dir) => Ok(dir.into()),
        None => Ok(app.path().home_dir().map_err(|e| e.to_string())?.join(".claude")),
    }
}

/// Evaluates one session. This takes as long as Claude needs.
fn evaluate(app: &AppHandle, ticket: &str, session: &str, forced: bool) -> Result<(), String> {
    let snow = app.state::<Snow>();
    if !forced && snow.settings.lock().unwrap().hides("evals") {
        return Ok(());
    }
    let record = sessions::folder(&snow.sessions(), ticket, session)?;
    let meta = sessions::read_meta(&record).ok_or("That session is no longer kept.")?;
    snow.folder(&meta.path)?;
    snow.evals.evaluate(&record, &claude_dir(app)?, forced, |facts| snow.service.call("session.evaluate", facts))
}

/// Evaluates sessions that are still open, but where Claude has finished.
fn watch_sessions(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(20));
        let open = app.state::<Snow>().evals.open.lock().unwrap().clone();
        for (session, ticket) in open {
            let _ = evaluate(&app, &ticket, &session, false);
        }
    });
}

#[tauri::command(async)]
fn list_sessions(snow: State<Snow>, ticket: String) -> Vec<sessions::Session> {
    sessions::list(&snow.sessions(), &ticket, sessions::now())
}

#[tauri::command(async)]
fn evaluate_session(app: AppHandle, ticket: String, session: String) -> Result<(), String> {
    evaluate(&app, &ticket, &session, true)
}

#[tauri::command(async)]
fn suggest_fix(app: AppHandle, snow: State<Snow>, path: String, error: String) -> Result<Value, String> {
    let (dir, repo) = snow.folder(&path)?;
    let claude = claude_dir(&app)?;
    let found = skills::list(&dir, Path::new(&repo.path), &claude);
    let global = std::fs::read_to_string(claude.join("CLAUDE.md")).unwrap_or_default();
    snow.service.call("fix.suggest", json!({ "path": dir, "error": error, "skills": found, "text": global }))
}

#[tauri::command(async)]
fn save_fix(app: AppHandle, snow: State<Snow>, path: String, file: String, old: String, new: String) -> Result<(), String> {
    snow.fixes.save(&snow.folder(&path)?.0, &claude_dir(&app)?, &file, &old, &new)
}

#[tauri::command(async)]
fn undo_fix(app: AppHandle, snow: State<Snow>, path: String, file: String) -> Result<(), String> {
    snow.fixes.undo(&snow.folder(&path)?.0, &claude_dir(&app)?, &file)
}

#[tauri::command(async)]
fn list_outputs(snow: State<Snow>, ticket: String, tree: Option<String>) -> Vec<sessions::Item> {
    let mut list = sessions::outputs(&snow.sessions(), &ticket);
    // Claude also makes files in the worktree, such as in a terminal that the user opened.
    if let Some((dir, repo)) = tree.and_then(|t| snow.folder(&t).ok()) {
        let new = files::new_files(&dir, &repo.base).unwrap_or_default();
        list.extend(sessions::in_tree(&dir, new, &list));
    }
    list
}

#[tauri::command(async)]
fn read_output(snow: State<Snow>, ticket: String, session: String, tree: String, file: String) -> Result<String, String> {
    sessions::read_output(&snow.output_folder(&ticket, &session, &tree)?, &file)
}

#[tauri::command(async)]
fn session_report(snow: State<Snow>, ticket: String, session: String) -> Result<sessions::Report, String> {
    sessions::report(&snow.sessions(), &ticket, &session)
}

#[tauri::command(async)]
fn open_output_folder(app: AppHandle, snow: State<Snow>, ticket: String, session: String, tree: String, file: String) -> Result<(), String> {
    let full = sessions::output_file(&snow.output_folder(&ticket, &session, &tree)?, &file)?;
    let dir = full.parent().ok_or("That folder is no longer there.")?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn attach_output(snow: State<Snow>, ticket: String, session: String, tree: String, file: String) -> Result<(), String> {
    let path = sessions::output_file(&snow.output_folder(&ticket, &session, &tree)?, &file)?;
    snow.service.call("ticket.attach", json!({ "key": ticket, "path": path })).map(drop)
}

#[tauri::command(async)]
fn term_write(snow: State<Snow>, id: u32, text: String) -> Result<(), String> {
    snow.terminals.write(id, &text)
}

#[tauri::command(async)]
fn term_resize(snow: State<Snow>, id: u32, cols: u16, rows: u16) {
    snow.terminals.resize(id, cols, rows)
}

#[tauri::command(async)]
fn term_close(snow: State<Snow>, id: u32) {
    snow.terminals.close(id)
}

#[tauri::command(async)]
fn open_link(app: AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Snow opens https links only.".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn notify(app: &AppHandle, items: &Value) {
    let Some(items) = items.as_array().filter(|i| !i.is_empty()) else { return };
    let first = &items[0];
    let (title, body) = if items.len() == 1 {
        (format!("{} is waiting for you", first["who"].as_str().unwrap_or("Someone")), first["ask"].as_str().unwrap_or_default().to_string())
    } else {
        (format!("{} new things need you", items.len()), "Open Snow to see them.".to_string())
    };
    announce(app, &title, &body);
}

fn announce(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// How it went to bring over the data of Safa.
struct BroughtOver(Result<(), String>);

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?;
    let handle = app.handle().clone();
    let service = service::Service::start(move |event, data| {
        if event == "new-items" {
            notify(&handle, &data);
        }
        if event == "notice" {
            announce(&handle, data["title"].as_str().unwrap_or_default(), data["body"].as_str().unwrap_or_default());
        }
        let _ = handle.emit(event, data);
    })?;
    let path = tools::shell_path();
    let saved: Settings = settings::load(&dir.join("settings.json"));
    let (secrets, problem) = settings::read_secrets(&saved.ai);
    let problem = app.state::<BroughtOver>().0.clone().err().or(problem);
    let snow = Snow {
        tools: tools::find(&path),
        path,
        settings: Mutex::new(saved),
        secrets: Mutex::new(secrets),
        work: Mutex::new(settings::load(&dir.join("work.json"))),
        service,
        terminals: Default::default(),
        fixes: Default::default(),
        evals: Default::default(),
        problem: Mutex::new(problem),
        dir,
    };
    snow.configure()?;
    sessions::tidy(&snow.sessions());
    app.manage(snow);
    watch_sessions(app.handle().clone());

    // With a tray icon, closing the window keeps the scheduled checks running.
    let menu = Menu::with_items(
        app,
        &[&MenuItem::with_id(app, "open", "Open Snow", true, None::<&str>)?, &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?],
    )?;
    let icon = app.default_window_icon().cloned().ok_or("no icon")?;
    let tray = TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Snow")
        .menu(&menu)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app);
    if tray.is_ok() {
        if let Some(w) = app.get_webview_window("main") {
            let win = w.clone();
            w.on_window_event(move |e| {
                if let WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    let _ = win.hide();
                }
            });
        }
    }
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        // A plugin, because `setup` runs after the window has made the new data
        // folder. After the one above, so that only one Snow does this.
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("moved")
                .setup(|app, _| {
                    app.manage(BroughtOver(moved::bring_over(&app.path().app_data_dir()?)));
                    Ok(())
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .setup(setup)
        .invoke_handler(tauri::generate_handler![
            boot,
            service,
            set_preferences,
            set_review,
            set_auto_review,
            connect,
            disconnect,
            add_repo,
            remove_repo,
            save_work,
            branches,
            worktrees,
            create_worktree,
            remove_worktree,
            git_status,
            git_diff,
            git_push,
            changed_files,
            file_diff,
            list_files,
            read_file,
            find_symbols,
            open_in_editor,
            list_skills,
            list_sessions,
            evaluate_session,
            suggest_fix,
            save_fix,
            undo_fix,
            list_outputs,
            read_output,
            session_report,
            open_output_folder,
            attach_output,
            term_open,
            term_write,
            term_resize,
            term_close,
            open_link
        ])
        .build(tauri::generate_context!())
        .expect("Snow could not start")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(snow) = app.try_state::<Snow>() {
                    snow.evals.closing.store(true, std::sync::atomic::Ordering::Relaxed);
                    snow.terminals.close_all();
                    snow.service.stop();
                }
            }
        });
}
