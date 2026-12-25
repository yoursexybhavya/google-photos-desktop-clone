#![allow(dead_code)]

mod app;
mod components;
mod crystal_motion;
mod icons;
mod models;
mod selection;
mod tauri;
mod views;
mod wasm_dsp;

use leptos::prelude::*;
use std::cell::RefCell;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

thread_local! {
    static DIAG_URL: RefCell<Option<String>> = const { RefCell::new(None) };
}

pub fn set_sync_diag_url(url: String) {
    DIAG_URL.with(|c| *c.borrow_mut() = Some(url));
}

pub fn sync_diag(kind: &str, msg: &str) {
    let line = format!("[{kind}] {msg}");
    web_sys::console::error_1(&JsValue::from_str(&line));
    DIAG_URL.with(|c| {
        if let Some(url) = c.borrow().as_ref() {
            if let Ok(xhr) = web_sys::XmlHttpRequest::new() {
                if xhr.open_with_async("POST", url, false).is_ok() {
                    let _ = xhr.send_with_opt_str(Some(&line));
                }
            }
        }
    });
}

fn report_ui_fault(kind: &str, msg: &str) {
    sync_diag(kind, msg);
    let k = kind.to_string();
    let m = msg.to_string();
    wasm_bindgen_futures::spawn_local(async move {
        let _ = crate::tauri::tauri_invoke_unit(
            "app_log_diag",
            &serde_json::json!({ "kind": k, "message": m }),
        )
        .await;
    });
    if let Some(doc) = web_sys::window().and_then(|w| w.document()) {
        if let Some(body) = doc.body() {
            if doc.get_element_by_id("fotosk-runtime-fault-banner").is_none() {
                if let Ok(div) = doc.create_element("div") {
                    div.set_id("fotosk-runtime-fault-banner");
                    let _ = div.set_attribute(
                        "style",
                        "position:fixed;bottom:14px;left:14px;z-index:99999;max-width:520px;display:flex;align-items:flex-start;gap:10px;background:#3a1414;color:#ffd6d6;border:1px solid #d94848;border-radius:10px;padding:10px 14px;font:12px/1.4 -apple-system,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,0.5)",
                    );
                    if let Ok(txt) = doc.create_element("span") {
                        txt.set_text_content(Some(&format!("FOTOSK {kind}: {msg}")));
                        let _ = div.append_child(&txt);
                    }
                    if let Ok(btn) = doc.create_element("button") {
                        let _ = btn.set_attribute("type", "button");
                        let _ = btn.set_attribute("aria-label", "Dismiss error");
                        let _ = btn.set_attribute(
                            "style",
                            "flex:none;background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.22);color:#ffd6d6;border-radius:6px;padding:1px 7px;cursor:pointer;font-size:12px;line-height:1.4",
                        );
                        btn.set_text_content(Some("×"));
                        let div_c = div.clone();
                        let close_cb = Closure::<dyn FnMut()>::new(move || {
                            div_c.remove();
                        });
                        let _ = btn.add_event_listener_with_callback("click", close_cb.as_ref().unchecked_ref());
                        close_cb.forget();
                        let _ = div.append_child(&btn);
                    }
                    let _ = body.append_child(&div);
                }
            }
        }
    }
}

fn main() {
    std::panic::set_hook(Box::new(|info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let msg = format!("{info} @ {loc}");
        report_ui_fault("wasm_panic", &msg);
    }));
    if let Some(win) = web_sys::window() {
        let err_cb = Closure::<dyn FnMut(web_sys::Event)>::new(|ev: web_sys::Event| {
            let msg = js_sys::Reflect::get(&ev, &JsValue::from_str("message"))
                .ok()
                .and_then(|v| v.as_string())
                .unwrap_or_else(|| "Window error".to_string());
            let file = js_sys::Reflect::get(&ev, &JsValue::from_str("filename"))
                .ok()
                .and_then(|v| v.as_string())
                .unwrap_or_default();
            let line = js_sys::Reflect::get(&ev, &JsValue::from_str("lineno"))
                .ok()
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0) as i64;
            report_ui_fault("js_error", &format!("{msg} ({file}:{line})"));
        });
        let _ = win.add_event_listener_with_callback("error", err_cb.as_ref().unchecked_ref());
        err_cb.forget();

        let rej_cb = Closure::<dyn FnMut(web_sys::Event)>::new(|ev: web_sys::Event| {
            let msg = js_sys::Reflect::get(&ev, &JsValue::from_str("reason"))
                .ok()
                .and_then(|v| js_sys::JSON::stringify(&v).ok().and_then(|s| s.as_string()).or_else(|| v.as_string()))
                .unwrap_or_else(|| "Unhandled promise rejection".to_string());
            report_ui_fault("unhandled_rejection", &msg);
        });
        let _ = win.add_event_listener_with_callback("unhandledrejection", rej_cb.as_ref().unchecked_ref());
        rej_cb.forget();
    }
    leptos::mount::mount_to_body(|| view! { <div id="root"><app::App /></div> });
}
