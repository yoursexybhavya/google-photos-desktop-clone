#![allow(dead_code)]

use leptos::prelude::*;
use std::cell::RefCell;
use std::rc::Rc;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{Element, HtmlElement, KeyboardEvent, PointerEvent, ResizeObserver};

pub const SAFE_INSET: f64 = 16.0;
pub const TOP_CAPSULE_H: f64 = 44.0;
pub const DOCK_H: f64 = 50.0;
pub const TOP_MARGIN: f64 = 12.0;
pub const DOCK_MARGIN: f64 = 14.0;

pub const SPRING_RESPONSE: f64 = 0.35;
pub const SPRING_DAMPING_RATIO: f64 = 0.85;
pub const SETTLE_DISTANCE: f64 = 0.35;
pub const SETTLE_VELOCITY: f64 = 4.0;
pub const MAX_SUBSTEP: f64 = 1.0 / 120.0;
pub const MAX_SUBSTEPS: u32 = 6;

pub const SNAP_ENTER_K: f64 = 0.52;
pub const SNAP_PREVIEW_K: f64 = 0.16;
pub const PULL_STRENGTH: f64 = 0.18;
pub const PULL_FLOOR: f64 = 0.28;
pub const RUBBER_FACTOR: f64 = 2.8;
pub const RUBBER_MAX: f64 = 56.0;
pub const THROW_PROJECTION: f64 = 0.045;
pub const MAX_VELOCITY: f64 = 4000.0;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pos {
    pub x: f64,
    pub y: f64,
}

impl Pos {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };

    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }
}

pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    v.max(lo).min(hi)
}

/// Hermite smoothstep curve used for magnetic slot gravity.
pub fn smoothstep(t: f64) -> f64 {
    let x = clamp(t, 0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

#[derive(Clone, Copy, Debug)]
pub struct Spring {
    pub stiffness: f64,
    pub damping: f64,
    pub omega: f64,
}

pub const SPRING: Spring = Spring {
    // response 0.35s, zeta 0.85 -> omega = 2*pi/0.35 = 17.952 rad/s
    stiffness: 322.28,
    damping: 30.52,
    omega: 17.952,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Preset {
    Rail,
    Top,
    Bottom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    LeftTop,
    LeftMid,
    LeftBottom,
    RightTop,
    RightMid,
    RightBottom,
    TopLeft,
    TopCenter,
    TopRight,
    BottomLeft,
    BottomCenter,
    BottomRight,
    Free,
}

impl Slot {
    pub fn id(self) -> &'static str {
        match self {
            Slot::LeftTop => "left-top",
            Slot::LeftMid => "left-mid",
            Slot::LeftBottom => "left-bottom",
            Slot::RightTop => "right-top",
            Slot::RightMid => "right-mid",
            Slot::RightBottom => "right-bottom",
            Slot::TopLeft => "top-left",
            Slot::TopCenter => "top-center",
            Slot::TopRight => "top-right",
            Slot::BottomLeft => "bottom-left",
            Slot::BottomCenter => "bottom-center",
            Slot::BottomRight => "bottom-right",
            Slot::Free => "free",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Slot::LeftTop => "Left · Top",
            Slot::LeftMid => "Left · Middle",
            Slot::LeftBottom => "Left · Bottom",
            Slot::RightTop => "Right · Top",
            Slot::RightMid => "Right · Middle",
            Slot::RightBottom => "Right · Bottom",
            Slot::TopLeft => "Top · Left",
            Slot::TopCenter => "Top · Center",
            Slot::TopRight => "Top · Right",
            Slot::BottomLeft => "Bottom · Left",
            Slot::BottomCenter => "Bottom · Center",
            Slot::BottomRight => "Bottom · Right",
            Slot::Free => "Free Roam",
        }
    }

    pub fn from_id(id: &str) -> Option<Slot> {
        Some(match id {
            "left-top" => Slot::LeftTop,
            "left-mid" => Slot::LeftMid,
            "left-bottom" => Slot::LeftBottom,
            "right-top" => Slot::RightTop,
            "right-mid" => Slot::RightMid,
            "right-bottom" => Slot::RightBottom,
            "top-left" => Slot::TopLeft,
            "top-center" => Slot::TopCenter,
            "top-right" => Slot::TopRight,
            "bottom-left" => Slot::BottomLeft,
            "bottom-center" => Slot::BottomCenter,
            "bottom-right" => Slot::BottomRight,
            "free" => Slot::Free,
            _ => return None,
        })
    }

    pub fn rail_order(index: usize) -> Option<Slot> {
        Some(match index {
            0 => Slot::LeftTop,
            1 => Slot::LeftMid,
            2 => Slot::LeftBottom,
            3 => Slot::RightTop,
            4 => Slot::RightMid,
            5 => Slot::RightBottom,
            _ => return None,
        })
    }

    pub fn default_for(preset: Preset) -> Self {
        match preset {
            Preset::Rail => Slot::LeftMid,
            Preset::Top => Slot::TopCenter,
            Preset::Bottom => Slot::BottomCenter,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Bands {
    pub top: f64,
    pub bottom: f64,
    pub left: f64,
    pub right: f64,
}

pub fn reserved_bands(viewport_h: f64) -> Bands {
    let compact = viewport_h < 700.0;
    Bands {
        top: TOP_MARGIN + if compact { 40.0 } else { TOP_CAPSULE_H } + TOP_MARGIN,
        bottom: DOCK_MARGIN + DOCK_H + DOCK_MARGIN,
        left: SAFE_INSET,
        right: SAFE_INSET,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct SlotRect {
    pub slot: Slot,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl SlotRect {
    pub fn center(&self) -> Pos {
        Pos::new(self.x + self.w * 0.5, self.y + self.h * 0.5)
    }
}

/// Six magnetic anchor slots for the movable navigation rail.
pub fn rail_slots(w: f64, h: f64, vw: f64, vh: f64) -> Vec<SlotRect> {
    let b = reserved_bands(vh);
    let min_y = b.top;
    let max_y = (vh - h - b.bottom).max(min_y);
    let mid_y = clamp((vh - h) * 0.5, min_y, max_y);
    let left_x = b.left;
    let right_x = (vw - w - b.right).max(left_x);

    vec![
        SlotRect { slot: Slot::LeftTop, x: left_x, y: min_y, w, h },
        SlotRect { slot: Slot::LeftMid, x: left_x, y: mid_y, w, h },
        SlotRect { slot: Slot::LeftBottom, x: left_x, y: max_y, w, h },
        SlotRect { slot: Slot::RightTop, x: right_x, y: min_y, w, h },
        SlotRect { slot: Slot::RightMid, x: right_x, y: mid_y, w, h },
        SlotRect { slot: Slot::RightBottom, x: right_x, y: max_y, w, h },
    ]
}

/// Three horizontal magnetic anchor slots for the movable top/bottom islands.
pub fn band_slots(preset: Preset, w: f64, h: f64, vw: f64, vh: f64) -> Vec<SlotRect> {
    let b = reserved_bands(vh);
    let is_top = matches!(preset, Preset::Top);
    let y = if is_top {
        TOP_MARGIN
    } else {
        (vh - h - DOCK_MARGIN).max(b.top)
    };
    let left = b.left;
    let max_x = (vw - w - b.right).max(left);
    let center = clamp((vw - w) * 0.5, left, max_x);
    let (l, c, r) = if is_top {
        (Slot::TopLeft, Slot::TopCenter, Slot::TopRight)
    } else {
        (Slot::BottomLeft, Slot::BottomCenter, Slot::BottomRight)
    };
    vec![
        SlotRect { slot: l, x: left, y, w, h },
        SlotRect { slot: c, x: center, y, w, h },
        SlotRect { slot: r, x: max_x, y, w, h },
    ]
}

#[derive(Clone, Copy, Debug)]
pub struct Magnetic {
    pub target: Option<SlotRect>,
    pub k: f64,
    pub offset: Pos,
}

/// Compute magnetic gravity toward nearest defined slot while preserving cursor ownership.
pub fn magnetic_pull(pos: Pos, slots: &[SlotRect], w: f64, h: f64, vw: f64, vh: f64) -> Magnetic {
    let threshold = clamp(vw.min(vh) * 0.24, 120.0, 220.0);
    let cx = pos.x + w * 0.5;
    let cy = pos.y + h * 0.5;
    let mut best: Option<(SlotRect, f64)> = None;

    for slot in slots {
        let c = slot.center();
        let d = (c.x - cx).hypot(c.y - cy);
        let k = smoothstep(1.0 - d / threshold);
        if best.map_or(true, |(_, bk)| k > bk) {
            best = Some((*slot, k));
        }
    }

    match best {
        Some((slot, k)) => Magnetic {
            target: Some(slot),
            k,
            offset: Pos::new(
                (slot.x - pos.x) * k * PULL_STRENGTH,
                (slot.y - pos.y) * k * PULL_STRENGTH,
            ),
        },
        None => Magnetic {
            target: None,
            k: 0.0,
            offset: Pos::ZERO,
        },
    }
}

pub fn bounds(preset: Preset, w: f64, h: f64, vw: f64, vh: f64) -> (f64, f64, f64, f64) {
    let b = reserved_bands(vh);
    let min_x = b.left;
    let max_x = (vw - w - b.right).max(min_x);
    let (min_y, max_y) = match preset {
        Preset::Rail => (b.top, (vh - h - b.bottom).max(b.top)),
        Preset::Top => (TOP_MARGIN, (vh - h - b.bottom).max(TOP_MARGIN)),
        Preset::Bottom => (b.top, (vh - h - DOCK_MARGIN).max(b.top)),
    };
    (min_x, max_x, min_y, max_y)
}

fn band_axis(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo - (RUBBER_FACTOR * (lo - v).sqrt()).min(RUBBER_MAX)
    } else if v > hi {
        hi + (RUBBER_FACTOR * (v - hi).sqrt()).min(RUBBER_MAX)
    } else {
        v
    }
}

pub fn rubberize(preset: Preset, pos: Pos, w: f64, h: f64, vw: f64, vh: f64) -> Pos {
    let (min_x, max_x, min_y, max_y) = bounds(preset, w, h, vw, vh);
    Pos::new(band_axis(pos.x, min_x, max_x), band_axis(pos.y, min_y, max_y))
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Motion {
    pub pos: Pos,
    pub vel: Pos,
    pub target: Option<Pos>,
}

impl Motion {
    pub fn step(&mut self, frame_dt: f64) -> bool {
        let Some(target) = self.target else {
            return false;
        };
        let dt = frame_dt.clamp(0.001, 0.05);
        let steps = ((dt / MAX_SUBSTEP).ceil() as u32).clamp(1, MAX_SUBSTEPS);
        let h = dt / steps as f64;

        for _ in 0..steps {
            let ax = -SPRING.stiffness * (self.pos.x - target.x) - SPRING.damping * self.vel.x;
            let ay = -SPRING.stiffness * (self.pos.y - target.y) - SPRING.damping * self.vel.y;
            self.vel.x += ax * h;
            self.vel.y += ay * h;
            self.pos.x += self.vel.x * h;
            self.pos.y += self.vel.y * h;
        }

        let dx = self.pos.x - target.x;
        let dy = self.pos.y - target.y;
        if dx.hypot(dy) < SETTLE_DISTANCE && self.vel.x.hypot(self.vel.y) < SETTLE_VELOCITY {
            self.pos = target;
            self.vel = Pos::ZERO;
            self.target = None;
            false
        } else {
            true
        }
    }

    pub fn snap_to(&mut self, target: Pos, reduced_motion: bool) {
        if reduced_motion {
            self.pos = target;
            self.vel = Pos::ZERO;
            self.target = None;
        } else {
            self.target = Some(target);
        }
    }
}

thread_local! {
    static LIVE: RefCell<Vec<CrystalIsland>> = const { RefCell::new(Vec::new()) };
    static FRAMES: RefCell<std::collections::HashMap<usize, i32>> =
        RefCell::new(std::collections::HashMap::new());
}

#[derive(Clone)]
pub struct CrystalIsland {
    inner: Rc<RefCell<Inner>>,
}

struct Inner {
    el: HtmlElement,
    handle: HtmlElement,
    preset: Preset,
    slot: Slot,
    mode: &'static str,
    rect: (f64, f64),
    slots: Vec<SlotRect>,
    slot_els: Vec<HtmlElement>,
    motion: Motion,
    drag: Option<Drag>,
    pending: Option<Pos>,
    last_frame_ms: f64,
    preview_idx: Option<usize>,
    target_idx: Option<usize>,
    storage_key: String,
    reduced_motion: bool,
    on_snap: Option<Callback<(Slot, Pos)>>,
    frame_handle: Option<i32>,
    pointer_closures: Vec<Closure<dyn FnMut(PointerEvent)>>,
    key_closure: Option<Closure<dyn FnMut(KeyboardEvent)>>,
    dbl_closure: Option<Closure<dyn FnMut(web_sys::MouseEvent)>>,
    resize_closure: Option<Closure<dyn FnMut(web_sys::Event)>>,
    resize_observer: Option<ResizeObserver>,
}

struct Drag {
    pointer_id: i32,
    grab: Pos,
    start: Pos,
    last: Pos,
    last_t: f64,
    velocity: Pos,
    moved: bool,
}

fn viewport() -> (f64, f64) {
    let win = web_sys::window();
    let w = win
        .as_ref()
        .and_then(|w| w.inner_width().ok())
        .and_then(|v| v.as_f64())
        .unwrap_or(1440.0);
    let h = win
        .as_ref()
        .and_then(|w| w.inner_height().ok())
        .and_then(|v| v.as_f64())
        .unwrap_or(900.0);
    (w, h)
}

fn now_ms() -> f64 {
    js_sys::Date::now()
}

fn coalesced_client_xy(ev: &PointerEvent) -> (f64, f64) {
    if let Ok(func_val) = js_sys::Reflect::get(ev.as_ref(), &JsValue::from_str("getCoalescedEvents")) {
        if let Some(func) = func_val.dyn_ref::<js_sys::Function>() {
            if let Ok(list_val) = func.call0(ev.as_ref()) {
                let arr = js_sys::Array::from(&list_val);
                let len = arr.length();
                if len > 0 {
                    if let Ok(last) = arr.get(len - 1).dyn_into::<PointerEvent>() {
                        return (last.client_x() as f64, last.client_y() as f64);
                    }
                }
            }
        }
    }
    (ev.client_x() as f64, ev.client_y() as f64)
}

fn set_app_attr(key: &str, val: Option<&str>) {
    if let Some(app) = web_sys::window()
        .and_then(|w| w.document())
        .and_then(|d| d.query_selector(".fc-app").ok().flatten())
    {
        match val {
            Some(v) => {
                let _ = app.set_attribute(key, v);
            }
            None => {
                let _ = app.remove_attribute(key);
            }
        }
    }
}

fn snap_layer_el() -> Option<HtmlElement> {
    web_sys::window()
        .and_then(|w| w.document())
        .and_then(|d| d.query_selector(".fc-snap-layer").ok().flatten())
        .and_then(|e| e.dyn_into::<HtmlElement>().ok())
}

impl CrystalIsland {
    pub fn new(
        el: HtmlElement,
        preset: Preset,
        initial_slot: Slot,
        storage_key: &str,
        on_snap: Option<Callback<(Slot, Pos)>>,
        reduced_motion: bool,
    ) -> Self {
        let handle = el
            .query_selector("[data-drag-handle]")
            .ok()
            .flatten()
            .and_then(|e| e.dyn_into::<HtmlElement>().ok())
            .unwrap_or_else(|| el.clone());

        let default_rect = match preset {
            Preset::Rail => (210.0, 560.0),
            Preset::Top => (640.0, 44.0),
            Preset::Bottom => (520.0, 50.0),
        };

        let inner = Rc::new(RefCell::new(Inner {
            el: el.clone(),
            handle: handle.clone(),
            preset,
            slot: initial_slot,
            mode: "docked",
            rect: default_rect,
            slots: Vec::new(),
            slot_els: Vec::new(),
            motion: Motion::default(),
            drag: None,
            pending: None,
            last_frame_ms: now_ms(),
            preview_idx: None,
            target_idx: None,
            storage_key: storage_key.to_string(),
            reduced_motion,
            on_snap,
            frame_handle: None,
            pointer_closures: Vec::new(),
            key_closure: None,
            dbl_closure: None,
            resize_closure: None,
            resize_observer: None,
        }));

        let island = Self { inner };
        island.restore();
        island.measure();
        let restored_slot = island.inner.borrow().slot;
        let restored_mode = island.inner.borrow().mode;
        if restored_mode == "free" || restored_slot == Slot::Free {
            let (w, h) = island.inner.borrow().rect;
            let (vw, vh) = viewport();
            let (min_x, max_x, min_y, max_y) = bounds(preset, w, h, vw, vh);
            let cur = island.inner.borrow().motion.pos;
            let clamped = Pos::new(clamp(cur.x, min_x, max_x), clamp(cur.y, min_y, max_y));
            {
                let mut s = island.inner.borrow_mut();
                s.slot = Slot::Free;
                s.mode = "free";
                s.motion.pos = clamped;
                if matches!(s.preset, Preset::Top | Preset::Bottom) {
                    let _ = s.el.set_attribute("data-movable", "true");
                }
                let _ = s.el.set_attribute("data-slot", "free");
            }
            island.write(clamped);
            if matches!(preset, Preset::Rail) {
                set_app_attr("data-rail-slot", Some("free"));
            }
            island.emit_snap();
        } else {
            island.apply_slot(restored_slot, true);
        }
        island.bind_pointer();
        island.bind_keyboard();
        island.bind_resize();
        LIVE.with(|l| l.borrow_mut().push(island.clone()));
        island
    }

    fn measure(&self) {
        let mut s = self.inner.borrow_mut();
        let r = s.el.get_bounding_client_rect();
        if r.width() > 20.0 && r.height() > 20.0 {
            s.rect = (r.width(), r.height());
        }
        let (vw, vh) = viewport();
        let (w, h) = s.rect;
        s.slots = match s.preset {
            Preset::Rail => rail_slots(w, h, vw, vh),
            other => band_slots(other, w, h, vw, vh),
        };
    }

    fn build_snap_layer(&self) {
        let Some(layer) = snap_layer_el() else {
            return;
        };
        let Some(doc) = web_sys::window().and_then(|w| w.document()) else {
            return;
        };
        layer.set_text_content(None);
        let mut s = self.inner.borrow_mut();
        s.slot_els.clear();
        let slots = s.slots.clone();
        let cur_slot = s.slot;
        for slot in slots {
            if let Ok(zone) = doc.create_element("div") {
                if let Ok(hz) = zone.dyn_into::<HtmlElement>() {
                    hz.set_class_name("fc-snap-zone");
                    let _ = hz.set_attribute("data-slot", slot.slot.id());
                    let _ = hz.set_attribute("data-label", slot.slot.label());
                    let _ = hz.set_attribute("aria-hidden", "true");
                    let st = hz.style();
                    let _ = st.set_property("--x", &format!("{:.2}px", slot.x));
                    let _ = st.set_property("--y", &format!("{:.2}px", slot.y));
                    let _ = st.set_property("--w", &format!("{:.2}px", slot.w));
                    let _ = st.set_property("--h", &format!("{:.2}px", slot.h));
                    if slot.slot == cur_slot {
                        let _ = hz.set_attribute("data-target", "true");
                    }
                    let _ = layer.append_child(&hz);
                    s.slot_els.push(hz);
                }
            }
        }
    }

    fn paint_snap_layer(inner: &Rc<RefCell<Inner>>, near_idx: Option<usize>, target_idx: Option<usize>, show: bool) {
        if let Some(layer) = snap_layer_el() {
            let _ = layer.set_attribute("data-visible", if show && near_idx.is_some() { "true" } else { "false" });
        }
        let s = inner.borrow();
        for (i, hz) in s.slot_els.iter().enumerate() {
            let _ = hz.set_attribute("data-near", if near_idx == Some(i) { "true" } else { "false" });
            let _ = hz.set_attribute("data-target", if target_idx == Some(i) { "true" } else { "false" });
        }
    }

    fn write(&self, pos: Pos) {
        let s = self.inner.borrow();
        let _ = s.el.style().set_property("--fc-rail-x", &format!("{:.2}px", pos.x));
        let _ = s.el.style().set_property("--fc-rail-y", &format!("{:.2}px", pos.y));
    }

    fn bind_pointer(&self) {
        let island_down = self.clone();
        let inner = self.inner.clone();
        let on_down = Closure::<dyn FnMut(PointerEvent)>::new(move |ev: PointerEvent| {
            if ev.button() != 0 && ev.pointer_type() == "mouse" {
                return;
            }
            let handle_ref = { inner.borrow().handle.clone() };
            let target_el = ev.target().and_then(|t| t.dyn_into::<Element>().ok());
            if let Some(t) = &target_el {
                if let Ok(Some(control)) = t.closest("button, a, input, select, textarea, [role='menuitem']") {
                    if !control.is_same_node(Some(handle_ref.as_ref())) {
                        return;
                    }
                }
            }
            ev.prevent_default();
            {
                let s_chk = inner.borrow();
                if matches!(s_chk.preset, Preset::Top | Preset::Bottom) {
                    let _ = s_chk.el.set_attribute("data-movable", "true");
                }
            }
            island_down.measure();
            island_down.build_snap_layer();
            let rect = { inner.borrow().el.get_bounding_client_rect() };
            let (cx, cy) = (ev.client_x() as f64, ev.client_y() as f64);
            {
                let mut s = inner.borrow_mut();
                s.drag = Some(Drag {
                    pointer_id: ev.pointer_id(),
                    grab: Pos::new(cx - rect.left(), cy - rect.top()),
                    start: Pos::new(rect.left(), rect.top()),
                    last: Pos::new(rect.left(), rect.top()),
                    last_t: now_ms(),
                    velocity: Pos::ZERO,
                    moved: false,
                });
                s.motion.pos = Pos::new(rect.left(), rect.top());
                s.motion.vel = Pos::ZERO;
                s.motion.target = None;
                s.pending = Some(Pos::new(rect.left(), rect.top()));
                s.preview_idx = None;
                s.target_idx = None;
                s.mode = "free";
                let _ = s.el.set_attribute("data-dragging", "true");
                let _ = s.el.set_attribute("data-settling", "false");
                let _ = s.handle.set_pointer_capture(ev.pointer_id());
            }
            set_app_attr("data-dragging", Some("true"));
            schedule(inner.clone());
        });

        let inner_move = self.inner.clone();
        let on_move = Closure::<dyn FnMut(PointerEvent)>::new(move |ev: PointerEvent| {
            let mut s = inner_move.borrow_mut();
            let preset = s.preset;
            let (w, h) = s.rect;
            let Some(drag) = s.drag.as_mut() else {
                return;
            };
            if ev.pointer_id() != drag.pointer_id {
                return;
            }
            let (cx, cy) = coalesced_client_xy(&ev);
            let raw = Pos::new(cx - drag.grab.x, cy - drag.grab.y);
            let t = now_ms();
            let dt = ((t - drag.last_t) / 1000.0).max(0.008);
            drag.velocity = Pos::new(
                clamp((raw.x - drag.last.x) / dt, -MAX_VELOCITY, MAX_VELOCITY),
                clamp((raw.y - drag.last.y) / dt, -MAX_VELOCITY, MAX_VELOCITY),
            );
            drag.last = raw;
            drag.last_t = t;
            if (raw.x - drag.start.x).hypot(raw.y - drag.start.y) > 3.0 {
                drag.moved = true;
            }
            let (vw, vh) = viewport();
            s.pending = Some(rubberize(preset, raw, w, h, vw, vh));
            drop(s);
            schedule(inner_move.clone());
        });

        let finish_drag = |inner_ref: Rc<RefCell<Inner>>, commit: bool| {
            let Some((pointer_id, moved, velocity, pos, preset, (w, h), slots, reduced)) = ({
                let s = inner_ref.borrow();
                s.drag.as_ref().map(|d| {
                    (
                        d.pointer_id,
                        d.moved,
                        d.velocity,
                        s.pending.unwrap_or(s.motion.pos),
                        s.preset,
                        s.rect,
                        s.slots.clone(),
                        s.reduced_motion,
                    )
                })
            }) else {
                return;
            };

            let (vw, vh) = viewport();
            let pull = magnetic_pull(pos, &slots, w, h, vw, vh);
            let accepted = commit && moved && pull.k >= SNAP_ENTER_K;

            {
                let mut s = inner_ref.borrow_mut();
                s.drag = None;
                s.pending = None;
                let _ = s.el.set_attribute("data-dragging", "false");
                let _ = s.handle.release_pointer_capture(pointer_id);

                if accepted {
                    if let Some(slot_rect) = pull.target {
                        s.slot = slot_rect.slot;
                        s.mode = "docked";
                        let _ = s.el.set_attribute("data-slot", slot_rect.slot.id());
                        if !reduced {
                            let _ = s.el.set_attribute("data-settling", "true");
                        }
                        s.motion.snap_to(Pos::new(slot_rect.x, slot_rect.y), reduced);
                        if reduced {
                            let _ = s.el.style().set_property("--fc-rail-x", &format!("{:.2}px", slot_rect.x));
                            let _ = s.el.style().set_property("--fc-rail-y", &format!("{:.2}px", slot_rect.y));
                        }
                    }
                } else if moved {
                    let (min_x, max_x, min_y, max_y) = bounds(preset, w, h, vw, vh);
                    let free = Pos::new(
                        clamp(pos.x + velocity.x * THROW_PROJECTION, min_x, max_x),
                        clamp(pos.y + velocity.y * THROW_PROJECTION, min_y, max_y),
                    );
                    s.slot = Slot::Free;
                    s.mode = "free";
                    let _ = s.el.set_attribute("data-slot", "free");
                    if !reduced {
                        let _ = s.el.set_attribute("data-settling", "true");
                    }
                    s.motion.snap_to(free, reduced);
                    if reduced {
                        let _ = s.el.style().set_property("--fc-rail-x", &format!("{:.2}px", free.x));
                        let _ = s.el.style().set_property("--fc-rail-y", &format!("{:.2}px", free.y));
                    }
                } else {
                    let prev = s.slot;
                    s.mode = if prev == Slot::Free { "free" } else { "docked" };
                    let _ = s.el.set_attribute("data-slot", prev.id());
                }
            }

            set_app_attr("data-dragging", None);
            Self::paint_snap_layer(&inner_ref, None, None, false);
            let final_slot = inner_ref.borrow().slot;
            if matches!(preset, Preset::Rail) {
                set_app_attr("data-rail-slot", Some(final_slot.id()));
            }
            self_persist(&inner_ref);
            Self::emit_snap_for(&inner_ref);
            schedule(inner_ref);
        };

        let inner_up = self.inner.clone();
        let on_up = Closure::<dyn FnMut(PointerEvent)>::new(move |ev: PointerEvent| {
            let match_id = {
                inner_up
                    .borrow()
                    .drag
                    .as_ref()
                    .map(|d| d.pointer_id == ev.pointer_id())
                    .unwrap_or(false)
            };
            if match_id {
                finish_drag(inner_up.clone(), true);
            }
        });

        let inner_cancel = self.inner.clone();
        let on_cancel = Closure::<dyn FnMut(PointerEvent)>::new(move |ev: PointerEvent| {
            let match_id = {
                inner_cancel
                    .borrow()
                    .drag
                    .as_ref()
                    .map(|d| d.pointer_id == ev.pointer_id())
                    .unwrap_or(false)
            };
            if match_id {
                finish_drag(inner_cancel.clone(), false);
            }
        });

        // Double-click the drag handle to snap back home smoothly
        let island_dbl = self.clone();
        let on_dbl = Closure::<dyn FnMut(web_sys::MouseEvent)>::new(move |ev: web_sys::MouseEvent| {
            let handle_ref = { island_dbl.inner.borrow().handle.clone() };
            if let Some(t) = ev.target().and_then(|t| t.dyn_into::<Element>().ok()) {
                if let Ok(Some(ctrl)) = t.closest("button, a, input, select") {
                    if !ctrl.is_same_node(Some(handle_ref.as_ref())) {
                        return;
                    }
                }
            }
            island_dbl.reset();
        });

        let handle_el = self.inner.borrow().handle.clone();
        let _ = handle_el.add_event_listener_with_callback("pointerdown", on_down.as_ref().unchecked_ref());
        let _ = handle_el.add_event_listener_with_callback("pointermove", on_move.as_ref().unchecked_ref());
        let _ = handle_el.add_event_listener_with_callback("pointerup", on_up.as_ref().unchecked_ref());
        let _ = handle_el.add_event_listener_with_callback("pointercancel", on_cancel.as_ref().unchecked_ref());
        let _ = handle_el.add_event_listener_with_callback("dblclick", on_dbl.as_ref().unchecked_ref());

        let mut s = self.inner.borrow_mut();
        s.pointer_closures.push(on_down);
        s.pointer_closures.push(on_move);
        s.pointer_closures.push(on_up);
        s.pointer_closures.push(on_cancel);
        s.dbl_closure = Some(on_dbl);
    }

    fn bind_keyboard(&self) {
        let island_k = self.clone();
        let inner = self.inner.clone();
        let on_key = Closure::<dyn FnMut(KeyboardEvent)>::new(move |ev: KeyboardEvent| {
            let key = ev.key();
            if ev.alt_key() {
                if let Ok(n) = key.parse::<usize>() {
                    if matches!(inner.borrow().preset, Preset::Rail) {
                        if let Some(slot) = Slot::rail_order(n.saturating_sub(1)) {
                            ev.prevent_default();
                            island_k.apply_slot(slot, false);
                            return;
                        }
                    }
                }
                if key.eq_ignore_ascii_case("r") {
                    ev.prevent_default();
                    island_k.reset();
                    return;
                }
            }

            if key == "Escape" && inner.borrow().drag.is_some() {
                ev.prevent_default();
                {
                    let mut s = inner.borrow_mut();
                    if let Some(d) = s.drag.take() {
                        let _ = s.handle.release_pointer_capture(d.pointer_id);
                    }
                    s.pending = None;
                    let _ = s.el.set_attribute("data-dragging", "false");
                }
                set_app_attr("data-dragging", None);
                Self::paint_snap_layer(&inner, None, None, false);
                island_k.reset();
                return;
            }

            let nudge = if ev.shift_key() { 48.0 } else { 12.0 };
            let delta = match key.as_str() {
                "ArrowLeft" => Some(Pos::new(-nudge, 0.0)),
                "ArrowRight" => Some(Pos::new(nudge, 0.0)),
                "ArrowUp" => Some(Pos::new(0.0, -nudge)),
                "ArrowDown" => Some(Pos::new(0.0, nudge)),
                _ => None,
            };
            if let Some(d) = delta {
                if ev.alt_key() || !ev.meta_key() {
                    ev.prevent_default();
                    island_k.measure();
                    let next = {
                        let mut s = inner.borrow_mut();
                        if matches!(s.preset, Preset::Top | Preset::Bottom) {
                            let _ = s.el.set_attribute("data-movable", "true");
                        }
                        let (w, h) = s.rect;
                        let (vw, vh) = viewport();
                        let (min_x, max_x, min_y, max_y) = bounds(s.preset, w, h, vw, vh);
                        let p = Pos::new(
                            clamp(s.motion.pos.x + d.x, min_x, max_x),
                            clamp(s.motion.pos.y + d.y, min_y, max_y),
                        );
                        s.motion.pos = p;
                        s.motion.target = None;
                        s.slot = Slot::Free;
                        s.mode = "free";
                        let _ = s.el.set_attribute("data-slot", "free");
                        if matches!(s.preset, Preset::Rail) {
                            set_app_attr("data-rail-slot", Some("free"));
                        }
                        p
                    };
                    island_k.write(next);
                    self_persist(&inner);
                    Self::emit_snap_for(&inner);
                }
            }
        });

        let handle_el = self.inner.borrow().handle.clone();
        let _ = handle_el.add_event_listener_with_callback("keydown", on_key.as_ref().unchecked_ref());
        self.inner.borrow_mut().key_closure = Some(on_key);
    }

    fn bind_resize(&self) {
        let island_r = self.clone();
        let inner = self.inner.clone();
        let sync_bounds = move || {
            island_r.measure();
            let slot = { inner.borrow().slot };
            let preset = { inner.borrow().preset };
            if slot != Slot::Free {
                island_r.apply_slot(slot, true);
            } else {
                let (w, h) = { inner.borrow().rect };
                let (vw, vh) = viewport();
                let (min_x, max_x, min_y, max_y) = bounds(preset, w, h, vw, vh);
                let pos = { inner.borrow().motion.pos };
                let clamped = Pos::new(clamp(pos.x, min_x, max_x), clamp(pos.y, min_y, max_y));
                inner.borrow_mut().motion.pos = clamped;
                island_r.write(clamped);
            }
        };

        let sync_win = sync_win_cb(sync_bounds.clone());
        if let Some(win) = web_sys::window() {
            let _ = win.add_event_listener_with_callback("resize", sync_win.as_ref().unchecked_ref());
        }
        self.inner.borrow_mut().resize_closure = Some(sync_win);

        let cb_ro = Closure::<dyn FnMut()>::new(sync_bounds);
        if let Ok(ro) = ResizeObserver::new(cb_ro.as_ref().unchecked_ref()) {
            let el = self.inner.borrow().el.clone();
            ro.observe(&el);
            self.inner.borrow_mut().resize_observer = Some(ro);
        }
        cb_ro.forget();
    }

    pub fn apply_slot(&self, slot: Slot, immediate: bool) {
        if slot == Slot::Free {
            let (preset, cur, (w, h)) = {
                let mut s = self.inner.borrow_mut();
                if matches!(s.preset, Preset::Top | Preset::Bottom) {
                    let _ = s.el.set_attribute("data-movable", "true");
                }
                s.slot = Slot::Free;
                s.mode = "free";
                let _ = s.el.set_attribute("data-slot", "free");
                (s.preset, s.motion.pos, s.rect)
            };
            let (vw, vh) = viewport();
            let (min_x, max_x, min_y, max_y) = bounds(preset, w, h, vw, vh);
            let p = Pos::new(clamp(cur.x, min_x, max_x), clamp(cur.y, min_y, max_y));
            self.inner.borrow_mut().motion.pos = p;
            self.write(p);
            if matches!(preset, Preset::Rail) {
                set_app_attr("data-rail-slot", Some("free"));
            }
            self_persist(&self.inner);
            self.emit_snap();
            return;
        }

        self.measure();
        let (target, reduced, preset) = {
            let mut s = self.inner.borrow_mut();
            let Some(found) = s.slots.iter().find(|r| r.slot == slot).copied() else {
                return;
            };
            s.slot = slot;
            s.mode = "docked";
            if matches!(s.preset, Preset::Top | Preset::Bottom) {
                if slot == Slot::default_for(s.preset) {
                    let _ = s.el.remove_attribute("data-movable");
                } else {
                    let _ = s.el.set_attribute("data-movable", "true");
                }
            }
            let _ = s.el.set_attribute("data-slot", slot.id());
            if matches!(s.preset, Preset::Rail) {
                set_app_attr("data-rail-slot", Some(slot.id()));
            }
            (Pos::new(found.x, found.y), s.reduced_motion, s.preset)
        };

        if matches!(preset, Preset::Top | Preset::Bottom) && slot == Slot::default_for(preset) {
            self.inner.borrow_mut().motion.pos = target;
            self.inner.borrow_mut().motion.vel = Pos::ZERO;
            self.inner.borrow_mut().motion.target = None;
            self.write(target);
            self_persist(&self.inner);
            if !immediate {
                self.emit_snap();
            }
            return;
        }

        if immediate || reduced {
            {
                let mut s = self.inner.borrow_mut();
                s.motion.pos = target;
                s.motion.vel = Pos::ZERO;
                s.motion.target = None;
                let _ = s.el.set_attribute("data-settling", "false");
            }
            self.write(target);
            self_persist(&self.inner);
            self.emit_snap();
        } else {
            {
                let mut s = self.inner.borrow_mut();
                let _ = s.el.set_attribute("data-settling", "true");
                s.motion.snap_to(target, false);
            }
            self_persist(&self.inner);
            self.emit_snap();
            schedule(self.inner.clone());
        }
    }

    pub fn move_to_free(&self, x: f64, y: f64) {
        self.measure();
        let (preset, (w, h)) = {
            let mut s = self.inner.borrow_mut();
            if matches!(s.preset, Preset::Top | Preset::Bottom) {
                let _ = s.el.set_attribute("data-movable", "true");
            }
            s.slot = Slot::Free;
            s.mode = "free";
            let _ = s.el.set_attribute("data-slot", "free");
            (s.preset, s.rect)
        };
        let (vw, vh) = viewport();
        let (min_x, max_x, min_y, max_y) = bounds(preset, w, h, vw, vh);
        let p = Pos::new(clamp(x, min_x, max_x), clamp(y, min_y, max_y));
        {
            let mut s = self.inner.borrow_mut();
            s.motion.pos = p;
            s.motion.vel = Pos::ZERO;
            s.motion.target = None;
        }
        self.write(p);
        if matches!(preset, Preset::Rail) {
            set_app_attr("data-rail-slot", Some("free"));
        }
        self_persist(&self.inner);
        self.emit_snap();
    }

    pub fn reset(&self) {
        let def = Slot::default_for(self.inner.borrow().preset);
        self.apply_slot(def, false);
    }

    pub fn state(&self) -> (Slot, Pos) {
        let s = self.inner.borrow();
        (s.slot, s.motion.pos)
    }

    pub fn destroy(&self) {
        if let Some(h) = self.inner.borrow_mut().frame_handle.take() {
            if let Some(w) = web_sys::window() {
                let _ = w.cancel_animation_frame(h);
            }
        }
        let id = Rc::as_ptr(&self.inner) as usize;
        FRAMES.with(|f| {
            f.borrow_mut().remove(&id);
        });
        let (ro_opt, rcb_opt, handle_el, ptr_cbs, dbl_opt, key_opt) = {
            let mut s = self.inner.borrow_mut();
            s.drag = None;
            s.pending = None;
            s.on_snap = None;
            (
                s.resize_observer.take(),
                s.resize_closure.take(),
                s.handle.clone(),
                std::mem::take(&mut s.pointer_closures),
                s.dbl_closure.take(),
                s.key_closure.take(),
            )
        };
        if let Some(ro) = ro_opt {
            ro.disconnect();
        }
        if let (Some(win), Some(rcb)) = (web_sys::window(), rcb_opt) {
            let _ = win.remove_event_listener_with_callback("resize", rcb.as_ref().unchecked_ref());
        }
        let ev_names = ["pointerdown", "pointermove", "pointerup", "pointercancel"];
        for (name, cb) in ev_names.iter().zip(ptr_cbs.iter()) {
            let _ = handle_el.remove_event_listener_with_callback(name, cb.as_ref().unchecked_ref());
        }
        if let Some(dbl) = dbl_opt {
            let _ = handle_el.remove_event_listener_with_callback("dblclick", dbl.as_ref().unchecked_ref());
        }
        if let Some(key) = key_opt {
            let _ = handle_el.remove_event_listener_with_callback("keydown", key.as_ref().unchecked_ref());
        }
        LIVE.with(|l| l.borrow_mut().retain(|i| !Rc::ptr_eq(&i.inner, &self.inner)));
    }

    fn emit_snap(&self) {
        Self::emit_snap_for(&self.inner);
    }

    fn emit_snap_for(inner: &Rc<RefCell<Inner>>) {
        let (slot, pos, cb_opt, el) = {
            let s = inner.borrow();
            (s.slot, s.motion.pos, s.on_snap, s.el.clone())
        };
        if let Some(cb) = cb_opt {
            cb.run((slot, pos));
        }
        if let Ok(detail) = serde_wasm_bindgen_detail(slot, pos) {
            let init = web_sys::CustomEventInit::new();
            init.set_detail(&detail);
            init.set_bubbles(true);
            if let Ok(ev) = web_sys::CustomEvent::new_with_event_init_dict("crystal:snap", &init) {
                let _ = el.dispatch_event(&ev);
            }
        }
    }

    fn restore(&self) {
        let mut s = self.inner.borrow_mut();
        let Some(win) = web_sys::window() else { return };
        let Ok(Some(storage)) = win.local_storage() else { return };
        let Ok(Some(raw)) = storage.get_item(&s.storage_key) else { return };
        let Ok(json) = js_sys::JSON::parse(&raw) else { return };
        let slot = js_sys::Reflect::get(&json, &JsValue::from_str("slot"))
            .ok()
            .and_then(|v| v.as_string())
            .and_then(|id| Slot::from_id(&id));
        let mode = js_sys::Reflect::get(&json, &JsValue::from_str("mode"))
            .ok()
            .and_then(|v| v.as_string());
        let x = js_sys::Reflect::get(&json, &JsValue::from_str("x"))
            .ok()
            .and_then(|v| v.as_f64());
        let y = js_sys::Reflect::get(&json, &JsValue::from_str("y"))
            .ok()
            .and_then(|v| v.as_f64());
        if let (Some(x), Some(y)) = (x, y) {
            s.motion.pos = Pos::new(x, y);
        }
        if let Some(sl) = slot {
            s.slot = sl;
            if sl == Slot::Free || mode.as_deref() == Some("free") {
                s.slot = Slot::Free;
                s.mode = "free";
            }
        } else if mode.as_deref() == Some("free") {
            s.slot = Slot::Free;
            s.mode = "free";
        }
    }
}

fn sync_win_cb(f: impl FnMut() + 'static) -> Closure<dyn FnMut(web_sys::Event)> {
    let mut f = f;
    Closure::<dyn FnMut(web_sys::Event)>::new(move |_ev: web_sys::Event| f())
}

fn serde_wasm_bindgen_detail(slot: Slot, pos: Pos) -> Result<JsValue, JsValue> {
    let obj = js_sys::Object::new();
    js_sys::Reflect::set(&obj, &"slot".into(), &slot.id().into())?;
    js_sys::Reflect::set(&obj, &"x".into(), &pos.x.into())?;
    js_sys::Reflect::set(&obj, &"y".into(), &pos.y.into())?;
    Ok(obj.into())
}

fn self_persist(inner: &Rc<RefCell<Inner>>) {
    let s = inner.borrow();
    let Some(win) = web_sys::window() else { return };
    let Ok(Some(storage)) = win.local_storage() else { return };
    let obj = js_sys::Object::new();
    let _ = js_sys::Reflect::set(&obj, &"slot".into(), &s.slot.id().into());
    let _ = js_sys::Reflect::set(&obj, &"x".into(), &s.motion.pos.x.into());
    let _ = js_sys::Reflect::set(&obj, &"y".into(), &s.motion.pos.y.into());
    let _ = js_sys::Reflect::set(&obj, &"mode".into(), &s.mode.into());
    if let Ok(text) = js_sys::JSON::stringify(&obj) {
        if let Some(text) = text.as_string() {
            let _ = storage.set_item(&s.storage_key, &text);
        }
    }
}

fn schedule(inner: Rc<RefCell<Inner>>) {
    let id = Rc::as_ptr(&inner) as usize;
    if FRAMES.with(|f| f.borrow().contains_key(&id)) {
        return;
    }
    let Some(win) = web_sys::window() else {
        return;
    };
    inner.borrow_mut().last_frame_ms = now_ms();

    let inner_cb = Rc::clone(&inner);
    let inner_tail = Rc::clone(&inner);
    let cb = Closure::<dyn FnMut(f64)>::new(move |_ts: f64| {
        FRAMES.with(|f| {
            f.borrow_mut().remove(&id);
        });
        let now = now_ms();
        let mut alive = false;
        let mut drag_paint: Option<(Option<usize>, Option<usize>)> = None;

        {
            let mut s = inner_cb.borrow_mut();
            let dt = ((now - s.last_frame_ms) / 1000.0).clamp(0.001, 0.05);
            s.last_frame_ms = now;

            if let (Some(_), Some(pending)) = (s.drag.as_ref(), s.pending) {
                let (w, h) = s.rect;
                let (vw, vh) = viewport();
                let pull = magnetic_pull(pending, &s.slots, w, h, vw, vh);
                let idx_found = pull.target.and_then(|tr| s.slots.iter().position(|sl| sl.slot == tr.slot));
                let near_idx = if pull.k > SNAP_PREVIEW_K { idx_found } else { None };
                let tgt_idx = if pull.k >= SNAP_ENTER_K { idx_found } else { None };
                if near_idx != s.preview_idx || tgt_idx != s.target_idx {
                    s.preview_idx = near_idx;
                    s.target_idx = tgt_idx;
                    drag_paint = Some((near_idx, tgt_idx));
                }
                let strength = if pull.k >= PULL_FLOOR { 1.0 } else { 0.0 };
                let pos = Pos::new(
                    pending.x + pull.offset.x * strength,
                    pending.y + pull.offset.y * strength,
                );
                s.motion.pos = pos;
                let _ = s.el.style().set_property("--fc-rail-x", &format!("{:.2}px", pos.x));
                let _ = s.el.style().set_property("--fc-rail-y", &format!("{:.2}px", pos.y));
                alive = true;
            } else if s.motion.target.is_some() {
                let moving = s.motion.step(dt);
                let pos = s.motion.pos;
                let _ = s.el.style().set_property("--fc-rail-x", &format!("{:.2}px", pos.x));
                let _ = s.el.style().set_property("--fc-rail-y", &format!("{:.2}px", pos.y));
                if !moving {
                    let _ = s.el.set_attribute("data-settling", "false");
                }
                alive = moving;
            }
        }

        if let Some((near_idx, tgt_idx)) = drag_paint {
            CrystalIsland::paint_snap_layer(&inner_cb, near_idx, tgt_idx, true);
        }

        if alive {
            schedule(inner_cb.clone());
        } else {
            self_persist(&inner_cb);
        }
    });

    let handle = win
        .request_animation_frame(cb.as_ref().unchecked_ref())
        .unwrap_or(0);
    cb.forget();
    FRAMES.with(|f| {
        f.borrow_mut().insert(id, handle);
    });
    inner_tail.borrow_mut().frame_handle = Some(handle);
}

fn prefers_reduced_motion() -> bool {
    let Some(win) = web_sys::window() else {
        return false;
    };
    let Ok(func_val) = js_sys::Reflect::get(win.as_ref(), &JsValue::from_str("matchMedia")) else {
        return false;
    };
    let Some(func) = func_val.dyn_ref::<js_sys::Function>() else {
        return false;
    };
    let Ok(mql) = func.call1(win.as_ref(), &JsValue::from_str("(prefers-reduced-motion: reduce)")) else {
        return false;
    };
    js_sys::Reflect::get(&mql, &JsValue::from_str("matches"))
        .ok()
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

pub type CrystalIslandHandle = StoredValue<Option<CrystalIsland>, LocalStorage>;

fn use_crystal_element<E>(
    node: NodeRef<E>,
    preset: Preset,
    initial_slot: Slot,
    storage_key: &'static str,
    on_snap: Option<Callback<(Slot, Pos)>>,
) -> CrystalIslandHandle
where
    E: leptos::html::ElementType + 'static,
    E::Output: JsCast + Into<HtmlElement> + Clone,
{
    let handle = StoredValue::new_local(None::<CrystalIsland>);
    Effect::new(move |_| {
        let Some(el) = node.get() else {
            return;
        };
        if handle.with_value(|opt| opt.is_some()) {
            return;
        }
        let html_el: HtmlElement = el.into();
        let island = CrystalIsland::new(
            html_el,
            preset,
            initial_slot,
            storage_key,
            on_snap,
            prefers_reduced_motion(),
        );
        handle.set_value(Some(island));
    });
    on_cleanup(move || {
        handle.update_value(|opt| {
            if let Some(island) = opt.take() {
                island.destroy();
            }
        });
    });
    handle
}

pub fn use_crystal_rail(
    node: NodeRef<leptos::html::Aside>,
    initial_slot: Slot,
    storage_key: &'static str,
    on_snap: Option<Callback<(Slot, Pos)>>,
) -> CrystalIslandHandle {
    use_crystal_element(node, Preset::Rail, initial_slot, storage_key, on_snap)
}

pub fn use_crystal_band(
    node: NodeRef<leptos::html::Header>,
    preset: Preset,
    initial_slot: Slot,
    storage_key: &'static str,
    on_snap: Option<Callback<(Slot, Pos)>>,
) -> CrystalIslandHandle {
    use_crystal_element(node, preset, initial_slot, storage_key, on_snap)
}

pub fn use_crystal_footer(
    node: NodeRef<leptos::html::Footer>,
    preset: Preset,
    initial_slot: Slot,
    storage_key: &'static str,
    on_snap: Option<Callback<(Slot, Pos)>>,
) -> CrystalIslandHandle {
    use_crystal_element(node, preset, initial_slot, storage_key, on_snap)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rail_slots_stay_within_reserved_bands() {
        let slots = rail_slots(210.0, 560.0, 1440.0, 900.0);
        assert_eq!(slots.len(), 6);
        assert_eq!(slots[0].slot, Slot::LeftTop);
        assert_eq!(slots[1].slot, Slot::LeftMid);
        assert_eq!(slots[5].slot, Slot::RightBottom);
        for sl in &slots {
            assert!(sl.x >= SAFE_INSET);
            assert!(sl.x + sl.w <= 1440.0 - SAFE_INSET);
            assert!(sl.y >= 68.0);
            assert!(sl.y + sl.h <= 900.0 - 78.0);
        }
    }

    #[test]
    fn magnetic_pull_locks_near_slot_and_releases_far() {
        let slots = rail_slots(210.0, 560.0, 1440.0, 900.0);
        let near = magnetic_pull(Pos::new(28.0, 160.0), &slots, 210.0, 560.0, 1440.0, 900.0);
        assert!(near.k >= SNAP_ENTER_K);
        assert_eq!(near.target.unwrap().slot, Slot::LeftMid);

        let center_free = magnetic_pull(Pos::new(615.0, 170.0), &slots, 210.0, 560.0, 1440.0, 900.0);
        assert!(center_free.k < SNAP_ENTER_K);
    }

    #[test]
    fn spring_integrator_settles_smoothly_to_target() {
        let mut m = Motion {
            pos: Pos::new(400.0, 300.0),
            vel: Pos::new(-180.0, 90.0),
            target: Some(Pos::new(16.0, 157.0)),
        };
        let mut steps = 0;
        while m.step(1.0 / 60.0) && steps < 200 {
            steps += 1;
        }
        assert!(steps > 10 && steps < 180);
        assert_eq!(m.pos, Pos::new(16.0, 157.0));
        assert!(m.target.is_none());
    }

    #[test]
    fn rubberize_caps_overshoot_at_max() {
        let p = rubberize(Preset::Rail, Pos::new(-900.0, 5000.0), 210.0, 560.0, 1440.0, 900.0);
        assert!((p.x - (SAFE_INSET - RUBBER_MAX)).abs() < 0.01);
        assert!(p.y <= 900.0 - 78.0 - 560.0 + RUBBER_MAX + 0.01);
    }
}
