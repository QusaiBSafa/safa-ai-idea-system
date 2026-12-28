mod evals;
mod files;
mod fixes;
mod git;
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

struct Safa {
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

impl Safa {
    fn sessions(&self) -> PathBuf {
        self.dir.join("sessions")
    }

    /// The folder for tasks that belong to no project. The service uses it too.
    fn tasks(&self) -> PathBuf {
        self.dir.join("tasks")
    }

    fn configure(&self) -> Result<Value, String> {
        let params = json!({
            "settings": *self.settings.lock().unwrap(),
            "secrets": *self.secrets.lock().unwrap(),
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
        s.repos.iter().find(|r| r.path == path).cloned().ok_or("Add this repository in Connections first.".into())
    }

    /// A folder that a terminal may open in.
    fn terminal_folder(&self, path: &str) -> Result<PathBuf, String> {
        let tasks = self.tasks();
        if Path::new(path) == tasks {
            std::fs::create_dir_all(&tasks).map_err(|e| format!("Safa could not make a folder for your tasks: {e}"))?;
            return Ok(tasks);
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
fn boot(safa: State<Safa>) -> Result<Boot, String> {
    let state = safa.service.call("state", Value::Null)?;
    Ok(Boot {
        settings: safa.settings.lock().unwrap().clone(),
        connected: safa.secrets.lock().unwrap().keys().cloned().collect(),
        tools: safa.tools.keys().cloned().collect(),
        work: safa.work.lock().unwrap().clone(),
        problem: safa.problem.lock().unwrap().clone(),
        tasks_dir: safa.tasks(),
        state,
    })
}

/// Requests that the window may send to the service as they are.
const ALLOWED: [&str; 28] = [
    "state", "sync", "tickets.refresh", "reproduce.prompt", "skills.suggest", "review.start", "review.ask", "review.post", "review.verdict",
    "review.clear", "item.done", "item.snooze", "item.reply", "item.draft", "ticket.get", "ticket.comment", "ticket.move", "workflow.suggest",
    "pr.create", "task.save", "task.delete", "task.done", "task.snooze", "task.run", "task.pause", "task.answer", "task.read", "usage.get",
];

#[tauri::command(async)]
fn service(safa: State<Safa>, method: String, params: Value) -> Result<Value, String> {
    if !ALLOWED.contains(&method.as_str()) {
        return Err("Safa's window may not do that.".into());
    }
    safa.service.call(&method, params)
}

#[tauri::command(async)]
fn set_preferences(safa: State<Safa>, ai: String, ai_auth: String, schedule: String, daily_at: String, auto_switch: bool) -> Result<(), String> {
    safa.change(|s| (s.ai, s.ai_auth, s.schedule, s.daily_at, s.auto_switch) = (ai, ai_auth, schedule, daily_at, auto_switch))
}

#[tauri::command(async)]
fn set_review(safa: State<Safa>, review: settings::Review) -> Result<(), String> {
    safa.change(|s| s.review = review)
}

#[tauri::command(async)]
fn set_auto_review(safa: State<Safa>, auto_review: settings::AutoReview) -> Result<(), String> {
    safa.change(|s| s.auto_review = auto_review)
}

/// Tests a token, and saves it only when the service accepts it.
#[tauri::command(async)]
fn connect(safa: State<Safa>, service: String, secret: String, url: String, email: String) -> Result<String, String> {
    let secret = secret.trim().to_string();
    if secret.is_empty() {
        return Err("Paste a token first.".into());
    }
    let mut next = safa.settings.lock().unwrap().clone();
    let site = settings::Site { url: url.trim().into(), email: email.trim().into() };
    match service.as_str() {
        "jira" => next.jira = site,
        "bitbucket" => next.bitbucket = site,
        _ => {}
    }
    let name = if service == "ai" {
        "API key".to_string()
    } else {
        let answer = safa.service.call("test", json!({ "service": service, "secret": secret, "settings": next }))?;
        answer.as_str().unwrap_or_default().to_string()
    };
    settings::save_secret(&service, &secret)?;
    safa.secrets.lock().unwrap().insert(service, secret);
    safa.change(|s| (s.jira, s.bitbucket) = (next.jira, next.bitbucket))?;
    Ok(name)
}

#[tauri::command(async)]
fn disconnect(safa: State<Safa>, service: String) -> Result<(), String> {
    settings::delete_secret(&service)?;
    safa.secrets.lock().unwrap().remove(&service);
    safa.configure().map(drop)
}

#[tauri::command(async)]
fn add_repo(safa: State<Safa>, path: String) -> Result<Repo, String> {
    let repo = git::inspect(&path)?;
    let added = repo.clone();
    safa.change(|s| {
        s.repos.retain(|r| r.path != added.path);
        s.repos.push(added);
    })?;
    Ok(repo)
}

#[tauri::command(async)]
fn remove_repo(safa: State<Safa>, path: String) -> Result<(), String> {
    safa.change(|s| s.repos.retain(|r| r.path != path))
}

#[tauri::command(async)]
fn save_work(safa: State<Safa>, ticket: String, value: Value) -> Result<(), String> {
    let mut work = safa.work.lock().unwrap();
    work.insert(ticket, value);
    settings::store(&safa.dir.join("work.json"), &*work)
}

#[tauri::command(async)]
fn branches(safa: State<Safa>, repo: String) -> Result<Vec<String>, String> {
    git::branches(Path::new(&safa.repo(&repo)?.path))
}

#[tauri::command(async)]
fn worktrees(safa: State<Safa>) -> Vec<git::Worktree> {
    let repos = safa.settings.lock().unwrap().repos.clone();
    repos.iter().flat_map(|r| git::worktrees(Path::new(&r.path)).unwrap_or_default()).collect()
}

#[tauri::command(async)]
fn create_worktree(safa: State<Safa>, repo: String, ticket: String, base: String, branch: String) -> Result<git::Worktree, String> {
    git::create_worktree(Path::new(&safa.repo(&repo)?.path), &ticket, &base, &branch)
}

#[tauri::command(async)]
fn remove_worktree(safa: State<Safa>, path: String) -> Result<(), String> {
    let (_, repo) = safa.folder(&path)?;
    git::remove_worktree(Path::new(&repo.path), &path)
}

#[tauri::command(async)]
fn git_status(safa: State<Safa>, path: String) -> Result<git::Status, String> {
    let (dir, repo) = safa.folder(&path)?;
    git::status(&dir, &repo.base)
}

#[tauri::command(async)]
fn git_diff(safa: State<Safa>, path: String) -> Result<String, String> {
    let (dir, repo) = safa.folder(&path)?;
    git::unpushed_diff(&dir, &repo.base)
}

#[tauri::command(async)]
fn git_push(safa: State<Safa>, path: String) -> Result<(), String> {
    let (dir, repo) = safa.folder(&path)?;
    git::push(&dir, &repo.base)
}

#[tauri::command(async)]
fn changed_files(safa: State<Safa>, path: String, against: String) -> Result<Vec<files::Changed>, String> {
    let (dir, repo) = safa.folder(&path)?;
    files::changed_files(&dir, &repo.base, &against)
}

#[tauri::command(async)]
fn file_diff(safa: State<Safa>, path: String, file: String, against: String) -> Result<String, String> {
    let (dir, repo) = safa.folder(&path)?;
    files::file_diff(&dir, &repo.base, &file, &against)
}

#[tauri::command(async)]
fn list_files(safa: State<Safa>, path: String) -> Result<Vec<String>, String> {
    files::list_files(&safa.folder(&path)?.0)
}

#[tauri::command(async)]
fn read_file(safa: State<Safa>, path: String, file: String) -> Result<String, String> {
    files::read_file(&safa.folder(&path)?.0, &file)
}

#[tauri::command(async)]
fn find_symbols(safa: State<Safa>, path: String, query: String) -> Result<Vec<files::Found>, String> {
    files::find_symbols(&safa.folder(&path)?.0, &query)
}

#[tauri::command(async)]
fn open_in_editor(app: AppHandle, safa: State<Safa>, path: String, file: String) -> Result<(), String> {
    let (dir, _) = safa.folder(&path)?;
    let full = files::inside(&dir, &file)?;
    for name in files::EDITORS {
        if let Ok(program) = which::which_in(name, Some(&safa.path), &dir) {
            // A program found inside the worktree belongs to the project, not to the user.
            if program.starts_with(&dir) {
                continue;
            }
            let mut cmd = std::process::Command::new(program);
            cmd.arg(&full).env("PATH", &safa.path);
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
/// `prompt`), "talk" (about a task, and may `resume` a session), or "login".
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn term_open(
    app: AppHandle,
    safa: State<Safa>,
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
    let s = safa.settings.lock().unwrap().clone();
    let is_talk = kind == "talk";
    let is_step = is_talk || kind == "step" || kind == "reproduce";
    let mut session = None;
    let (dir, launch) = match kind.as_str() {
        "login" => (app.path().home_dir().map_err(|e| e.to_string())?, Some(tools::login(&s.ai, &safa.tools)?)),
        "step" | "reproduce" | "talk" => {
            let dir = safa.terminal_folder(&path)?;
            let (id, record) = sessions::create(&safa.sessions(), &ticket, &name, &path, &prompt, &s.ai)?;
            let reproduce = kind == "reproduce";
            let hooks = record.join("settings.json");
            let run = tools::Run { id: &id, output: &record.join("output"), settings: &hooks, reproduce, chrome: reproduce && s.ai_auth == "plan" };
            let launch = service::program()
                .and_then(|safad| settings::store(&hooks, &sessions::hook_settings(&safad, &record)))
                .and_then(|_| match is_talk {
                    true => tools::talk(&s.ai, &safa.tools, &tools::Talk { prompt: &prompt, resume: resume.as_deref() }, &run),
                    false => tools::step(&s.ai, &safa.tools, &prompt, &run),
                })
                .inspect_err(|_| drop(std::fs::remove_dir_all(&record)))?;
            session = Some((id, record));
            (dir, Some(launch))
        }
        _ => (safa.terminal_folder(&path)?, None),
    };
    let secret = safa.secrets.lock().unwrap().get("ai").cloned();
    let key = match (&secret, s.ai_auth.as_str(), is_step) {
        (Some(k), "key", true) => Some((if s.ai == "codex" { "CODEX_API_KEY" } else { "ANTHROPIC_API_KEY" }, k.as_str())),
        _ => None,
    };
    let record = session.as_ref().map(|(_, dir)| dir.clone());
    // Listed first, because the program could end before the call below returns.
    // Only the work on a ticket is evaluated, not a talk about a task.
    if let Some((id, _)) = session.as_ref().filter(|_| !is_talk) {
        safa.evals.open.lock().unwrap().insert(id.clone(), ticket.clone());
    }
    let ended = session.as_ref().filter(|_| !is_talk).map(|(id, _)| (id.clone(), ticket.clone()));
    let opened = safa.terminals.open(
        &dir,
        launch,
        &safa.path,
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
                app.state::<Safa>().evals.open.lock().unwrap().remove(&session);
                let _ = evaluate(&app, &ticket, &session, false);
            }
        },
    );
    match opened {
        Ok(id) => Ok(Opened { id, session: session.map(|(id, _)| id) }),
        Err(e) => {
            if let Some((id, record)) = session {
                safa.evals.open.lock().unwrap().remove(&id);
                let _ = std::fs::remove_dir_all(record);
            }
            Err(e)
        }
    }
}

#[tauri::command(async)]
fn list_skills(app: AppHandle, safa: State<Safa>, path: String) -> Result<Vec<skills::Skill>, String> {
    let (dir, repo) = safa.folder(&path)?;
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
    let safa = app.state::<Safa>();
    let record = sessions::folder(&safa.sessions(), ticket, session)?;
    let meta = sessions::read_meta(&record).ok_or("That session is no longer kept.")?;
    safa.folder(&meta.path)?;
    safa.evals.evaluate(&record, &claude_dir(app)?, forced, |facts| safa.service.call("session.evaluate", facts))
}

/// Evaluates sessions that are still open, but where Claude has finished.
fn watch_sessions(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(20));
        let open = app.state::<Safa>().evals.open.lock().unwrap().clone();
        for (session, ticket) in open {
            let _ = evaluate(&app, &ticket, &session, false);
        }
    });
}

#[tauri::command(async)]
fn list_sessions(safa: State<Safa>, ticket: String) -> Vec<sessions::Session> {
    sessions::list(&safa.sessions(), &ticket, sessions::now())
}

#[tauri::command(async)]
fn evaluate_session(app: AppHandle, ticket: String, session: String) -> Result<(), String> {
    evaluate(&app, &ticket, &session, true)
}

#[tauri::command(async)]
fn suggest_fix(app: AppHandle, safa: State<Safa>, path: String, error: String) -> Result<Value, String> {
    let (dir, repo) = safa.folder(&path)?;
    let claude = claude_dir(&app)?;
    let found = skills::list(&dir, Path::new(&repo.path), &claude);
    let global = std::fs::read_to_string(claude.join("CLAUDE.md")).unwrap_or_default();
    safa.service.call("fix.suggest", json!({ "path": dir, "error": error, "skills": found, "text": global }))
}

#[tauri::command(async)]
fn save_fix(app: AppHandle, safa: State<Safa>, path: String, file: String, old: String, new: String) -> Result<(), String> {
    safa.fixes.save(&safa.folder(&path)?.0, &claude_dir(&app)?, &file, &old, &new)
}

#[tauri::command(async)]
fn undo_fix(app: AppHandle, safa: State<Safa>, path: String, file: String) -> Result<(), String> {
    safa.fixes.undo(&safa.folder(&path)?.0, &claude_dir(&app)?, &file)
}

#[tauri::command(async)]
fn list_outputs(safa: State<Safa>, ticket: String) -> Vec<sessions::Item> {
    sessions::outputs(&safa.sessions(), &ticket)
}

#[tauri::command(async)]
fn read_output(safa: State<Safa>, ticket: String, session: String, file: String) -> Result<String, String> {
    sessions::read_output(&safa.sessions(), &ticket, &session, &file)
}

#[tauri::command(async)]
fn session_report(safa: State<Safa>, ticket: String, session: String) -> Result<sessions::Report, String> {
    sessions::report(&safa.sessions(), &ticket, &session)
}

#[tauri::command(async)]
fn open_output_folder(app: AppHandle, safa: State<Safa>, ticket: String, session: String) -> Result<(), String> {
    let dir = sessions::folder(&safa.sessions(), &ticket, &session)?.join("output");
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn attach_output(safa: State<Safa>, ticket: String, session: String, file: String) -> Result<(), String> {
    let path = sessions::output_file(&safa.sessions(), &ticket, &session, &file)?;
    safa.service.call("ticket.attach", json!({ "key": ticket, "path": path })).map(drop)
}

#[tauri::command(async)]
fn term_write(safa: State<Safa>, id: u32, text: String) -> Result<(), String> {
    safa.terminals.write(id, &text)
}

#[tauri::command(async)]
fn term_resize(safa: State<Safa>, id: u32, cols: u16, rows: u16) {
    safa.terminals.resize(id, cols, rows)
}

#[tauri::command(async)]
fn term_close(safa: State<Safa>, id: u32) {
    safa.terminals.close(id)
}

#[tauri::command(async)]
fn open_link(app: AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Safa opens https links only.".into());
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
        (format!("{} new things need you", items.len()), "Open Safa to see them.".to_string())
    };
    announce(app, &title, &body);
}

fn announce(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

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
    let (secrets, problem) = settings::read_secrets();
    let safa = Safa {
        tools: tools::find(&path),
        path,
        settings: Mutex::new(settings::load(&dir.join("settings.json"))),
        secrets: Mutex::new(secrets),
        work: Mutex::new(settings::load(&dir.join("work.json"))),
        service,
        terminals: Default::default(),
        fixes: Default::default(),
        evals: Default::default(),
        problem: Mutex::new(problem),
        dir,
    };
    safa.configure()?;
    sessions::tidy(&safa.sessions());
    app.manage(safa);
    watch_sessions(app.handle().clone());

    // With a tray icon, closing the window keeps the scheduled checks running.
    let menu = Menu::with_items(
        app,
        &[&MenuItem::with_id(app, "open", "Open Safa", true, None::<&str>)?, &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?],
    )?;
    let icon = app.default_window_icon().cloned().ok_or("no icon")?;
    let tray = TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Safa")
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
        .expect("Safa could not start")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(safa) = app.try_state::<Safa>() {
                    safa.evals.closing.store(true, std::sync::atomic::Ordering::Relaxed);
                    safa.terminals.close_all();
                    safa.service.stop();
                }
            }
        });
}
