//! Starts the Go service and talks to it, one JSON message a line.

use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicI64, Ordering},
        mpsc, Arc, Mutex,
    },
    time::Duration,
};

type Pending = Arc<Mutex<HashMap<i64, mpsc::Sender<Result<Value, String>>>>>;

pub struct Service {
    /// None once Safa closes.
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Child>,
    pending: Pending,
    next: AtomicI64,
}

const STOPPED: &str = "Safa's background service stopped. Restart Safa.";

pub fn program() -> Result<PathBuf, String> {
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(me.with_file_name(if cfg!(windows) { "safad.exe" } else { "safad" }))
}

impl Service {
    pub fn start(on_event: impl Fn(&str, Value) + Send + 'static) -> Result<Self, String> {
        let mut cmd = Command::new(program()?);
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
        let mut child = crate::git::quiet(&mut cmd).spawn().map_err(|e| format!("Safa's background service did not start: {e}"))?;
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let pending = Pending::default();
        let waiting = pending.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Ok(mut msg) = serde_json::from_str::<Value>(&line) else { continue };
                if let Some(event) = msg["event"].as_str().map(str::to_string) {
                    on_event(&event, msg["data"].take());
                } else if let Some(tx) = msg["id"].as_i64().and_then(|id| waiting.lock().unwrap().remove(&id)) {
                    let _ = tx.send(match msg["error"].as_str() {
                        Some(e) => Err(e.to_string()),
                        None => Ok(msg["result"].take()),
                    });
                }
            }
            waiting.lock().unwrap().clear();
            on_event("problem", json!(STOPPED));
        });
        Ok(Self { stdin: Mutex::new(Some(stdin)), child: Mutex::new(child), pending, next: AtomicI64::new(1) })
    }

    pub fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let line = format!("{}\n", json!({ "id": id, "method": method, "params": params }));
        let sent = self.stdin.lock().unwrap().as_mut().is_some_and(|s| s.write_all(line.as_bytes()).is_ok());
        if !sent {
            self.pending.lock().unwrap().remove(&id);
            return Err(STOPPED.into());
        }
        match rx.recv_timeout(Duration::from_secs(300)) {
            Ok(answer) => answer,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.pending.lock().unwrap().remove(&id);
                Err("That took more than 5 minutes, so Safa stopped waiting.".into())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(STOPPED.into()),
        }
    }

    /// The end of its input tells the service to stop what it started. It gets
    /// two seconds for that.
    pub fn stop(&self) {
        drop(self.stdin.lock().unwrap().take());
        let mut child = self.child.lock().unwrap();
        for _ in 0..40 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
    }
}
