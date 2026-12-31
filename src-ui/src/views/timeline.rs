use leptos::prelude::*;
use std::collections::{HashMap, HashSet};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;

use crate::components::SelectionActionBar;
use crate::icons::Icon;
use crate::models::{
    HiddenLockStatus, TimelineBrowseLevel, TimelineBucket, TimelineFilter, TimelineGridMode,
    TimelineItemDescriptor, TimelineLevelSummary,
};
use crate::selection::{
    install_marquee_drag, register_grid_shortcuts, ClientRectBox, GridShortcutsBridge,
    MarqueeOverlay, SelectionController,
};
use crate::tauri::{format_comma_int, format_duration, tauri_call, tauri_invoke};
use crate::wasm_dsp::{
    estimate_bucket_height, get_effective_row_height, pack_day_groups, DayGroup,
};

#[derive(Clone, PartialEq)]
struct BucketLayout {
    bucket: TimelineBucket,
    top: f64,
    height: f64,
}

#[component]
pub fn TimelineView(
    filter: Signal<TimelineFilter>,
    grid_mode: Signal<TimelineGridMode>,
    browse_level: Signal<TimelineBrowseLevel>,
    row_height: Signal<f64>,
    refresh_tick: Signal<u64>,
    on_set_browse_level: Callback<TimelineBrowseLevel>,
    #[prop(into)] on_open_lightbox: Callback<(String, Vec<String>)>,
    #[prop(into)] on_mutated: Callback<()>,
    #[prop(into)] on_open_drives: Callback<()>,
) -> impl IntoView {
    let buckets = RwSignal::new(Vec::<TimelineBucket>::new());
    let bucket_items = RwSignal::new(HashMap::<String, Vec<TimelineItemDescriptor>>::new());
    let in_flight = RwSignal::new(HashSet::<String>::new());
    let failed_keys = RwSignal::new(HashSet::<String>::new());
    let level_summaries = RwSignal::new(Vec::<TimelineLevelSummary>::new());
    let loading_buckets = RwSignal::new(true);
    let timeline_error = RwSignal::new(None::<String>);
    let bridge = use_context::<GridShortcutsBridge>();
    let sel = if let Some(ref b) = bridge {
        SelectionController::new_with_mode(b.active_select_mode)
    } else {
        SelectionController::new()
    };
    let selected_ids = sel.selected_ids;
    let marquee_rect = RwSignal::new(None::<ClientRectBox>);
    let start_slideshow = use_context::<Callback<Vec<String>>>()
        .unwrap_or_else(|| Callback::new(|_| {}));
    let hidden_lock = use_context::<RwSignal<HiddenLockStatus>>()
        .unwrap_or_else(|| RwSignal::new(HiddenLockStatus::default()));
    let unlock_pass = RwSignal::new(String::new());
    let setup_cur_pass = RwSignal::new(String::new());
    let setup_new_pass = RwSignal::new(String::new());
    let auto_lock_pref = RwSignal::new(true);
    let show_passcode_setup = RwSignal::new(false);
    let lock_error = RwSignal::new(None::<String>);
    let lock_notice = RwSignal::new(None::<String>);
    let lock_busy = RwSignal::new(false);
    let scrub_hover = RwSignal::new(None::<(f64, String)>);
    let scrub_dragging = RwSignal::new(false);
    let scrubber_ref = NodeRef::<leptos::html::Div>::new();

    let scroll_el_ref = NodeRef::<leptos::html::Div>::new();
    let scroll_top = RwSignal::new(0.0f64);
    let vp_height = RwSignal::new(820.0f64);
    let vp_width = RwSignal::new(1080.0f64);
    let pending_jump_bucket = RwSignal::new(None::<String>);
    let pending_jump_month = RwSignal::new(None::<String>);

    let measure_scroll_el = move || {
        let Some(Some(el)) = scroll_el_ref.try_get_untracked() else {
            return;
        };
        let html: &web_sys::HtmlElement = &el;
        let cw = html.client_width() as f64;
        let ch = html.client_height() as f64;
        if cw > 80.0 {
            let w = (cw - 6.0).max(240.0);
            if vp_width.try_get_untracked().map(|cur| (cur - w).abs() > 2.0).unwrap_or(false) {
                let _ = vp_width.try_set(w);
            }
        }
        if ch > 80.0 && vp_height.try_get_untracked().map(|cur| (cur - ch).abs() > 2.0).unwrap_or(false) {
            let _ = vp_height.try_set(ch);
        }
    };

    // Re-measure whenever scroll element attaches or browse level changes
    Effect::new(move |_| {
        let _ = scroll_el_ref.get();
        let _ = browse_level.get();
        let _ = buckets.get();
        measure_scroll_el();
    });

    // Window resize listener so justified rows reflow smoothly when window resizes
    let resize_cb = StoredValue::new_local(None::<Closure<dyn FnMut()>>);
    Effect::new(move |_| {
        let Some(win) = web_sys::window() else {
            return;
        };
        let cb = Closure::<dyn FnMut()>::new(move || measure_scroll_el());
        let _ = win.add_event_listener_with_callback("resize", cb.as_ref().unchecked_ref());
        resize_cb.set_value(Some(cb));
    });
    on_cleanup(move || {
        resize_cb.update_value(|opt| {
            if let Some(c) = opt.take() {
                if let Some(win) = web_sys::window() {
                    let _ = win.remove_event_listener_with_callback("resize", c.as_ref().unchecked_ref());
                }
            }
        });
    });

    // Reload buckets or level summaries when filter, sort, sub_filter, year/month, browse_level, lock state, or refresh_tick changes
    let b_reload_sort = bridge.clone();
    let b_reload_sub = bridge.clone();
    let b_reload_year = bridge.clone();
    let b_reload_month = bridge.clone();
    let b_reload_years_out = bridge.clone();
    Effect::new(move |_| {
        let f = filter.get();
        let hl = hidden_lock.get();
        auto_lock_pref.set(hl.auto_lock_on_leave);
        let lvl = browse_level.get();
        let _ = refresh_tick.get();
        let sort_val = b_reload_sort.as_ref().map(|b| b.sort_mode.get()).unwrap_or_else(|| "newest".to_string());
        let sub_val = b_reload_sub.as_ref().map(|b| b.sub_filter.get()).unwrap_or_else(|| "all".to_string());
        let yr_val = b_reload_year.as_ref().map(|b| b.year_filter.get()).unwrap_or_default();
        let mo_val = b_reload_month.as_ref().map(|b| b.month_filter.get()).unwrap_or_default();
        timeline_error.set(None);
        bucket_items.set(HashMap::new());
        in_flight.set(HashSet::new());
        failed_keys.set(HashSet::new());
        sel.clear();
        if pending_jump_bucket.get_untracked().is_none() {
            scroll_top.set(0.0);
            if let Some(el) = scroll_el_ref.get_untracked() {
                let h: &web_sys::HtmlElement = &el;
                h.set_scroll_top(0);
            }
        }

        if f == TimelineFilter::Archive && hl.locked {
            loading_buckets.set(false);
            level_summaries.set(Vec::new());
            buckets.set(Vec::new());
            if let Some(ref b) = b_reload_years_out {
                b.available_years.set(Vec::new());
            }
            return;
        }
        loading_buckets.set(true);

        let b_years_target = b_reload_years_out.clone();
        spawn_local(async move {
            let f_str = f.as_str().to_string();
            let yr_opt = (!yr_val.is_empty()).then_some(yr_val.clone());
            let mo_opt = (!mo_val.is_empty()).then_some(mo_val.clone());

            if let Ok(yrs) = tauri_invoke::<_, Vec<String>>(
                "timeline_get_available_years",
                &serde_json::json!({ "viewFilter": f_str, "subFilter": sub_val }),
            )
            .await
            {
                if let Some(ref b) = b_years_target {
                    let _ = b.available_years.try_set(yrs);
                }
            }

            if matches!(lvl, TimelineBrowseLevel::Years | TimelineBrowseLevel::Months) {
                match tauri_invoke::<_, Vec<TimelineLevelSummary>>(
                    "timeline_get_level_summaries",
                    &serde_json::json!({
                        "level": lvl.as_str(),
                        "viewFilter": f_str,
                        "subFilter": sub_val,
                        "yearFilter": yr_opt,
                        "monthFilter": mo_opt,
                    }),
                )
                .await
                {
                    Ok(sums) => { let _ = level_summaries.try_set(sums); }
                    Err(e) => { let _ = timeline_error.try_set(Some(e)); }
                }
            }
            match tauri_invoke::<_, Vec<TimelineBucket>>(
                "timeline_get_buckets",
                &serde_json::json!({
                    "viewFilter": f.as_str(),
                    "subFilter": sub_val,
                    "sortMode": sort_val,
                    "yearFilter": yr_opt,
                    "monthFilter": mo_opt,
                }),
            )
            .await
            {
                Ok(b) => { let _ = buckets.try_set(b); }
                Err(e) => {
                    let _ = timeline_error.try_set(Some(e));
                    let _ = buckets.try_set(Vec::new());
                }
            }
            let _ = loading_buckets.try_set(false);
        });
    });

    let layout_info = Memo::new(move |_| {
        let b_list = buckets.get();
        let loaded = bucket_items.get();
        let w = vp_width.get();
        let rh = get_effective_row_height(browse_level.get(), row_height.get());
        let gm = grid_mode.get();
        let headerless = browse_level.get() == TimelineBrowseLevel::All;

        let mut cursor = 0.0f64;
        let mut layouts = Vec::with_capacity(b_list.len());
        let mut packed_map: HashMap<String, (Vec<DayGroup>, i32)> = HashMap::new();

        for b in b_list {
            let h = if let Some(items) = loaded.get(&b.bucket_key) {
                let (groups, total_h) = pack_day_groups(items, w, rh, 3.0, gm, headerless);
                let out_h = (total_h as f64).max(40.0);
                packed_map.insert(b.bucket_key.clone(), (groups, total_h));
                out_h
            } else {
                estimate_bucket_height(b.count, w, rh, gm, headerless)
            };
            layouts.push(BucketLayout {
                bucket: b,
                top: cursor,
                height: h,
            });
            cursor += h;
        }
        (layouts, cursor, packed_map)
    });

    // Apply deferred scroll target once Days scroll container mounts & buckets finish loading
    Effect::new(move |_| {
        let lvl = browse_level.get();
        let is_loading = loading_buckets.get();
        let el_opt = scroll_el_ref.get();
        let Some(mk) = pending_jump_bucket.get() else {
            return;
        };
        if lvl != TimelineBrowseLevel::Days || is_loading {
            return;
        }
        let Some(el) = el_opt else {
            return;
        };
        let (layouts, _, packed_map) = layout_info.get();
        if layouts.is_empty() {
            return;
        }
        let Some(found) = layouts.iter().find(|l| l.bucket.bucket_key == mk) else {
            pending_jump_bucket.set(None);
            scroll_top.set(0.0);
            let h: &web_sys::HtmlElement = &el;
            h.set_scroll_top(0);
            return;
        };

        let h: &web_sys::HtmlElement = &el;
        let sh = h.scroll_height() as f64;
        let ch = h.client_height() as f64;
        let target = (found.top - 35.0).max(0.0).min((sh - ch).max(0.0));
        if (h.scroll_top() as f64 - target).abs() > 1.5 {
            h.set_scroll_top(target.round() as i32);
        }
        let actual = (h.scroll_top() as f64).max(0.0);
        if (scroll_top.get_untracked() - actual).abs() > 1.5 {
            scroll_top.set(actual);
        }

        let failed_now = failed_keys.get();
        let busy = in_flight.get();
        if (packed_map.contains_key(&mk) || failed_now.contains(&mk)) && busy.is_empty() {
            pending_jump_bucket.set(None);
        }
    });

    // Apply deferred scroll target when drilling Years -> Months
    Effect::new(move |_| {
        let lvl = browse_level.get();
        let is_loading = loading_buckets.get();
        let _ = level_summaries.get();
        let Some(mk) = pending_jump_month.get() else {
            return;
        };
        if lvl != TimelineBrowseLevel::Months || is_loading {
            return;
        }
        pending_jump_month.set(None);
        if let Some(doc) = web_sys::window().and_then(|w| w.document()) {
            let sel_q = format!(".timeline-summary-card[data-month-key=\"{mk}\"]");
            if let Ok(Some(card)) = doc.query_selector(&sel_q) {
                card.scroll_into_view_with_bool(true);
            }
        }
    });

    // Fetch visible buckets (+/- 2 neighbor buffer)
    let b_fetch_sort = bridge.clone();
    let b_fetch_sub = bridge.clone();
    let b_fetch_year = bridge.clone();
    let b_fetch_month = bridge.clone();
    Effect::new(move |_| {
        let lvl = browse_level.get();
        if matches!(lvl, TimelineBrowseLevel::Years | TimelineBrowseLevel::Months) {
            return;
        }
        let f = filter.get();
        let sort_val = b_fetch_sort.as_ref().map(|b| b.sort_mode.get()).unwrap_or_else(|| "newest".to_string());
        let sub_val = b_fetch_sub.as_ref().map(|b| b.sub_filter.get()).unwrap_or_else(|| "all".to_string());
        let yr_val = b_fetch_year.as_ref().map(|b| b.year_filter.get()).unwrap_or_default();
        let mo_val = b_fetch_month.as_ref().map(|b| b.month_filter.get()).unwrap_or_default();
        let (layouts, _, _) = layout_info.get();
        if layouts.is_empty() {
            return;
        }
        let top = scroll_top.get();
        let vh = vp_height.get();
        let win_start = (top - vh).max(0.0);
        let win_end = top + vh * 2.0;

        let mut vis_indices = Vec::new();
        for (i, bl) in layouts.iter().enumerate() {
            if bl.top + bl.height >= win_start && bl.top <= win_end {
                vis_indices.push(i);
            }
        }
        if let Some(mk) = pending_jump_bucket.get_untracked() {
            if let Some(pos) = layouts.iter().position(|l| l.bucket.bucket_key == mk) {
                if !vis_indices.contains(&pos) {
                    vis_indices.push(pos);
                }
            }
        }
        if vis_indices.is_empty() {
            vis_indices.push(0);
        }
        let first_idx = vis_indices.iter().copied().min().unwrap_or(0).saturating_sub(2);
        let last_idx = (vis_indices.iter().copied().max().unwrap_or(0) + 2).min(layouts.len().saturating_sub(1));

        let loaded_now = bucket_items.get_untracked();
        let inflight_now = in_flight.get_untracked();
        let failed_now = failed_keys.get_untracked();

        for i in first_idx..=last_idx {
            let b = &layouts[i].bucket;
            let key = b.bucket_key.clone();
            if loaded_now.contains_key(&key) || inflight_now.contains(&key) || failed_now.contains(&key) {
                continue;
            }
            in_flight.update(|s| {
                s.insert(key.clone());
            });
            let offset = b.start_offset;
            let limit = b.count.clamp(1, 2000);
            let f_str = f.as_str().to_string();
            let s_val = sort_val.clone();
            let sf_val = sub_val.clone();
            let yr_opt = (!yr_val.is_empty()).then_some(yr_val.clone());
            let mo_opt = (!mo_val.is_empty()).then_some(mo_val.clone());
            spawn_local(async move {
                match tauri_invoke::<_, Vec<TimelineItemDescriptor>>(
                    "timeline_get_range",
                    &serde_json::json!({
                        "offset": offset,
                        "limit": limit,
                        "viewFilter": f_str,
                        "subFilter": sf_val,
                        "sortMode": s_val,
                        "yearFilter": yr_opt,
                        "monthFilter": mo_opt,
                    }),
                )
                .await
                {
                    Ok(items) => {
                        let _ = bucket_items.try_update(|map| {
                            map.insert(key.clone(), items);
                        });
                    }
                    Err(e) => {
                        web_sys::console::error_1(&wasm_bindgen::JsValue::from_str(&format!(
                            "timeline_get_range({key}) failed: {e}"
                        )));
                        let _ = failed_keys.try_update(|s| {
                            s.insert(key.clone());
                        });
                        let _ = timeline_error.try_set(Some(e));
                    }
                }
                let _ = in_flight.try_update(|s| {
                    s.remove(&key);
                });
            });
        }
    });

    let total_count_memo = Memo::new(move |_| -> i64 {
        buckets.get().iter().map(|b| b.count).sum()
    });

    let all_ordered_ids = Memo::new(move |_| -> Vec<String> {
        let (layouts, _, _) = layout_info.get();
        let loaded = bucket_items.get();
        let mut out = Vec::new();
        for l in &layouts {
            if let Some(items) = loaded.get(&l.bucket.bucket_key) {
                for it in items {
                    out.push(it.id.clone());
                }
            }
        }
        out
    });

    let is_trash_sig = RwSignal::new(false);
    let is_hidden_sig = RwSignal::new(false);
    Effect::new(move |_| {
        let f = filter.get();
        is_trash_sig.set(f == TimelineFilter::Trash);
        is_hidden_sig.set(f == TimelineFilter::Archive);
    });

    register_grid_shortcuts(
        sel,
        std::rc::Rc::new(move || all_ordered_ids.get_untracked()),
        on_open_lightbox,
        is_trash_sig,
        is_hidden_sig,
        on_mutated,
    );
    install_marquee_drag(scroll_el_ref, sel, marquee_rect);

    view! {
        <div
            class=move || if sel.select_mode.get() { "timeline-root select-mode-on" } else { "timeline-root" }
            data-testid="timeline-view"
        >
            {move || timeline_error.get().map(|err| view! {
                <div class="note error" style="margin:12px 18px 0">{format!("Timeline load error: {err}")}</div>
            })}

            {move || {
                let f = filter.get();
                let is_locked = f == TimelineFilter::Archive && hidden_lock.get().locked;
                (!is_locked).then(|| view! {
                    <SelectionActionBar
                        sel=sel
                        is_trash=f == TimelineFilter::Trash
                        is_hidden=f == TimelineFilter::Archive
                        on_mutated=on_mutated
                        on_open_slideshow=start_slideshow
                    />
                })
            }}

            <MarqueeOverlay rect=marquee_rect />

            {move || {
                if filter.get() == TimelineFilter::Archive {
                    let st = hidden_lock.get();
                    if st.locked {
                        let bio_label = if st.auth_label.is_empty() {
                            "Touch ID / System Auth".to_string()
                        } else {
                            st.auth_label.clone()
                        };
                        return view! {
                            <div class="main-scroll">
                                <div class="hidden-lock-stage" data-testid="hidden-lock-screen">
                                    <div class="hidden-lock-card">
                                        <div class="hidden-lock-icon">
                                            <Icon name="lock" size=28 />
                                        </div>
                                        <h2>"Hidden"</h2>
                                        <p class="hidden-lock-sub">
                                            "Protected items do not appear in your main timeline, Search, Explore, People, or Places."
                                        </p>

                                        {move || lock_error.get().map(|err| view! {
                                            <div class="note error" role="alert" style="width:100%">{err}</div>
                                        })}
                                        {move || lock_notice.get().map(|msg| view! {
                                            <div class="note good" style="width:100%">{msg}</div>
                                        })}

                                        {(st.system_auth_available || st.biometrics_available).then(|| view! {
                                            <button
                                                type="button"
                                                data-testid="hidden-unlock-bio-btn"
                                                class="btn btn-primary hidden-bio-btn"
                                                disabled=move || lock_busy.get()
                                                on:click=move |_| {
                                                    lock_busy.set(true);
                                                    lock_error.set(None);
                                                    lock_notice.set(None);
                                                    spawn_local(async move {
                                                        match tauri_call::<HiddenLockStatus>("security_unlock_biometrics").await {
                                                            Ok(next) => hidden_lock.set(next),
                                                            Err(e) => lock_error.set(Some(e)),
                                                        }
                                                        lock_busy.set(false);
                                                    });
                                                }
                                            >
                                                <Icon name="shield" size=16 />
                                                {format!("Unlock with {bio_label}")}
                                            </button>
                                        })}

                                        {st.has_passcode.then(|| view! {
                                            <div class="hidden-pass-row">
                                                <input
                                                    type="password"
                                                    data-testid="hidden-passcode-input"
                                                    class="input"
                                                    placeholder="Enter FOTOSK passcode…"
                                                    prop:value=move || unlock_pass.get()
                                                    on:input=move |ev| unlock_pass.set(event_target_value(&ev))
                                                    on:keydown=move |ev| {
                                                        if ev.key() == "Enter" && !lock_busy.get_untracked() {
                                                            let code = unlock_pass.get_untracked();
                                                            if !code.trim().is_empty() {
                                                                lock_busy.set(true);
                                                                lock_error.set(None);
                                                                spawn_local(async move {
                                                                    match tauri_invoke::<_, HiddenLockStatus>("security_unlock_passcode", &serde_json::json!({ "passcode": code })).await {
                                                                        Ok(next) => {
                                                                            unlock_pass.set(String::new());
                                                                            hidden_lock.set(next);
                                                                        }
                                                                        Err(e) => lock_error.set(Some(e)),
                                                                    }
                                                                    lock_busy.set(false);
                                                                });
                                                            }
                                                        }
                                                    }
                                                />
                                                <button
                                                    type="button"
                                                    data-testid="hidden-unlock-passcode-btn"
                                                    class="btn btn-sm"
                                                    disabled=move || lock_busy.get() || unlock_pass.get().trim().len() < 4
                                                    on:click=move |_| {
                                                        let code = unlock_pass.get_untracked();
                                                        lock_busy.set(true);
                                                        lock_error.set(None);
                                                        spawn_local(async move {
                                                            match tauri_invoke::<_, HiddenLockStatus>("security_unlock_passcode", &serde_json::json!({ "passcode": code })).await {
                                                                Ok(next) => {
                                                                    unlock_pass.set(String::new());
                                                                    hidden_lock.set(next);
                                                                }
                                                                Err(e) => lock_error.set(Some(e)),
                                                            }
                                                            lock_busy.set(false);
                                                        });
                                                    }
                                                >"Unlock"</button>
                                            </div>
                                        })}

                                        {(!st.has_passcode).then(|| view! {
                                            <div class="hidden-setup-toggle">
                                                <button
                                                    type="button"
                                                    data-testid="hidden-setup-passcode-btn"
                                                    class="btn btn-ghost btn-sm"
                                                    on:click=move |_| show_passcode_setup.update(|v| *v = !*v)
                                                >
                                                    {move || if show_passcode_setup.get() { "Hide Passcode Setup" } else { "Set Custom FOTOSK Passcode" }}
                                                </button>
                                            </div>
                                        })}

                                        {move || (!st.has_passcode && show_passcode_setup.get()).then(|| view! {
                                            <div class="hidden-setup-box" data-testid="hidden-passcode-setup-box">
                                                <input
                                                    type="password"
                                                    class="input"
                                                    placeholder="Create passcode (4+ chars)…"
                                                    prop:value=move || setup_new_pass.get()
                                                    on:input=move |ev| setup_new_pass.set(event_target_value(&ev))
                                                />
                                                <button
                                                    type="button"
                                                    data-testid="hidden-save-passcode-btn"
                                                    class="btn btn-sm btn-primary"
                                                    disabled=move || lock_busy.get() || setup_new_pass.get().trim().len() < 4
                                                    on:click=move |_| {
                                                        let np = setup_new_pass.get_untracked();
                                                        let auto_l = auto_lock_pref.get_untracked();
                                                        lock_busy.set(true);
                                                        lock_error.set(None);
                                                        spawn_local(async move {
                                                            match tauri_invoke::<_, HiddenLockStatus>(
                                                                "security_set_passcode",
                                                                &serde_json::json!({ "currentPasscode": null, "newPasscode": np, "autoLockOnLeave": auto_l }),
                                                            ).await {
                                                                Ok(next) => {
                                                                    setup_new_pass.set(String::new());
                                                                    show_passcode_setup.set(false);
                                                                    hidden_lock.set(next);
                                                                }
                                                                Err(e) => lock_error.set(Some(e)),
                                                            }
                                                            lock_busy.set(false);
                                                        });
                                                    }
                                                >"Save Passcode & Unlock"</button>
                                            </div>
                                        })}
                                    </div>
                                </div>
                            </div>
                        }.into_any();
                    }
                }

                let is_unlocked_archive = filter.get() == TimelineFilter::Archive;
                let lvl = browse_level.get();
                if matches!(lvl, TimelineBrowseLevel::Years | TimelineBrowseLevel::Months) {
                    let sums = level_summaries.get();
                    if sums.is_empty() && loading_buckets.get() {
                        return view! { <div class="main-scroll"><div class="timeline-loading-state">"Loading timeline…"</div></div> }.into_any();
                    }
                    if sums.is_empty() {
                        return view! {
                            <div class="main-scroll">
                                <div class="empty-state"><div class="es-title">"Nothing in this view yet"</div>"Try switching filters or scanning a drive."</div>
                            </div>
                        }.into_any();
                    }
                    return view! {
                        <div class="main-scroll">
                            <div class="timeline-summary-grid" data-testid="timeline-level-grid">
                                {sums.into_iter().map(|s| {
                                    let fmk = s.first_month_key.clone();
                                    let key_attr = s.key.clone();
                                    let lvl_cur = lvl;
                                    view! {
                                        <button
                                            type="button"
                                            class="timeline-summary-card"
                                            data-month-key=key_attr
                                            on:click=move |_| {
                                                let target_lvl = if lvl_cur == TimelineBrowseLevel::Years {
                                                    pending_jump_month.set(Some(fmk.clone()));
                                                    TimelineBrowseLevel::Months
                                                } else {
                                                    pending_jump_bucket.set(Some(fmk.clone()));
                                                    TimelineBrowseLevel::Days
                                                };
                                                on_set_browse_level.run(target_lvl);
                                            }
                                        >
                                            {match s.cover_thumb_url {
                                                Some(u) => view! { <img src=u loading="eager" decoding="async" alt="" /> }.into_any(),
                                                None => view! { <div class="tsc-placeholder" /> }.into_any(),
                                            }}
                                            <div class="tsc-overlay">
                                                <span class="tsc-label">{s.label}</span>
                                                <span class="tsc-count tnum">{format_comma_int(s.count)}</span>
                                            </div>
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        </div>
                    }.into_any();
                }

                let is_empty = buckets.get().is_empty();
                if loading_buckets.get() && is_empty {
                    return view! { <div class="main-scroll"><div class="timeline-loading-state">"Loading timeline…"</div></div> }.into_any();
                }
                if is_empty {
                    let cur_filter = filter.get();
                    let (empty_sub, show_drives_cta) = match cur_filter {
                        TimelineFilter::Archive => ("Select photos in your Library and choose Hide to move them here safely.", false),
                        TimelineFilter::Trash => ("Items you delete appear here until you restore them or empty trash.", false),
                        TimelineFilter::Favorites => ("Mark photos with ★ Favorite to collect them here.", false),
                        TimelineFilter::Videos => ("Connect a drive or scan a folder containing videos.", true),
                        TimelineFilter::Portrait => ("No portrait or depth-effect photos found in the current drives.", true),
                        TimelineFilter::Screenshots => ("No screenshots found in the current drives.", true),
                        TimelineFilter::Raw => ("No RAW camera files found in the current drives.", true),
                        TimelineFilter::Documents => ("Click Smart Scan Library in the sidebar to index documents, scenes, faces, and duplicates.", false),
                        _ => ("Connect an external drive or add a folder to scan.", true),
                    };
                    return view! {
                        <div class="main-scroll">
                            <div class="empty-state" style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap">
                                <div>
                                    <div class="es-title">{format!("No items in {}", cur_filter.label())}</div>
                                    <div>{empty_sub}</div>
                                </div>
                                {show_drives_cta.then(|| view! {
                                    <button type="button" class="btn btn-sm btn-primary" on:click=move |_| on_open_drives.run(())>
                                        <Icon name="drives" size=14 />"Open Drives & Devices"
                                    </button>
                                })}
                            </div>
                        </div>
                    }.into_any();
                }

                // Persistent scroll container so scrolling & bucket hydration never tear down scroll_el_ref
                view! {
                    <div class="timeline-stage">
                        {is_unlocked_archive.then(|| {
                            let st_un = hidden_lock.get();
                            view! {
                                <div class="hidden-vault-bar" data-testid="hidden-unlocked-bar">
                                    <div class="hvb-left">
                                        <span class="hvb-badge"><Icon name="unlock" size=13 />"Hidden Unlocked"</span>
                                        <span class="muted" style="font-size:12px">
                                            {if st_un.auto_lock_on_leave { "Auto-locks when you leave Hidden" } else { "Stays unlocked until you click Lock" }}
                                        </span>
                                    </div>
                                    <div class="hvb-actions">
                                        <button
                                            type="button"
                                            data-testid="hidden-passcode-settings-btn"
                                            class="btn btn-ghost btn-sm"
                                            on:click=move |_| {
                                                lock_error.set(None);
                                                lock_notice.set(None);
                                                show_passcode_setup.update(|v| *v = !*v);
                                            }
                                        >"Passcode Settings"</button>
                                        <button
                                            type="button"
                                            data-testid="hidden-lock-now-btn"
                                            class="btn btn-sm"
                                            on:click=move |_| spawn_local(async move {
                                                if let Ok(next) = tauri_call::<HiddenLockStatus>("security_lock_hidden").await {
                                                    show_passcode_setup.set(false);
                                                    hidden_lock.set(next);
                                                }
                                            })
                                        >
                                            <Icon name="lock" size=13 />"Lock Hidden"
                                        </button>
                                    </div>
                                    {move || show_passcode_setup.get().then(|| {
                                        let has_code = hidden_lock.get().has_passcode;
                                        view! {
                                            <div class="hvb-drawer" data-testid="hidden-passcode-drawer">
                                                {lock_error.get().map(|e| view! { <div class="note error">{e}</div> })}
                                                {lock_notice.get().map(|m| view! { <div class="note good">{m}</div> })}
                                                <div class="hvb-drawer-row">
                                                    {has_code.then(|| view! {
                                                        <input
                                                            type="password"
                                                            class="input"
                                                            placeholder="Current passcode…"
                                                            prop:value=move || setup_cur_pass.get()
                                                            on:input=move |ev| setup_cur_pass.set(event_target_value(&ev))
                                                        />
                                                    })}
                                                    <input
                                                        type="password"
                                                        class="input"
                                                        placeholder="New passcode (4+ chars)…"
                                                        prop:value=move || setup_new_pass.get()
                                                        on:input=move |ev| setup_new_pass.set(event_target_value(&ev))
                                                    />
                                                    <label class="hvb-check">
                                                        <input
                                                            type="checkbox"
                                                            prop:checked=move || auto_lock_pref.get()
                                                            on:change=move |ev| {
                                                                let checked = ev.target().and_then(|t| t.dyn_into::<web_sys::HtmlInputElement>().ok()).map(|i| i.checked()).unwrap_or(true);
                                                                auto_lock_pref.set(checked);
                                                            }
                                                        />
                                                        "Auto-lock on leave"
                                                    </label>
                                                    <button
                                                        type="button"
                                                        class="btn btn-sm btn-primary"
                                                        disabled=move || lock_busy.get() || setup_new_pass.get().trim().len() < 4
                                                        on:click=move |_| {
                                                            let cp = setup_cur_pass.get_untracked();
                                                            let np = setup_new_pass.get_untracked();
                                                            let auto_l = auto_lock_pref.get_untracked();
                                                            lock_busy.set(true);
                                                            lock_error.set(None);
                                                            lock_notice.set(None);
                                                            spawn_local(async move {
                                                                match tauri_invoke::<_, HiddenLockStatus>(
                                                                    "security_set_passcode",
                                                                    &serde_json::json!({
                                                                        "currentPasscode": if cp.trim().is_empty() { serde_json::Value::Null } else { serde_json::json!(cp) },
                                                                        "newPasscode": np,
                                                                        "autoLockOnLeave": auto_l,
                                                                    }),
                                                                ).await {
                                                                    Ok(next) => {
                                                                        setup_cur_pass.set(String::new());
                                                                        setup_new_pass.set(String::new());
                                                                        lock_notice.set(Some("FOTOSK Hidden passcode updated.".to_string()));
                                                                        hidden_lock.set(next);
                                                                    }
                                                                    Err(e) => lock_error.set(Some(e)),
                                                                }
                                                                lock_busy.set(false);
                                                            });
                                                        }
                                                    >{if has_code { "Update Passcode" } else { "Save Passcode" }}</button>
                                                    {has_code.then(|| view! {
                                                        <button
                                                            type="button"
                                                            class="btn btn-ghost btn-sm"
                                                            disabled=move || lock_busy.get()
                                                            on:click=move |_| {
                                                                lock_busy.set(true);
                                                                lock_error.set(None);
                                                                spawn_local(async move {
                                                                    match tauri_invoke::<_, HiddenLockStatus>(
                                                                        "security_remove_passcode",
                                                                        &serde_json::json!({ "currentPasscode": null }),
                                                                    ).await {
                                                                        Ok(next) => {
                                                                            lock_notice.set(Some("Custom passcode removed (system auth remains active).".to_string()));
                                                                            hidden_lock.set(next);
                                                                        }
                                                                        Err(e) => lock_error.set(Some(e)),
                                                                    }
                                                                    lock_busy.set(false);
                                                                });
                                                            }
                                                        >"Remove Passcode"</button>
                                                    })}
                                                </div>
                                            </div>
                                        }
                                    })}
                                </div>
                            }
                        })}
                        <div
                            node_ref=scroll_el_ref
                            class="timeline-scroll"
                            on:scroll=move |ev| {
                                if let Some(target) = ev.target().and_then(|t| t.dyn_into::<web_sys::HtmlElement>().ok()) {
                                    scroll_top.set(target.scroll_top() as f64);
                                    let cw = target.client_width() as f64;
                                    let ch = target.client_height() as f64;
                                    if cw > 80.0 {
                                        let w = (cw - 6.0).max(240.0);
                                        if (vp_width.get_untracked() - w).abs() > 2.0 {
                                            vp_width.set(w);
                                        }
                                    }
                                    if ch > 80.0 {
                                        vp_height.set(ch);
                                    }
                                }
                            }
                        >
                            <div
                                class="timeline-canvas"
                                data-bleed-top=move || if browse_level.get() == TimelineBrowseLevel::Days { "true" } else { "false" }
                                style=move || {
                                    let top_pull = if browse_level.get() == TimelineBrowseLevel::Days { 35.0 } else { 0.0 };
                                    format!("height:{:.0}px", layout_info.get().1 + 96.0 + top_pull)
                                }
                            >
                                {move || {
                                    let (layouts, _, packed_map) = layout_info.get();
                                    let top = scroll_top.get();
                                    let vh = vp_height.get();
                                    let overscan = vh * 1.1;
                                    let vis_min = (top - overscan).max(0.0);
                                    let vis_max = top + vh + overscan;
                                    let ord_ids = std::rc::Rc::new(all_ordered_ids.get());

                                    layouts
                                        .into_iter()
                                        .enumerate()
                                        .filter(|(_, bl)| bl.top + bl.height >= vis_min && bl.top <= vis_max)
                                        .map(|(bidx, bl)| {
                                            let bkey = bl.bucket.bucket_key.clone();
                                            let blabel = bl.bucket.label.clone();
                                            let bcount = bl.bucket.count;
                                            let packed = packed_map.get(&bkey).cloned();
                                            let ord_for_bucket = std::rc::Rc::clone(&ord_ids);

                                            view! {
                                                <div
                                                    class="timeline-bucket"
                                                    data-bucket=bkey
                                                    style=format!("position:absolute;top:{:.0}px;left:0;right:0;height:{:.0}px", bl.top, bl.height)
                                                >
                                                    {match packed {
                                                        None => view! {
                                                            <div class="bucket-placeholder">
                                                                <span>{format!("{blabel} · {} items…", format_comma_int(bcount))}</span>
                                                            </div>
                                                        }.into_any(),
                                                        Some((groups, _)) => {
                                                            let mut group_top = 0i32;
                                                            view! {
                                                                <div>
                                                                    {groups.into_iter().map(|g| {
                                                                        let y_base = group_top;
                                                                        group_top += g.total_height;
                                                                        let show_head = !g.label.is_empty();
                                                                        let row_y_offset = if show_head { 38 } else { 0 };
                                                                        let group_count: usize = g.rows.iter().map(|r| r.boxes.len()).sum();
                                                                        let ord = std::rc::Rc::clone(&ord_for_bucket);
                                                                        view! {
                                                                            <div class="day-group" style=format!("top:{y_base}px;height:{}px", g.total_height)>
                                                                                {show_head.then(|| view! {
                                                                                    <div class="day-header">
                                                                                        <span>{g.label.clone()}</span>
                                                                                        <span class="dh-count">{format_comma_int(group_count as i64)}</span>
                                                                                    </div>
                                                                                })}
                                                                                {g.rows.into_iter().flat_map(|row| row.boxes).map(move |bx| {
                                                                                    let it = bx.item;
                                                                                    let iid_click = it.id.clone();
                                                                                    let iid_sel = it.id.clone();
                                                                                    let iid_cls = it.id.clone();
                                                                                    let iid_chk = it.id.clone();
                                                                                    let is_stk = it.stack_count > 1;
                                                                                    let ord2 = std::rc::Rc::clone(&ord);
                                                                                    let ord3 = std::rc::Rc::clone(&ord);
                                                                                    let iid_attr = it.id.clone();
                                                                                    let iid_focus = it.id.clone();
                                                                                    let top_px = row_y_offset + bx.y;
                                                                                    view! {
                                                                                        <div
                                                                                            data-testid=format!("tl-tile-{bidx}")
                                                                                            data-media-id=iid_attr
                                                                                            class=move || {
                                                                                                let mut c = String::from("photo-tile");
                                                                                                if selected_ids.get().contains(&iid_cls) {
                                                                                                    c.push_str(" is-selected");
                                                                                                }
                                                                                                if sel.focused_id.get().as_deref() == Some(iid_focus.as_str()) {
                                                                                                    c.push_str(" is-focused");
                                                                                                }
                                                                                                if is_stk {
                                                                                                    c.push_str(" is-stacked");
                                                                                                }
                                                                                                c
                                                                                            }
                                                                                            style=format!("left:{}px;top:{}px;width:{}px;height:{}px", bx.x, top_px, bx.width, bx.height)
                                                                                            on:click=move |ev| {
                                                                                                let id_c = iid_click.clone();
                                                                                                let list = (*ord2).clone();
                                                                                                sel.handle_tile_click(&id_c, &list, &ev, || {
                                                                                                    on_open_lightbox.run((iid_click.clone(), (*ord2).clone()));
                                                                                                });
                                                                                            }
                                                                                        >
                                                                                            <img
                                                                                                src=it.thumb_url
                                                                                                loading="eager"
                                                                                                decoding="async"
                                                                                                draggable="false"
                                                                                                alt=""
                                                                                                on:error=move |ev| {
                                                                                                    if let Some(img) = ev.target().and_then(|t| t.dyn_into::<web_sys::HtmlElement>().ok()) {
                                                                                                        let _ = img.style().set_property("opacity", "0");
                                                                                                        if let Some(tile) = img.parent_element() {
                                                                                                            let _ = tile.class_list().add_1("is-broken");
                                                                                                        }
                                                                                                    }
                                                                                                }
                                                                                            />
                                                                                            <button
                                                                                                type="button"
                                                                                                class=move || if selected_ids.get().contains(&iid_chk) { "tile-select is-on" } else { "tile-select" }
                                                                                                aria-label="Select item"
                                                                                                on:click=move |ev| {
                                                                                                    ev.stop_propagation();
                                                                                                    sel.toggle_single(&iid_sel, &(*ord3), ev.shift_key());
                                                                                                }
                                                                                            />
                                                                                            {(it.media_type == "video" || it.stack_count > 1 || it.is_fav).then(|| view! {
                                                                                                <div class="tile-badges">
                                                                                                    {(it.media_type == "video").then(|| view! {
                                                                                                        <span class="tile-badge video">{format!("▶ {}", format_duration(it.duration_ms))}</span>
                                                                                                    })}
                                                                                                    {(it.stack_count > 1).then(|| view! {
                                                                                                        <span class="tile-badge stack">{format!("×{}", it.stack_count)}</span>
                                                                                                    })}
                                                                                                    {it.is_fav.then(|| view! {
                                                                                                        <span class="tile-badge">"★"</span>
                                                                                                    })}
                                                                                                </div>
                                                                                            })}
                                                                                            {it.is_offline.then(|| view! {
                                                                                                <span class="offline-badge" title="Cached preview — drive offline"><Icon name="cloud" size=10 /></span>
                                                                                            })}
                                                                                        </div>
                                                                                    }
                                                                                }).collect_view()}
                                                                            </div>
                                                                        }
                                                                    }).collect_view()}
                                                                </div>
                                                            }.into_any()
                                                        }
                                                    }}
                                                </div>
                                            }
                                        })
                                        .collect_view()
                                }}
                            </div>
                        </div>

                        {move || {
                            let (layouts, total_h, _) = layout_info.get();
                            (layouts.len() > 2).then(|| {
                                let vh = vp_height.get();
                                let cur_scroll = scroll_top.get();
                                let top_pull = if browse_level.get() == TimelineBrowseLevel::Days { 35.0 } else { 0.0 };
                                let max_scroll = (total_h + 96.0 + top_pull - vh).max(1.0);
                                let pad_y = 22.0f64;
                                let track_h = (vh - 208.0).clamp(240.0, 520.0);
                                let pill_h = track_h + pad_y * 2.0;

                                // Current active year matching the first visible bucket at top of viewport
                                // (so small 1-row months like Jan 2026 highlight 2026 instead of slipping into 2025)
                                let active_idx = if cur_scroll <= 4.0 {
                                    0
                                } else {
                                    let top_probe = cur_scroll + top_pull + 16.0;
                                    layouts
                                        .iter()
                                        .position(|l| l.top + l.height > top_probe)
                                        .unwrap_or_else(|| layouts.len().saturating_sub(1))
                                };
                                let active_bucket = &layouts[active_idx].bucket;
                                let active_short: String = active_bucket.bucket_key.chars().take(4).collect();
                                let active_year: String = if active_short.chars().all(|c| c.is_ascii_digit()) && active_short.len() == 4 {
                                    active_short
                                } else if active_bucket.label.eq_ignore_ascii_case("undated") {
                                    "—".to_string()
                                } else {
                                    active_bucket.label.clone()
                                };

                                // Algorithmic proportional year markers along exact scroll track coordinates
                                let mut raw_marks: Vec<(String, f64, f64)> = Vec::new();
                                for l in &layouts {
                                    let short_y: String = l.bucket.bucket_key.chars().take(4).collect();
                                    let lbl = if short_y.chars().all(|c| c.is_ascii_digit()) && short_y.len() == 4 {
                                        short_y
                                    } else if l.bucket.label.eq_ignore_ascii_case("undated") {
                                        "—".to_string()
                                    } else {
                                        l.bucket.label.clone()
                                    };
                                    if raw_marks.last().map(|(prev, _, _)| prev != &lbl).unwrap_or(true) {
                                        let frac = (l.top / max_scroll).clamp(0.0, 1.0);
                                        let y_px = pad_y + frac * track_h;
                                        raw_marks.push((lbl, l.top.min(max_scroll), y_px));
                                    }
                                }

                                // Weight each mark by vertical span so dominant years (e.g. 2021) beat 1-row years (e.g. 2024) in tight clusters
                                let bottom_y = pad_y + track_h;
                                let total_marks = raw_marks.len();
                                let spans: Vec<f64> = (0..total_marks)
                                    .map(|i| {
                                        let end_y = if i + 1 < total_marks { raw_marks[i + 1].2 } else { bottom_y };
                                        (end_y - raw_marks[i].2).max(0.0)
                                    })
                                    .collect();

                                // Pick non-overlapping year labels (>= 19px apart); always pin index 0 at top & anchor final span at bottom
                                const MIN_LABEL_GAP: f64 = 19.0;
                                let mut chosen = vec![false; total_marks];
                                if total_marks > 0 {
                                    chosen[0] = true;
                                }
                                let mut order: Vec<usize> = (1..total_marks).collect();
                                order.sort_by(|&a, &b| {
                                    spans[b].partial_cmp(&spans[a]).unwrap_or(std::cmp::Ordering::Equal)
                                });
                                for i in order {
                                    let y_i = raw_marks[i].2;
                                    // Keep labels clear of the very bottom cap if trailing mark will anchor bottom
                                    let conflicts = (0..total_marks).any(|j| {
                                        chosen[j] && (raw_marks[j].2 - y_i).abs() < MIN_LABEL_GAP
                                    });
                                    if !conflicts {
                                        chosen[i] = true;
                                    }
                                }

                                // Place trailing bottom cap when final section spans past lower 12% of track
                                let mut marks: Vec<(String, f64, f64, bool)> = Vec::with_capacity(total_marks + 1);
                                let shown_ys: Vec<f64> = raw_marks
                                    .iter()
                                    .enumerate()
                                    .filter(|(i, _)| chosen[*i])
                                    .map(|(i, m)| {
                                        if i + 1 == total_marks && m.0 == "—" && (bottom_y - m.2) > 26.0 {
                                            bottom_y
                                        } else {
                                            m.2
                                        }
                                    })
                                    .collect();
                                let mut last_dot_y = -100.0f64;
                                for (i, (lbl, y_top, y_px)) in raw_marks.into_iter().enumerate() {
                                    if chosen[i] {
                                        let is_trailing_undated = i + 1 == total_marks && lbl == "—" && (bottom_y - y_px) > 26.0;
                                        let display_y = if is_trailing_undated { bottom_y } else { y_px };
                                        marks.push((lbl, y_top, display_y, true));
                                    } else {
                                        let clear_of_labels = shown_ys.iter().all(|sy| (*sy - y_px).abs() >= 10.0);
                                        let clear_of_dots = (y_px - last_dot_y).abs() >= 5.0;
                                        if clear_of_labels && clear_of_dots {
                                            last_dot_y = y_px;
                                            marks.push((lbl, y_top, y_px, false));
                                        }
                                    }
                                }

                                let thumb_frac = (cur_scroll / max_scroll).clamp(0.0, 1.0);
                                let thumb_pct = thumb_frac * 100.0;

                                let scrub_to_pointer = {
                                    let layouts_p = layouts.clone();
                                    move |ev: &web_sys::PointerEvent, do_scroll: bool| {
                                        let Some(el) = scrubber_ref.get_untracked() else { return; };
                                        let html: &web_sys::HtmlElement = &el;
                                        let r = html.get_bounding_client_rect();
                                        let rel_y = (ev.client_y() as f64 - r.top()).clamp(pad_y, pad_y + track_h);
                                        let frac = ((rel_y - pad_y) / track_h).clamp(0.0, 1.0);
                                        let target_y = frac * max_scroll;
                                        let idx = layouts_p
                                            .partition_point(|l| l.top <= target_y)
                                            .saturating_sub(1)
                                            .min(layouts_p.len().saturating_sub(1));
                                        let tip = layouts_p
                                            .get(idx)
                                            .map(|l| l.bucket.label.clone())
                                            .unwrap_or_default();
                                        scrub_hover.set(Some((rel_y, tip)));
                                        if do_scroll {
                                            scroll_top.set(target_y);
                                            if let Some(sel_el) = scroll_el_ref.get_untracked() {
                                                let h: &web_sys::HtmlElement = &sel_el;
                                                h.set_scroll_top(target_y as i32);
                                            }
                                        }
                                    }
                                };
                                let s_down = scrub_to_pointer.clone();
                                let s_move = scrub_to_pointer.clone();

                                view! {
                                    <div
                                        node_ref=scrubber_ref
                                        data-active-year=active_year.clone()
                                        class=move || if scrub_dragging.get() { "date-scrubber is-dragging" } else { "date-scrubber" }
                                        style=format!("height:{pill_h:.0}px")
                                        aria-label="Date scrubber"
                                        on:pointerdown=move |ev: web_sys::PointerEvent| {
                                            if ev.button() != 0 { return; }
                                            ev.prevent_default();
                                            if let Some(el) = scrubber_ref.get_untracked() {
                                                let html: &web_sys::HtmlElement = &el;
                                                let _ = html.set_pointer_capture(ev.pointer_id());
                                            }
                                            scrub_dragging.set(true);
                                            s_down(&ev, true);
                                        }
                                        on:pointermove=move |ev: web_sys::PointerEvent| {
                                            s_move(&ev, scrub_dragging.get_untracked());
                                        }
                                        on:pointerup=move |ev: web_sys::PointerEvent| {
                                            if scrub_dragging.get_untracked() {
                                                scrub_dragging.set(false);
                                                if let Some(el) = scrubber_ref.get_untracked() {
                                                    let html: &web_sys::HtmlElement = &el;
                                                    let _ = html.release_pointer_capture(ev.pointer_id());
                                                }
                                            }
                                        }
                                        on:pointercancel=move |_| scrub_dragging.set(false)
                                        on:pointerleave=move |_| {
                                            if !scrub_dragging.get_untracked() {
                                                scrub_hover.set(None);
                                            }
                                        }
                                    >
                                        {move || scrub_hover.get().map(|(ry, lbl)| view! {
                                            <div class="scrub-tooltip" style=format!("top:{ry:.1}px")>{lbl}</div>
                                        })}
                                        <div class="fc-scrub-rail" aria-hidden="true">
                                            <div class="fc-scrub-thumb" style=format!("top:{thumb_pct:.2}%") />
                                        </div>
                                        <div class="scrub-track is-proportional">
                                            {marks.into_iter().map(|(lbl, y_top, y_px, show_lbl)| {
                                                let is_act = lbl == active_year;
                                                let tip = lbl.clone();
                                                let text = if show_lbl { lbl } else { "·".to_string() };
                                                let cls = match (show_lbl, is_act) {
                                                    (true, true) => "scrub-tick is-active",
                                                    (true, false) => "scrub-tick",
                                                    (false, true) => "scrub-tick is-dot is-active",
                                                    (false, false) => "scrub-tick is-dot",
                                                };
                                                view! {
                                                    <button
                                                        type="button"
                                                        class=cls
                                                        title=tip
                                                        style=format!("top:{y_px:.1}px")
                                                        on:click=move |ev| {
                                                            ev.stop_propagation();
                                                            scroll_top.set(y_top);
                                                            if let Some(el) = scroll_el_ref.get() {
                                                                let h: &web_sys::HtmlElement = &el;
                                                                h.set_scroll_top(y_top as i32);
                                                            }
                                                        }
                                                    >
                                                        {text}
                                                    </button>
                                                }
                                            }).collect_view()}
                                        </div>
                                    </div>
                                }
                            })
                        }}
                    </div>
                }.into_any()
            }}

            <div class="sr-only" data-testid="timeline-total-count">{move || total_count_memo.get()}</div>
        </div>
    }
}
