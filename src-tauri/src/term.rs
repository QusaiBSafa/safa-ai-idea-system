//! Terminals. They keep running while the user looks at another ticket.

use crate::tools::{Launch, KEY_NAMES};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex,
    },
};

struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default, Clone)]
pub struct Terminals {
    open: Arc<Mutex<HashMap<u32, Term>>>,
    next: Arc<AtomicU32>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.clamp(2, 1000), rows: rows.clamp(2, 1000), pixel_width: 0, pixel_height: 0 }
}

impl Terminals {
    /// `launch` is None for the user's normal shell.
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        &self,
        dir: &Path,
        launch: Option<Launch>,
        path: &str,
        key: Option<(&str, &str)>,
        cols: u16,
        rows: u16,
        output: impl Fn(Vec<u8>) + Send + 'static,
        closed: impl FnOnce(u32, u32) + Send + 'static,
    ) -> Result<u32, String> {
        let problem = |e: &dyn std::fmt::Display| format!("The terminal did not open: {e}");
        let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| problem(&e))?;
        let mut cmd = match launch {
            Some(l) => {
                let mut c = CommandBuilder::new(l.program);
                c.args(l.args);
                for name in KEY_NAMES {
                    c.env_remove(name);
                }
                if let Some((name, value)) = key {
                    c.env(name, value);
                }
                c
            }
            None => CommandBuilder::new_default_prog(),
        };
        cmd.cwd(dir);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        if !path.is_empty() {
            cmd.env("PATH", path);
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| problem(&e))?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|e| problem(&e))?;
        let writer = pair.master.take_writer().map_err(|e| problem(&e))?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let term = Term { master: pair.master, writer: Arc::new(Mutex::new(writer)), killer: child.clone_killer() };
        self.open.lock().unwrap().insert(id, term);

        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                output(buf[..n].to_vec());
            }
        });
        let open = self.open.clone();
        std::thread::spawn(move || {
            let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
            open.lock().unwrap().remove(&id);
            closed(id, code);
        });
        Ok(id)
    }

    pub fn write(&self, id: u32, text: &str) -> Result<(), String> {
        // The lock on the list is released before writing, so one busy terminal cannot block the others.
        let writer = self.open.lock().unwrap().get(&id).map(|t| t.writer.clone()).ok_or("That terminal is closed.")?;
        let mut w = writer.lock().unwrap();
        w.write_all(text.as_bytes()).and_then(|_| w.flush()).map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) {
        if let Some(t) = self.open.lock().unwrap().get(&id) {
            let _ = t.master.resize(size(cols, rows));
        }
    }

    pub fn close(&self, id: u32) {
        if let Some(t) = self.open.lock().unwrap().get_mut(&id) {
            let _ = t.killer.kill();
        }
    }

    pub fn close_all(&self) {
        for t in self.open.lock().unwrap().values_mut() {
            let _ = t.killer.kill();
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    fn run(launch: Launch, key: Option<(&str, &str)>) -> (Terminals, u32, mpsc::Receiver<Vec<u8>>, mpsc::Receiver<u32>) {
        let (out_tx, out) = mpsc::channel();
        let (end_tx, end) = mpsc::channel();
        let t = Terminals::default();
        let id = t
            .open(
                Path::new("/tmp"),
                Some(launch),
                "/usr/bin:/bin",
                key,
                80,
                24,
                move |b| drop(out_tx.send(b)),
                move |_, code| {
                    let _ = end_tx.send(code);
                },
            )
            .unwrap();
        (t, id, out, end)
    }

    fn sh(script: &str) -> Launch {
        Launch { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()] }
    }

    #[test]
    fn talks_to_the_program_and_reports_its_end() {
        let (t, id, out, end) = run(sh("pwd; echo key=$ANTHROPIC_API_KEY; read x; echo got-$x; exit 3"), Some(("ANTHROPIC_API_KEY", "k1")));
        t.resize(id, 100, 30);
        t.write(id, "hello\n").unwrap();
        assert_eq!(end.recv_timeout(Duration::from_secs(5)).unwrap(), 3);
        let text: Vec<u8> = out.iter().flatten().collect();
        let text = String::from_utf8_lossy(&text);
        assert!(text.contains("/tmp") && text.contains("key=k1") && text.contains("got-hello"), "{text}");
        assert!(t.write(id, "x").is_err());
    }

    #[test]
    fn closing_stops_the_program() {
        let (t, id, _out, end) = run(sh("sleep 60"), None);
        t.close(id);
        end.recv_timeout(Duration::from_secs(5)).unwrap();
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn talks_to_the_program_and_reports_its_end() {
        let (out_tx, out) = mpsc::channel();
        let (end_tx, end) = mpsc::channel();
        let t = Terminals::default();
        let launch = Launch { program: "cmd.exe".into(), args: vec!["/D".into(), "/Q".into(), "/K".into(), "cd".into()] };
        let dir = std::env::temp_dir();
        let id = t
            .open(
                &dir,
                Some(launch),
                "",
                None,
                200,
                24,
                move |b| {
                    let _ = out_tx.send(b);
                },
                move |_, code| {
                    let _ = end_tx.send(code);
                },
            )
            .unwrap();
        // Windows asks the terminal where its cursor is. The real screen answers by itself.
        t.write(id, "\x1b[1;1R").unwrap();
        t.write(id, "echo got-%RANDOM:~0,0%hello\r\nexit 3\r\n").unwrap();
        assert_eq!(end.recv_timeout(Duration::from_secs(20)).unwrap(), 3);
        let mut text = vec![];
        while let Ok(b) = out.recv_timeout(Duration::from_secs(2)) {
            text.extend(b);
        }
        let text = String::from_utf8_lossy(&text);
        assert!(text.contains("Temp") && text.contains("got-hello"), "{text}");
    }
}
