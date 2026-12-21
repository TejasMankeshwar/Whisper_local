//! Managed Python FastAPI sidecar lifecycle with ephemeral auth token and log capture.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

const MAX_LOG_LINES: usize = 200;

#[derive(Clone, Serialize)]
pub struct BackendConfig {
    pub base_url: String,
    pub ws_url: String,
    pub token: String,
    pub port: u16,
    pub managed: bool,
}

pub struct SidecarState {
    config: BackendConfig,
    child: Mutex<Option<Child>>,
    logs: Arc<Mutex<VecDeque<String>>>,
}

fn generate_token() -> String {
    let mut bytes = [0u8; 24];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        let _ = f.read_exact(&mut bytes);
    } else {
        let t = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = ((t >> ((i % 16) * 4)) & 0xff) as u8;
        }
    }
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn find_free_port(preferred: u16) -> u16 {
    if TcpListener::bind(("127.0.0.1", preferred)).is_ok() {
        return preferred;
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(preferred)
}

fn locate_project_python() -> (PathBuf, Option<PathBuf>) {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let candidates = [
        cwd.clone(),
        cwd.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| cwd.clone()),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| cwd.clone()),
    ];

    for root in candidates {
        let script = root.join("python").join("main.py");
        if script.exists() {
            let venv_py = root.join("venv").join("bin").join("python");
            if venv_py.exists() {
                return (venv_py, Some(script));
            }
            return (PathBuf::from("python3"), Some(script));
        }
    }
    (PathBuf::from("python3"), None)
}

fn push_log(logs: &Arc<Mutex<VecDeque<String>>>, line: String) {
    if let Ok(mut buf) = logs.lock() {
        if buf.len() >= MAX_LOG_LINES {
            buf.pop_front();
        }
        buf.push_back(line);
    }
}

impl SidecarState {
    pub fn new() -> Self {
        let port = find_free_port(8765);
        let token = generate_token();
        let config = BackendConfig {
            base_url: format!("http://127.0.0.1:{port}"),
            ws_url: format!("ws://127.0.0.1:{port}/ws?token={token}"),
            token,
            port,
            managed: true,
        };
        Self {
            config,
            child: Mutex::new(None),
            logs: Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES))),
        }
    }

    pub fn config(&self) -> BackendConfig {
        self.config.clone()
    }

    pub fn recent_logs(&self) -> Vec<String> {
        self.logs
            .lock()
            .map(|b| b.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn start(&self, app_handle: AppHandle) {
        self.stop();

        let (python_bin, script_opt) = locate_project_python();
        let Some(script_path) = script_opt else {
            let msg = "Could not locate python/main.py for Smart Dictation backend.".to_string();
            push_log(&self.logs, msg.clone());
            let _ = app_handle.emit("backend-error", msg);
            return;
        };

        push_log(
            &self.logs,
            format!(
                "Starting backend: {} {} (port {})",
                python_bin.display(),
                script_path.display(),
                self.config.port
            ),
        );

        let mut cmd = Command::new(&python_bin);
        cmd.arg(&script_path)
            .env("DICTATION_PORT", self.config.port.to_string())
            .env("DICTATION_API_TOKEN", &self.config.token)
            .env("PYTHONUNBUFFERED", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        match cmd.spawn() {
            Ok(mut child) => {
                if let Some(stdout) = child.stdout.take() {
                    let logs = Arc::clone(&self.logs);
                    std::thread::spawn(move || {
                        for line in BufReader::new(stdout).lines().flatten() {
                            push_log(&logs, line);
                        }
                    });
                }
                if let Some(stderr) = child.stderr.take() {
                    let logs = Arc::clone(&self.logs);
                    std::thread::spawn(move || {
                        for line in BufReader::new(stderr).lines().flatten() {
                            push_log(&logs, format!("[stderr] {line}"));
                        }
                    });
                }

                if let Ok(mut guard) = self.child.lock() {
                    *guard = Some(child);
                }

                // Wait briefly until port accepts connections and notify UI
                let port = self.config.port;
                std::thread::spawn(move || {
                    let deadline = Instant::now() + Duration::from_secs(20);
                    while Instant::now() < deadline {
                        if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
                            let _ = app_handle.emit("backend-ready", port);
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(200));
                    }
                    let _ = app_handle.emit(
                        "backend-error",
                        "Python backend did not start within 20 seconds. Check Diagnostics logs.",
                    );
                });
            }
            Err(err) => {
                let msg = format!("Failed to spawn Python backend ({}): {err}", python_bin.display());
                push_log(&self.logs, msg.clone());
                let _ = app_handle.emit("backend-error", msg);
            }
        }
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl Drop for SidecarState {
    fn drop(&mut self) {
        self.stop();
    }
}
