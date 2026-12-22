#![allow(dead_code)]

mod app;
mod components;
mod icons;
mod models;
mod tauri;
mod views;
mod wasm_dsp;

use leptos::prelude::*;

fn main() {
    leptos::mount::mount_to_body(|| view! { <div id="root"><app::App /></div> });
}
