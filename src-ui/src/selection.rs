use leptos::prelude::*;
use std::collections::HashSet;
use std::rc::Rc;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ClientRectBox {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl ClientRectBox {
    pub fn from_points(x0: f64, y0: f64, x1: f64, y1: f64) -> Self {
        Self {
            left: x0.min(x1),
            top: y0.min(y1),
            right: x0.max(x1),
            bottom: y0.max(y1),
        }
    }

    pub fn width(&self) -> f64 {
        (self.right - self.left).max(0.0)
    }

    pub fn height(&self) -> f64 {
        (self.bottom - self.top).max(0.0)
    }
}

pub fn rects_intersect(a: ClientRectBox, b: ClientRectBox) -> bool {
    a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top
}

pub fn compute_range_selection(
    ordered_ids: &[String],
    anchor: Option<&str>,
    target: &str,
) -> Vec<String> {
    let Some(tgt_idx) = ordered_ids.iter().position(|id| id == target) else {
        return vec![target.to_string()];
    };
    let Some(anc_idx) = anchor.and_then(|a| ordered_ids.iter().position(|id| id == a)) else {
        return vec![target.to_string()];
    };
    let (lo, hi) = if anc_idx <= tgt_idx {
        (anc_idx, tgt_idx)
    } else {
        (tgt_idx, anc_idx)
    };
    ordered_ids[lo..=hi].to_vec()
}

pub fn compute_marquee_set(
    baseline: &HashSet<String>,
    hit_ids: &[String],
    toggle_mod: bool,
    additive_shift: bool,
) -> HashSet<String> {
    if toggle_mod {
        let mut next = baseline.clone();
        for id in hit_ids {
            if !next.insert(id.clone()) {
                next.remove(id);
            }
        }
        return next;
    }
    if additive_shift {
        let mut next = baseline.clone();
        for id in hit_ids {
            next.insert(id.clone());
        }
        return next;
    }
    hit_ids.iter().cloned().collect()
}

#[derive(Clone, Copy)]
pub struct SelectionController {
    pub select_mode: RwSignal<bool>,
    pub selected_ids: RwSignal<HashSet<String>>,
    pub anchor_id: RwSignal<Option<String>>,
    pub focused_id: RwSignal<Option<String>>,
    pub suppress_click_until_ms: RwSignal<f64>,
}

impl SelectionController {
    pub fn new() -> Self {
        Self {
            select_mode: RwSignal::new(false),
            selected_ids: RwSignal::new(HashSet::new()),
            anchor_id: RwSignal::new(None),
            focused_id: RwSignal::new(None),
            suppress_click_until_ms: RwSignal::new(0.0),
        }
    }

    pub fn new_with_mode(select_mode: RwSignal<bool>) -> Self {
        Self {
            select_mode,
            selected_ids: RwSignal::new(HashSet::new()),
            anchor_id: RwSignal::new(None),
            focused_id: RwSignal::new(None),
            suppress_click_until_ms: RwSignal::new(0.0),
        }
    }

    pub fn toggle_select_mode(&self) {
        let next = !self.select_mode.get_untracked();
        self.select_mode.set(next);
        if !next {
            self.selected_ids.set(HashSet::new());
            self.anchor_id.set(None);
        }
    }

    pub fn clear(&self) {
        self.selected_ids.set(HashSet::new());
        self.anchor_id.set(None);
        self.select_mode.set(false);
    }

    pub fn select_all(&self, ordered: &[String]) {
        if ordered.is_empty() {
            return;
        }
        let set: HashSet<String> = ordered.iter().cloned().collect();
        self.selected_ids.set(set);
        if self.anchor_id.get_untracked().is_none() {
            self.anchor_id.set(ordered.first().cloned());
        }
        self.select_mode.set(true);
    }

    pub fn toggle_single(&self, id: &str, ordered: &[String], shift: bool) {
        if shift {
            let anc = self.anchor_id.get_untracked();
            let range = compute_range_selection(ordered, anc.as_deref(), id);
            self.selected_ids.update(|s| {
                for r in range {
                    s.insert(r);
                }
            });
            if self.anchor_id.get_untracked().is_none() {
                self.anchor_id.set(Some(id.to_string()));
            }
            self.focused_id.set(Some(id.to_string()));
            return;
        }
        self.selected_ids.update(|s| {
            if !s.insert(id.to_string()) {
                s.remove(id);
            }
        });
        self.anchor_id.set(Some(id.to_string()));
        self.focused_id.set(Some(id.to_string()));
    }

    /// Unified click handler for grid photo tiles:
    /// - Immediately ignores synthetic click fired right after a marquee drag release.
    /// - `Shift + Click`: selects contiguous range from anchor to target (never opens lightbox).
    /// - `Cmd/Ctrl + Click` OR `select_mode == true`: toggles item selection anywhere on tile.
    /// - Default click: records focus/anchor and opens lightbox.
    pub fn handle_tile_click<F>(
        &self,
        id: &str,
        ordered: &[String],
        ev: &web_sys::MouseEvent,
        on_open: F,
    ) where
        F: FnOnce(),
    {
        if js_sys::Date::now() < self.suppress_click_until_ms.get_untracked() {
            ev.stop_propagation();
            return;
        }
        let shift = ev.shift_key();
        let mod_key = ev.meta_key() || ev.ctrl_key();
        if shift {
            ev.prevent_default();
            self.toggle_single(id, ordered, true);
            return;
        }
        if mod_key || self.select_mode.get_untracked() {
            ev.prevent_default();
            self.toggle_single(id, ordered, false);
            return;
        }
        self.focused_id.set(Some(id.to_string()));
        self.anchor_id.set(Some(id.to_string()));
        on_open();
    }
}

/// Active grid keyboard-action bridge stored via context on the App root so `Cmd+A`,
/// `Shift+Cmd+A`, `Esc`, `.`, `Cmd+I`, `Cmd+L`, `Cmd+R`, `Space`, and `Backspace/Delete`
/// work consistently across whichever photo grid view is currently mounted.
#[derive(Clone)]
pub struct GridShortcutsBridge {
    pub active_select_mode: RwSignal<bool>,
    pub has_selection_count: RwSignal<usize>,
    pub owner_token: RwSignal<u64>,
    pub next_token: std::sync::Arc<std::sync::atomic::AtomicU64>,
    pub on_select_all: StoredValue<Option<Rc<dyn Fn()>>, LocalStorage>,
    pub on_clear: StoredValue<Option<Rc<dyn Fn()>>, LocalStorage>,
    pub on_open_focused: StoredValue<Option<Rc<dyn Fn()>>, LocalStorage>,
    pub on_info_focused: StoredValue<Option<Rc<dyn Fn()>>, LocalStorage>,
    pub on_favorite: StoredValue<Option<Rc<dyn Fn()>>, LocalStorage>,
    pub on_hide: StoredValue<Option<Rc<dyn Fn()>>, LocalStorage>,
    pub on_rotate: StoredValue<Option<Rc<dyn Fn()>>, LocalStorage>,
    pub on_trash: StoredValue<Option<Rc<dyn Fn()>>, LocalStorage>,
    pub sort_mode: RwSignal<String>,
    pub sub_filter: RwSignal<String>,
    pub year_filter: RwSignal<String>,
    pub month_filter: RwSignal<String>,
    pub available_years: RwSignal<Vec<String>>,
    pub timeline_supports_controls: RwSignal<bool>,
    pub grid_supports_select: RwSignal<bool>,
    pub open_with_info: RwSignal<bool>,
}

impl GridShortcutsBridge {
    pub fn new(active_select_mode: RwSignal<bool>) -> Self {
        Self {
            active_select_mode,
            has_selection_count: RwSignal::new(0),
            owner_token: RwSignal::new(0),
            next_token: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(1)),
            on_select_all: StoredValue::new_local(None),
            on_clear: StoredValue::new_local(None),
            on_open_focused: StoredValue::new_local(None),
            on_info_focused: StoredValue::new_local(None),
            on_favorite: StoredValue::new_local(None),
            on_hide: StoredValue::new_local(None),
            on_rotate: StoredValue::new_local(None),
            on_trash: StoredValue::new_local(None),
            sort_mode: RwSignal::new("newest".to_string()),
            sub_filter: RwSignal::new("all".to_string()),
            year_filter: RwSignal::new("all".to_string()),
            month_filter: RwSignal::new("all".to_string()),
            available_years: RwSignal::new(Vec::new()),
            timeline_supports_controls: RwSignal::new(false),
            grid_supports_select: RwSignal::new(false),
            open_with_info: RwSignal::new(false),
        }
    }

    pub fn alloc_owner(&self) -> u64 {
        let id = self.next_token.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.owner_token.set(id);
        self.grid_supports_select.set(true);
        id
    }

    pub fn release_owner(&self, id: u64) {
        if self.owner_token.get_untracked() == id {
            self.grid_supports_select.set(false);
            self.has_selection_count.set(0);
            self.active_select_mode.set(false);
            self.on_select_all.set_value(None);
            self.on_clear.set_value(None);
            self.on_open_focused.set_value(None);
            self.on_info_focused.set_value(None);
            self.on_favorite.set_value(None);
            self.on_hide.set_value(None);
            self.on_rotate.set_value(None);
            self.on_trash.set_value(None);
        }
    }
}

/// Registers standard Apple/Google Photos shortcuts (`Select All`, `Clear`, `Open`, `Info`,
/// `Favorite`, `Hide`, `Rotate`, `Trash`) for any photo grid holding a `SelectionController`
/// and an `ordered_ids` getter. Cleans up safely via monotonic `owner_token`.
pub fn register_grid_shortcuts(
    sel: SelectionController,
    get_ordered: Rc<dyn Fn() -> Vec<String>>,
    on_open_lightbox: Callback<(String, Vec<String>)>,
    is_trash: RwSignal<bool>,
    is_hidden: RwSignal<bool>,
    on_mutated: Callback<()>,
) {
    let Some(bridge) = use_context::<GridShortcutsBridge>() else {
        return;
    };
    let owner = bridge.alloc_owner();

    Effect::new(move |_| {
        bridge.has_selection_count.set(sel.selected_ids.get().len());
    });

    let g1 = Rc::clone(&get_ordered);
    bridge.on_select_all.set_value(Some(Rc::new(move || {
        let ord = g1();
        sel.select_all(&ord);
    })));
    bridge.on_clear.set_value(Some(Rc::new(move || {
        sel.clear();
    })));

    let g2 = Rc::clone(&get_ordered);
    let b_open = bridge.clone();
    bridge.on_open_focused.set_value(Some(Rc::new(move || {
        let ord = g2();
        let target = sel
            .focused_id
            .get_untracked()
            .filter(|id| ord.iter().any(|x| x == id))
            .or_else(|| sel.selected_ids.get_untracked().into_iter().next())
            .or_else(|| ord.first().cloned());
        if let Some(id) = target {
            b_open.open_with_info.set(false);
            on_open_lightbox.run((id, ord));
        }
    })));

    let g3 = Rc::clone(&get_ordered);
    let b_info = bridge.clone();
    bridge.on_info_focused.set_value(Some(Rc::new(move || {
        let ord = g3();
        let target = sel
            .focused_id
            .get_untracked()
            .filter(|id| ord.iter().any(|x| x == id))
            .or_else(|| sel.selected_ids.get_untracked().into_iter().next())
            .or_else(|| ord.first().cloned());
        if let Some(id) = target {
            b_info.open_with_info.set(true);
            on_open_lightbox.run((id, ord));
        }
    })));

    let targets_for_action = move || -> Vec<String> {
        let s: Vec<String> = sel.selected_ids.get_untracked().into_iter().collect();
        if !s.is_empty() {
            s
        } else if let Some(f) = sel.focused_id.get_untracked() {
            vec![f]
        } else {
            Vec::new()
        }
    };

    bridge.on_favorite.set_value(Some(Rc::new(move || {
        let ids = targets_for_action();
        if ids.is_empty() { return; }
        wasm_bindgen_futures::spawn_local(async move {
            if crate::tauri::tauri_invoke_unit("timeline_set_favorite", &serde_json::json!({ "mediaIds": ids, "value": true })).await.is_ok() {
                on_mutated.run(());
            }
        });
    })));

    bridge.on_hide.set_value(Some(Rc::new(move || {
        let ids = targets_for_action();
        if ids.is_empty() { return; }
        let next_hidden = !is_hidden.get_untracked();
        wasm_bindgen_futures::spawn_local(async move {
            if crate::tauri::tauri_invoke_unit("timeline_set_archived", &serde_json::json!({ "mediaIds": ids, "value": next_hidden })).await.is_ok() {
                sel.clear();
                on_mutated.run(());
            }
        });
    })));

    bridge.on_rotate.set_value(Some(Rc::new(move || {
        let ids = targets_for_action();
        if ids.is_empty() { return; }
        wasm_bindgen_futures::spawn_local(async move {
            if crate::tauri::tauri_invoke_unit("media_quick_rotate", &serde_json::json!({ "mediaIds": ids, "deltaDeg": -90 })).await.is_ok() {
                on_mutated.run(());
            }
        });
    })));

    bridge.on_trash.set_value(Some(Rc::new(move || {
        let ids = targets_for_action();
        if ids.is_empty() { return; }
        let next_trash = !is_trash.get_untracked();
        wasm_bindgen_futures::spawn_local(async move {
            if crate::tauri::tauri_invoke_unit("timeline_set_trashed", &serde_json::json!({ "mediaIds": ids, "value": next_trash })).await.is_ok() {
                sel.clear();
                on_mutated.run(());
            }
        });
    })));

    on_cleanup(move || bridge.release_owner(owner));
}

/// Attaches mouse rubber-band marquee selection to any scrollable grid element whose photo tiles
/// expose `data-media-id="..."`. Cleans up window listeners automatically on unmount.
pub fn install_marquee_drag(
    container_ref: NodeRef<leptos::html::Div>,
    sel: SelectionController,
    marquee_rect: RwSignal<Option<ClientRectBox>>,
) {
    #[derive(Clone, Default)]
    struct DragState {
        active: bool,
        dragging: bool,
        start_client_x: f64,
        start_client_y: f64,
        start_content_y: f64,
        last_client_x: f64,
        last_client_y: f64,
        shift: bool,
        toggle: bool,
        baseline: HashSet<String>,
    }

    let state = Rc::new(std::cell::RefCell::new(DragState::default()));
    let down_cb = StoredValue::new_local(None::<Closure<dyn FnMut(web_sys::MouseEvent)>>);
    let move_cb = StoredValue::new_local(None::<Closure<dyn FnMut(web_sys::MouseEvent)>>);
    let up_cb = StoredValue::new_local(None::<Closure<dyn FnMut(web_sys::MouseEvent)>>);

    let update_hit_tiles = move |container: &web_sys::HtmlElement, rect_box: ClientRectBox, drag: &DragState| {
        let mut hits = Vec::new();
        if let Ok(nodes) = container.query_selector_all("[data-media-id]") {
            let len = nodes.length();
            for i in 0..len {
                let Some(node) = nodes.get(i) else { continue };
                let Ok(el) = node.dyn_into::<web_sys::Element>() else { continue };
                let Some(mid) = el.get_attribute("data-media-id") else { continue };
                let r = el.get_bounding_client_rect();
                let tile_box = ClientRectBox {
                    left: r.left(),
                    top: r.top(),
                    right: r.right(),
                    bottom: r.bottom(),
                };
                if rects_intersect(rect_box, tile_box) {
                    hits.push(mid);
                }
            }
        }
        let next = compute_marquee_set(&drag.baseline, &hits, drag.toggle, drag.shift);
        sel.selected_ids.set(next);
    };

    let state_down = Rc::clone(&state);
    let state_move = Rc::clone(&state);
    let state_up = Rc::clone(&state);

    Effect::new(move |_| {
        let Some(container_el) = container_ref.get() else {
            return;
        };
        let html_el: web_sys::HtmlElement = container_el.clone().into();
        let Some(win) = web_sys::window() else {
            return;
        };

        // Clean prior attachments if Effect re-runs when container node changes
        down_cb.update_value(|opt| {
            if let Some(c) = opt.take() {
                let _ = html_el.remove_event_listener_with_callback("mousedown", c.as_ref().unchecked_ref());
            }
        });
        move_cb.update_value(|opt| {
            if let Some(c) = opt.take() {
                let _ = win.remove_event_listener_with_callback("mousemove", c.as_ref().unchecked_ref());
            }
        });
        up_cb.update_value(|opt| {
            if let Some(c) = opt.take() {
                let _ = win.remove_event_listener_with_callback("mouseup", c.as_ref().unchecked_ref());
            }
        });

        let c_for_down = html_el.clone();
        let sd = Rc::clone(&state_down);
        let md = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |ev: web_sys::MouseEvent| {
            if ev.button() != 0 {
                return;
            }
            if let Some(t_el) = ev.target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()) {
                let tag = t_el.tag_name();
                if matches!(tag.as_str(), "INPUT" | "TEXTAREA" | "SELECT" | "OPTION") {
                    return;
                }
                if t_el.closest("button.tile-select, button.sel-check, .selection-bar, .timeline-scrubber, .scrubber-rail").ok().flatten().is_some() {
                    return;
                }
            }
            let c_rect = c_for_down.get_bounding_client_rect();
            let start_content_y = (ev.client_y() as f64) - c_rect.top() + (c_for_down.scroll_top() as f64);
            let mut st = sd.borrow_mut();
            st.active = true;
            st.dragging = false;
            st.start_client_x = ev.client_x() as f64;
            st.start_client_y = ev.client_y() as f64;
            st.start_content_y = start_content_y;
            st.last_client_x = st.start_client_x;
            st.last_client_y = st.start_client_y;
            st.shift = ev.shift_key();
            st.toggle = ev.meta_key() || ev.ctrl_key();
            st.baseline = sel.selected_ids.get_untracked();
        });
        let _ = html_el.add_event_listener_with_callback("mousedown", md.as_ref().unchecked_ref());
        down_cb.set_value(Some(md));

        let c_for_move = html_el.clone();
        let sm = Rc::clone(&state_move);
        let mm = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |ev: web_sys::MouseEvent| {
            let mut st = sm.borrow_mut();
            if !st.active {
                return;
            }
            let cx = ev.client_x() as f64;
            let cy = ev.client_y() as f64;
            st.last_client_x = cx;
            st.last_client_y = cy;
            let dx = (cx - st.start_client_x).abs();
            let dy = (cy - st.start_client_y).abs();
            if !st.dragging && (dx < 6.0 && dy < 6.0) {
                return;
            }
            ev.prevent_default();
            st.dragging = true;

            // Gentle edge auto-scroll when dragging near top or bottom of the scroll container
            let c_rect = c_for_move.get_bounding_client_rect();
            if cy > c_rect.bottom() - 32.0 {
                c_for_move.set_scroll_top(c_for_move.scroll_top() + 18);
            } else if cy < c_rect.top() + 32.0 {
                c_for_move.set_scroll_top((c_for_move.scroll_top() - 18).max(0));
            }
            let cur_rect = c_for_move.get_bounding_client_rect();
            let origin_y = cur_rect.top() + st.start_content_y - (c_for_move.scroll_top() as f64);
            let box_rect = ClientRectBox::from_points(st.start_client_x, origin_y, cx, cy);
            marquee_rect.set(Some(box_rect));
            update_hit_tiles(&c_for_move, box_rect, &st);
        });
        let _ = win.add_event_listener_with_callback("mousemove", mm.as_ref().unchecked_ref());
        move_cb.set_value(Some(mm));

        let c_for_up = html_el.clone();
        let su = Rc::clone(&state_up);
        let mu = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |_ev: web_sys::MouseEvent| {
            let mut st = su.borrow_mut();
            if !st.active {
                return;
            }
            let was_dragging = st.dragging;
            st.active = false;
            st.dragging = false;
            marquee_rect.set(None);
            if was_dragging {
                let c_rect = c_for_up.get_bounding_client_rect();
                let origin_y = c_rect.top() + st.start_content_y - (c_for_up.scroll_top() as f64);
                let box_rect = ClientRectBox::from_points(st.start_client_x, origin_y, st.last_client_x, st.last_client_y);
                update_hit_tiles(&c_for_up, box_rect, &st);
                sel.suppress_click_until_ms.set(js_sys::Date::now() + 90.0);
                if !sel.selected_ids.get_untracked().is_empty() && sel.anchor_id.get_untracked().is_none() {
                    if let Some(first_id) = sel.selected_ids.get_untracked().iter().next().cloned() {
                        sel.anchor_id.set(Some(first_id));
                    }
                }
            }
        });
        let _ = win.add_event_listener_with_callback("mouseup", mu.as_ref().unchecked_ref());
        up_cb.set_value(Some(mu));
    });

    on_cleanup(move || {
        marquee_rect.set(None);
        if let Some(container_el) = container_ref.get_untracked() {
            let html_el: web_sys::HtmlElement = container_el.into();
            down_cb.update_value(|opt| {
                if let Some(c) = opt.take() {
                    let _ = html_el.remove_event_listener_with_callback("mousedown", c.as_ref().unchecked_ref());
                }
            });
        }
        if let Some(win) = web_sys::window() {
            move_cb.update_value(|opt| {
                if let Some(c) = opt.take() {
                    let _ = win.remove_event_listener_with_callback("mousemove", c.as_ref().unchecked_ref());
                }
            });
            up_cb.update_value(|opt| {
                if let Some(c) = opt.take() {
                    let _ = win.remove_event_listener_with_callback("mouseup", c.as_ref().unchecked_ref());
                }
            });
        }
    });
}

#[component]
pub fn MarqueeOverlay(rect: RwSignal<Option<ClientRectBox>>) -> impl IntoView {
    view! {
        {move || rect.get().map(|r| view! {
            <div
                class="marquee-box"
                data-testid="marquee-selection-box"
                style=format!(
                    "left:{:.0}px;top:{:.0}px;width:{:.0}px;height:{:.0}px",
                    r.left, r.top, r.width(), r.height()
                )
            />
        })}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shift_range_selects_forward_and_backward_contiguously() {
        let ord = vec![
            "a".to_string(),
            "b".to_string(),
            "c".to_string(),
            "d".to_string(),
            "e".to_string(),
        ];
        assert_eq!(compute_range_selection(&ord, Some("b"), "d"), vec!["b", "c", "d"]);
        assert_eq!(compute_range_selection(&ord, Some("e"), "b"), vec!["b", "c", "d", "e"]);
        assert_eq!(compute_range_selection(&ord, None, "c"), vec!["c"]);
    }

    #[test]
    fn marquee_intersection_and_modifier_modes_work() {
        let m = ClientRectBox::from_points(100.0, 100.0, 220.0, 220.0);
        assert!(rects_intersect(m, ClientRectBox::from_points(180.0, 180.0, 300.0, 300.0)));
        assert!(!rects_intersect(m, ClientRectBox::from_points(225.0, 100.0, 320.0, 220.0)));

        let mut base = HashSet::new();
        base.insert("a".to_string());
        base.insert("b".to_string());

        let rep = compute_marquee_set(&base, &["c".into(), "d".into()], false, false);
        assert_eq!(rep.len(), 2);
        assert!(rep.contains("c") && rep.contains("d") && !rep.contains("a"));

        let add = compute_marquee_set(&base, &["b".into(), "c".into()], false, true);
        assert_eq!(add.len(), 3);

        let tog = compute_marquee_set(&base, &["b".into(), "c".into()], true, false);
        assert!(tog.contains("a") && !tog.contains("b") && tog.contains("c"));
    }
}
