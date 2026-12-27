use serde::de::DeserializeOwned;
use serde::Serialize;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = ["window", "__TAURI_INTERNALS__"], catch)]
    async fn invoke(cmd: &str, args: JsValue) -> Result<JsValue, JsValue>;
}

fn has_tauri() -> bool {
    let Some(win) = web_sys::window() else {
        return false;
    };
    let Ok(ti) = js_sys::Reflect::get(&win, &JsValue::from_str("__TAURI_INTERNALS__")) else {
        return false;
    };
    !ti.is_undefined() && !ti.is_null()
}

/// Returns true when the WebView navigator identifies macOS.
pub fn is_macos() -> bool {
    web_sys::window()
        .and_then(|w| w.navigator().platform().ok())
        .map(|p| p.contains("Mac"))
        .unwrap_or(true)
}

pub async fn tauri_invoke<A: Serialize, R: DeserializeOwned>(cmd: &str, args: &A) -> Result<R, String> {
    if !has_tauri() {
        return Err(format!("Tauri runtime unavailable for {cmd}"));
    }
    let args_json = serde_json::to_string(args).map_err(|e| e.to_string())?;
    let args_js = js_sys::JSON::parse(&args_json).map_err(|e| format!("{e:?}"))?;
    let res = invoke(cmd, args_js).await.map_err(|e| {
        e.as_string()
            .or_else(|| js_sys::JSON::stringify(&e).ok().and_then(|s| s.as_string()))
            .unwrap_or_else(|| format!("IPC call failed: {cmd}"))
    })?;
    let out_str = js_sys::JSON::stringify(&res)
        .map_err(|e| format!("JSON stringify error: {e:?}"))?
        .as_string()
        .unwrap_or_else(|| "null".to_string());
    serde_json::from_str::<R>(&out_str).map_err(|e| format!("Decode {cmd}: {e}"))
}

pub async fn tauri_invoke_unit<A: Serialize>(cmd: &str, args: &A) -> Result<(), String> {
    let _: serde_json::Value = tauri_invoke(cmd, args).await?;
    Ok(())
}

pub async fn tauri_call<R: DeserializeOwned>(cmd: &str) -> Result<R, String> {
    tauri_invoke(cmd, &serde_json::json!({})).await
}

pub async fn tauri_call_unit(cmd: &str) -> Result<(), String> {
    tauri_invoke_unit(cmd, &serde_json::json!({})).await
}

use std::cell::Cell;
use std::rc::Rc;

/// Lightweight reactive lifecycle guard for async `spawn_local`, animation frames, and timers.
/// Automatically flips to `false` in `on_cleanup` so disposed components never panic on late callbacks.
#[derive(Clone)]
pub struct AliveGuard(std::sync::Arc<std::sync::atomic::AtomicBool>);

impl AliveGuard {
    pub fn new() -> Self {
        let flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let f2 = flag.clone();
        leptos::prelude::on_cleanup(move || {
            f2.store(false, std::sync::atomic::Ordering::Release);
        });
        Self(flag)
    }

    pub fn alive(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::Acquire)
    }
}

/// Registers a Tauri backend event listener and returns a listener-cleanup handle.
pub struct ListenHandle {
    event: String,
    id: Rc<Cell<Option<f64>>>,
    dropped: Rc<Cell<bool>>,
    _cb: Closure<dyn FnMut(JsValue)>,
}

impl Drop for ListenHandle {
    fn drop(&mut self) {
        self.dropped.set(true);
        if let Some(id) = self.id.take() {
            let ev = self.event.clone();
            wasm_bindgen_futures::spawn_local(async move {
                let _ = tauri_invoke_unit(
                    "plugin:event|unlisten",
                    &serde_json::json!({ "event": ev, "eventId": id }),
                )
                .await;
            });
        }
    }
}

pub fn tauri_listen<T: DeserializeOwned + 'static>(
    event_name: &str,
    mut on_event: impl FnMut(T) + 'static,
) -> Option<ListenHandle> {
    let win = web_sys::window()?;
    let ti = js_sys::Reflect::get(&win, &JsValue::from_str("__TAURI_INTERNALS__")).ok()?;
    let tc_val = js_sys::Reflect::get(&ti, &JsValue::from_str("transformCallback")).ok()?;
    let tc_fn: js_sys::Function = tc_val.dyn_into().ok()?;

    let cb = Closure::<dyn FnMut(JsValue)>::new(move |ev: JsValue| {
        let payload = js_sys::Reflect::get(&ev, &JsValue::from_str("payload")).unwrap_or(ev.clone());
        let val = if payload.is_undefined() { ev } else { payload };
        if let Ok(js_str) = js_sys::JSON::stringify(&val) {
            if let Some(raw) = js_str.as_string() {
                if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
                    on_event(parsed);
                }
            }
        }
    });

    let handler_id = tc_fn
        .call2(&ti, cb.as_ref().unchecked_ref(), &JsValue::from_bool(false))
        .ok()?
        .as_f64()?;

    let ev_name = event_name.to_string();
    let ev_clone = ev_name.clone();
    let id_cell = Rc::new(Cell::new(None));
    let id_clone = id_cell.clone();
    let dropped = Rc::new(Cell::new(false));
    let dropped_clone = dropped.clone();

    wasm_bindgen_futures::spawn_local(async move {
        if let Ok(id) = tauri_invoke::<_, f64>(
            "plugin:event|listen",
            &serde_json::json!({
                "event": ev_clone,
                "target": { "kind": "Any" },
                "handler": handler_id,
            }),
        )
        .await
        {
            if dropped_clone.get() {
                let _ = tauri_invoke_unit(
                    "plugin:event|unlisten",
                    &serde_json::json!({ "event": ev_clone, "eventId": id }),
                )
                .await;
            } else {
                id_clone.set(Some(id));
            }
        }
    });

    Some(ListenHandle {
        event: ev_name,
        id: id_cell,
        dropped,
        _cb: cb,
    })
}

pub fn dispatch_window_event(name: &str, detail_json: Option<&str>) {
    if let Some(win) = web_sys::window() {
        let init = web_sys::CustomEventInit::new();
        if let Some(raw) = detail_json {
            if let Ok(v) = js_sys::JSON::parse(raw) {
                init.set_detail(&v);
            }
        }
        if let Ok(ev) = web_sys::CustomEvent::new_with_event_init_dict(name, &init) {
            let _ = win.dispatch_event(&ev);
        }
    }
}

pub fn set_root_theme(theme: &str) {
    if let Some(doc) = web_sys::window().and_then(|w| w.document()) {
        if let Some(root) = doc.document_element() {
            let _ = root.set_attribute("data-theme", theme);
        }
    }
    if let Some(storage) = web_sys::window().and_then(|w| w.local_storage().ok().flatten()) {
        let _ = storage.set_item("fotosk_theme", theme);
    }
}

pub fn get_initial_theme() -> String {
    web_sys::window()
        .and_then(|w| w.local_storage().ok().flatten())
        .and_then(|s| s.get_item("fotosk_theme").ok().flatten())
        .filter(|t| t == "light" || t == "dark")
        .unwrap_or_else(|| "dark".to_string())
}

pub async fn copy_text_clipboard(text: &str) -> bool {
    let Some(win) = web_sys::window() else {
        return false;
    };
    let nav = win.navigator();
    let Ok(clip) = js_sys::Reflect::get(&nav, &JsValue::from_str("clipboard")) else {
        return false;
    };
    if clip.is_undefined() || clip.is_null() {
        return false;
    }
    let Ok(write_fn) = js_sys::Reflect::get(&clip, &JsValue::from_str("writeText")) else {
        return false;
    };
    let Ok(func) = write_fn.dyn_into::<js_sys::Function>() else {
        return false;
    };
    let Ok(promise) = func.call1(&clip, &JsValue::from_str(text)) else {
        return false;
    };
    let Ok(p) = promise.dyn_into::<js_sys::Promise>() else {
        return false;
    };
    JsFuture::from(p).await.is_ok()
}

pub fn format_bytes(bytes: i64) -> String {
    if bytes < 0 {
        return "0 B".to_string();
    }
    let b = bytes as f64;
    if b >= 1024.0 * 1024.0 * 1024.0 * 1024.0 {
        format!("{:.2} TB", b / (1024.0 * 1024.0 * 1024.0 * 1024.0))
    } else if b >= 1024.0 * 1024.0 * 1024.0 {
        format!("{:.2} GB", b / (1024.0 * 1024.0 * 1024.0))
    } else if b >= 1024.0 * 1024.0 {
        format!("{:.1} MB", b / (1024.0 * 1024.0))
    } else if b >= 1024.0 {
        format!("{} KB", (b / 1024.0).round() as i64)
    } else {
        format!("{bytes} B")
    }
}

pub fn format_duration(ms: Option<i64>) -> String {
    let Some(ms) = ms else {
        return "0:00".to_string();
    };
    if ms <= 0 {
        return "0:00".to_string();
    }
    let total_sec = (ms as f64 / 1000.0).round() as i64;
    let h = total_sec / 3600;
    let m = (total_sec % 3600) / 60;
    let s = total_sec % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

pub fn format_comma_int(n: i64) -> String {
    let neg = n < 0;
    let s = n.unsigned_abs().to_string();
    let mut out = String::with_capacity(s.len() + 4);
    for (idx, ch) in s.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    if neg {
        out.push('-');
    }
    out.chars().rev().collect()
}

pub fn format_local_datetime(ms: Option<i64>) -> String {
    let Some(ms) = ms else {
        return "Never".to_string();
    };
    let d = js_sys::Date::new(&JsValue::from_f64(ms as f64));
    d.to_locale_string("en-US", &JsValue::UNDEFINED)
        .as_string()
        .unwrap_or_else(|| "Unknown".to_string())
}

pub fn format_short_date(ts_ms: i64) -> String {
    let d = js_sys::Date::new(&JsValue::from_f64(ts_ms as f64));
    let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let m = months.get(d.get_month() as usize).copied().unwrap_or("Jan");
    format!("{m} {}, {}", d.get_date(), d.get_full_year())
}
