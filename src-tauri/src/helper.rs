use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;

#[derive(Debug, Deserialize)]
struct RpcResponse {
    id: Option<String>,
    event: Option<String>,
    data: Option<Value>,
    result: Option<Value>,
    error: Option<RpcError>,
}

#[derive(Debug, Deserialize)]
struct RpcError {
    code: String,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
struct RpcRequest<'a> {
    id: String,
    method: &'a str,
    params: Value,
}

pub type EventCallback = Arc<dyn Fn(&str, Value) + Send + Sync>;

struct InnerHelper {
    _child: Child,
    stdin: ChildStdin,
}

#[derive(Clone)]
pub struct HelperClient {
    resources_dir: Option<PathBuf>,
    inner: Arc<Mutex<Option<InnerHelper>>>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>>,
    next_id: Arc<AtomicU64>,
    event_cb: Arc<Mutex<Option<EventCallback>>>,
}

pub fn resolve_helper_binary(resources_dir: Option<&Path>) -> Option<PathBuf> {
    let bin_name = if cfg!(target_os = "windows") {
        "fotosk-win-helper.exe"
    } else {
        "gphotos-macos-helper"
    };
    let mut candidates = Vec::new();
    if let Some(res) = resources_dir {
        candidates.push(res.join("bin").join(bin_name));
        candidates.push(res.join(bin_name));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(bin_name));
            candidates.push(dir.join("bin").join(bin_name));
            candidates.push(dir.join("../Resources/bin").join(bin_name));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        if cfg!(target_os = "windows") {
            candidates.push(cwd.join("native/rust/target/release").join(bin_name));
            candidates.push(cwd.join("native/rust/target/debug").join(bin_name));
        } else {
            candidates.push(cwd.join("native/macos/.build/release").join(bin_name));
            candidates.push(cwd.join("native/macos/.build/debug").join(bin_name));
        }
    }
    candidates.into_iter().find(|p| p.exists())
}

impl HelperClient {
    pub fn new(resources_dir: Option<PathBuf>) -> Self {
        Self {
            resources_dir,
            inner: Arc::new(Mutex::new(None)),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: Arc::new(AtomicU64::new(1)),
            event_cb: Arc::new(Mutex::new(None)),
        }
    }

    pub fn set_event_callback(&self, cb: EventCallback) {
        if let Ok(mut guard) = self.event_cb.lock() {
            *guard = Some(cb);
        }
    }

    fn ensure_spawned(&self) -> Result<(), String> {
        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            return Ok(());
        }
        let bin = resolve_helper_binary(self.resources_dir.as_deref()).ok_or_else(|| {
            if cfg!(target_os = "windows") {
                "Windows helper binary (fotosk-win-helper.exe) not found".to_string()
            } else {
                "Swift helper binary (gphotos-macos-helper) not found".to_string()
            }
        })?;

        let mut cmd = Command::new(&bin);
        if let Some(ref res) = self.resources_dir {
            cmd.env("GPHOTOS_RESOURCES_DIR", res);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn {}: {e}", bin.display()))?;

        let stdin = child.stdin.take().ok_or("Missing helper stdin")?;
        let stdout = child.stdout.take().ok_or("Missing helper stdout")?;

        let pending = Arc::clone(&self.pending);
        let event_cb = Arc::clone(&self.event_cb);
        let inner_ref = Arc::clone(&self.inner);

        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(raw) = line else { break };
                if raw.trim().is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<RpcResponse>(&raw) else {
                    continue;
                };
                if let Some(ev) = msg.event {
                    if let Some(data) = msg.data {
                        if let Ok(cb_guard) = event_cb.lock() {
                            if let Some(cb) = cb_guard.as_ref() {
                                cb(&ev, data);
                            }
                        }
                    }
                    continue;
                }
                if let Some(id) = msg.id {
                    if let Ok(mut map) = pending.lock() {
                        if let Some(tx) = map.remove(&id) {
                            if let Some(err) = msg.error {
                                let _ = tx.send(Err(format!("[{}] {}", err.code, err.message)));
                            } else {
                                let _ = tx.send(Ok(msg.result.unwrap_or(Value::Null)));
                            }
                        }
                    }
                }
            }
            if let Ok(mut map) = pending.lock() {
                for (_, tx) in map.drain() {
                    let _ = tx.send(Err("Helper exited".to_string()));
                }
            }
            if let Ok(mut guard) = inner_ref.lock() {
                *guard = None;
            }
        });

        *guard = Some(InnerHelper {
            _child: child,
            stdin,
        });
        Ok(())
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.ensure_spawned()?;
        let id = format!("r{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = oneshot::channel();
        {
            let mut map = self.pending.lock().map_err(|e| e.to_string())?;
            map.insert(id.clone(), tx);
        }

        let payload = serde_json::to_string(&RpcRequest {
            id: id.clone(),
            method,
            params,
        })
        .map_err(|e| e.to_string())?;

        {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if let Some(h) = guard.as_mut() {
                h.stdin
                    .write_all(payload.as_bytes())
                    .and_then(|_| h.stdin.write_all(b"\n"))
                    .and_then(|_| h.stdin.flush())
                    .map_err(|e| e.to_string())?;
            } else {
                return Err("Helper not running".to_string());
            }
        }

        match tokio::time::timeout(std::time::Duration::from_secs(60), rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("Helper channel closed".to_string()),
            Err(_) => {
                if let Ok(mut map) = self.pending.lock() {
                    map.remove(&id);
                }
                Err(format!("Helper call {method} timed out"))
            }
        }
    }

    pub async fn ping(&self) -> Result<Value, String> {
        let mut res = self.call("ping", json!({})).await?;
        let xxh3 = fotosk_core::xxh3_128_hex_str(b"hello fotosk");
        if let Some(obj) = res.as_object_mut() {
            obj.insert("xxh3Selfcheck".to_string(), json!(xxh3));
        }
        Ok(res)
    }

    pub fn block_on_call(&self, method: &str, params: Value) -> Result<Value, String> {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            tokio::task::block_in_place(|| handle.block_on(self.call(method, params)))
        } else {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| e.to_string())?;
            rt.block_on(self.call(method, params))
        }
    }
}
