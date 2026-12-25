use leptos::prelude::*;

#[component]
pub fn Icon(
    name: &'static str,
    #[prop(default = 20)] size: u32,
    #[prop(default = "")] class: &'static str,
) -> impl IntoView {
    let inner = match name {
        "photos" => r#"<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><circle cx="17.5" cy="17.5" r="3.5"/>"#,
        "explore" => r#"<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5 13 13l-4.5 2.5L11 11z"/>"#,
        "places" => r#"<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/>"#,
        "people" => r#"<circle cx="9" cy="8" r="3.2"/><path d="M3.5 20a5.5 5.5 0 0 1 11 0"/><path d="M16 5.2a3 3 0 0 1 0 5.6"/><path d="M17.5 14.5a5.5 5.5 0 0 1 3 5.5"/>"#,
        "albums" => r#"<rect x="3" y="4" width="13" height="16" rx="2"/><path d="M16 8h4v11a1 1 0 0 1-1 1h-3z"/>"#,
        "utilities" => r#"<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>"#,
        "drives" => r#"<rect x="3" y="4" width="18" height="13" rx="2"/><circle cx="8" cy="10.5" r="1.6"/><path d="M3 18h18"/>"#,
        "search" => r#"<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>"#,
        "sun" => r#"<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19"/>"#,
        "moon" => r#"<path d="M20 13.5A8 8 0 1 1 10.5 4 6.5 6.5 0 0 0 20 13.5z"/>"#,
        "pulse" => r#"<path d="M3 12h4l2.5-7 5 14 2.5-7H21"/>"#,
        "plus" => r#"<path d="M12 5v14M5 12h14"/>"#,
        "heart" => r#"<path d="M12 20.2C12 20.2 4 15.1 4 9.2A4.4 4.4 0 0 1 12 6.8a4.4 4.4 0 0 1 8 2.4c0 5.9-8 11-8 11z"/>"#,
        "archive" => r#"<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4"/>"#,
        "trash" => r#"<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>"#,
        "x" => r#"<path d="M6 6l12 12M18 6 6 18"/>"#,
        "check" => r#"<path d="M5 12.5 10 17 19 7"/>"#,
        "chevronLeft" => r#"<path d="M15 5l-7 7 7 7"/>"#,
        "chevronRight" => r#"<path d="M9 5l7 7-7 7"/>"#,
        "chevronDown" => r#"<path d="M5 9l7 7 7-7"/>"#,
        "info" => r#"<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>"#,
        "star" => r#"<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 17l-5.2 2.6 1-5.8-4.3-4.1 5.9-.9z"/>"#,
        "live" => r#"<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.2"/>"#,
        "refresh" => r#"<path d="M20 11a8 8 0 0 0-14-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14 4.5L20 16"/><path d="M20 20v-4h-4"/>"#,
        "folder" => r#"<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>"#,
        "usb" => r#"<rect x="7" y="3" width="10" height="6" rx="1.5"/><path d="M11 9v5a2 2 0 0 1-2 2H7v3M13 9v5a2 2 0 0 0 2 2h2v3"/>"#,
        "grid" => r#"<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>"#,
        "sparkles" => r#"<path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6zM18 14l.9 2.1L21 17l-2.1.9L18 20l-.9-2.1L15 17l2.1-.9z"/>"#,
        "sliders" => r#"<path d="M4 8h10M18 8h2M4 16h2M10 16h10"/><circle cx="16" cy="8" r="2"/><circle cx="8" cy="16" r="2"/>"#,
        "scan" => r#"<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><circle cx="12" cy="12" r="3"/>"#,
        "pet" => r#"<ellipse cx="12" cy="14" rx="5" ry="4"/><circle cx="7" cy="8" r="1.6"/><circle cx="17" cy="8" r="1.6"/><circle cx="9.5" cy="6.5" r="1.6"/><circle cx="14.5" cy="6.5" r="1.6"/>"#,
        "pin" => r#"<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.4"/>"#,
        "map" => r#"<path d="M9 4 4 6.2V20l5-2.2 6 2.2 5-2.2V6l-5 2.2z"/><path d="M9 4v13.8M15 6.2V20"/>"#,
        "list" => r#"<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1.2"/><circle cx="4" cy="12" r="1.2"/><circle cx="4" cy="18" r="1.2"/>"#,
        "globe" => r#"<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 2.5 15.5 0 18M12 3c-2.5 2.5-2.5 15.5 0 18"/>"#,
        "cloud" => r#"<path d="M7 18a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.6-1.5A4 4 0 0 1 17 18z"/>"#,
        "download" => r#"<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 21h16"/>"#,
        "lock" => r#"<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>"#,
        "unlock" => r#"<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.6-1.6"/>"#,
        "camera" => r#"<path d="M3 8a2 2 0 0 1 2-2h2l1.5-2h7L19 6h0a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.2"/>"#,
        "layers" | "duplicate" => r#"<path d="M12 3 3 8l9 5 9-5z"/><path d="M3 13l9 5 9-5M3 18l9 5 9-5"/>"#,
        "stack" => r#"<rect x="4" y="4" width="13" height="13" rx="2"/><path d="M8 20h10a2 2 0 0 0 2-2V8"/>"#,
        "video" => r#"<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>"#,
        "play" => r#"<path d="M7 5l12 7-12 7z"/>"#,
        "settings" => r#"<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/>"#,
        "send" => r#"<path d="M4 12 20 4l-6 16-3-7z"/>"#,
        "copy" => r#"<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>"#,
        "squareGrid" | "apps" => r#"<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/>"#,
        "aspectGrid" => r#"<rect x="3" y="4" width="10" height="7" rx="1.5"/><rect x="15" y="4" width="6" height="7" rx="1.5"/><rect x="3" y="13" width="6" height="7" rx="1.5"/><rect x="11" y="13" width="10" height="7" rx="1.5"/>"#,
        "filter" => r#"<path d="M3 5h18l-7 8v5l-4 2v-7z"/>"#,
        "folderOpen" => r#"<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-1.5 7.5a2 2 0 0 1-2 1.5H6.5a2 2 0 0 1-2-1.5z"/>"#,
        "bug" => r#"<path d="M8 7a4 4 0 0 1 8 0v1H8z"/><rect x="6.5" y="8" width="11" height="11" rx="5.5"/><path d="M6.5 12H3M21 12h-3.5M7 9l-3-2M17 9l3-2M7 16l-3 2M17 16l3 2M12 8v11"/>"#,
        "shield" => r#"<path d="M12 3 4 6.5v5.2c0 4.6 3.4 8.7 8 9.8 4.6-1.1 8-5.2 8-9.8V6.5z"/><path d="m9 12 2 2 4-4"/>"#,
        "coffee" => r#"<path d="M17 8h1a3 3 0 1 1 0 6h-1"/><path d="M4 8h13v7a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z"/><path d="M8 2v2M12 2v2"/>"#,
        "sidebarToggle" | "sidebar" => r#"<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9.5 4v16"/><path d="M5.8 8.2h1.4M5.8 11h1.4"/>"#,
        "photoStack" => r#"<rect x="7" y="3.5" width="14" height="11" rx="2.2"/><path d="M4 7.5v10a2.5 2.5 0 0 0 2.5 2.5H16"/><circle cx="11.2" cy="8" r="1.6"/><path d="M8 13.2l3-2.7 2.4 2.2 2.6-2.4 3.4 3.2"/>"#,
        "collections" => r#"<rect x="3" y="6" width="13" height="14" rx="2.4"/><path d="M8 3.5h9.6A2.4 2.4 0 0 1 20 5.9V16"/>"#,
        "sharedAlbums" => r#"<rect x="3" y="5" width="18" height="14" rx="2.6"/><circle cx="9" cy="10.4" r="2.1"/><path d="M5.6 16.4a3.7 3.7 0 0 1 6.8 0"/><path d="M15.4 9.6h3.2M15.4 13h3.2"/>"#,
        "portrait" => r#"<rect x="4" y="3" width="16" height="18" rx="3.4"/><circle cx="12" cy="9.6" r="2.9"/><path d="M6.8 18.4a5.6 5.6 0 0 1 10.4 0"/>"#,
        "viewfinder" => r#"<path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5"/><circle cx="12" cy="12" r="3.4"/>"#,
        "rawMark" => r#"<path d="M7.5 19V5h5.2a4 4 0 0 1 0 8H7.5"/><path d="M12.4 13l4.6 6"/>"#,
        "cameraViewfinder" => r#"<path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5"/><path d="M8 9.5h2l1-1.5h2l1 1.5h2a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 17 16.5H8A1.5 1.5 0 0 1 6.5 15v-4A1.5 1.5 0 0 1 8 9.5z"/><circle cx="12" cy="13" r="2"/>"#,
        "pen" => r#"<path d="M13.6 4.6l5.8 5.8L8.8 21H3v-5.8z"/><path d="M11.6 6.6l5.8 5.8"/>"#,
        "penSparkle" => r#"<path d="M12.4 4.2l5 5L7.6 19H3v-4.6z"/><path d="M10.6 6l5 5"/><path d="M18.6 13.6l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z"/>"#,
        "saveBox" => r#"<rect x="3.5" y="4" width="17" height="16" rx="2.6"/><path d="M12 8v6.4M9.2 11.8L12 14.6l2.8-2.8"/>"#,
        "eye" => r#"<path d="M2.6 12S6.4 5.8 12 5.8 21.4 12 21.4 12 17.6 18.2 12 18.2 2.6 12 2.6 12z"/><circle cx="12" cy="12" r="3.1"/>"#,
        "eyeSlash" => r#"<path d="M4.2 8.4C3 9.9 2.6 12 2.6 12s3.8 6.2 9.4 6.2c1.6 0 3-.5 4.2-1.1"/><path d="M9.4 6.2c.8-.2 1.7-.4 2.6-.4 5.6 0 9.4 6.2 9.4 6.2s-1 1.7-2.7 3.2"/><path d="M10 10a2.8 2.8 0 0 0 4 4"/><path d="M4 4l16 16"/>"#,
        "doc" => r#"<path d="M6 3.5h7.5L19 9v11.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20.5v-15A1.5 1.5 0 0 1 6.5 4"/><path d="M13.5 3.5V9H19"/><path d="M8.5 13h7M8.5 16.5h5"/>"#,
        "importBox" => r#"<rect x="3.5" y="4" width="17" height="16" rx="2.6"/><path d="M12 15.6V9.2M9.2 12L12 9.2 14.8 12"/>"#,
        "minus" => r#"<path d="M5 12h14"/>"#,
        "aspectRect" => r#"<rect x="3" y="6" width="18" height="12" rx="2.2"/><path d="M8 3.6L6 6l2 2.4M16 20.4l2-2.4-2-2.4"/><path d="M6 6h4M18 18h-4"/>"#,
        "filterLines" => r#"<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2.1" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="2.1" fill="currentColor" stroke="none"/><circle cx="8" cy="17" r="2.1" fill="currentColor" stroke="none"/>"#,
        "ellipsis" => r#"<circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none"/>"#,
        "share" | "export" => r#"<path d="M12 3.5v11"/><path d="M8.4 6.9L12 3.3l3.6 3.6"/><path d="M7 10.5H5.8A1.8 1.8 0 0 0 4 12.3v6.4A1.8 1.8 0 0 0 5.8 20.5h12.4a1.8 1.8 0 0 0 1.8-1.8v-6.4a1.8 1.8 0 0 0-1.8-1.8H17"/>"#,
        "rotateCw" => r#"<path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.5"/><path d="M20 3.8v4.7h-4.7"/>"#,
        "wand" => r#"<path d="M4.5 19.5l9.4-9.4"/><path d="M15.4 4.2l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/><path d="M19.6 13.4l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"/><path d="M7.4 3.6l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5z"/>"#,
        "compare" => r#"<rect x="4" y="4.5" width="16" height="15" rx="3"/><path d="M12 2.5v19"/><path d="M6.8 9.2h3M6.8 12h3M6.8 14.8h2.2"/>"#,
        "colorWheel" => r#"<circle cx="12" cy="12" r="8.6"/><path d="M12 3.4v8.6l7.4 4.3M12 12L4.6 16.3M12 12l7.4-4.3"/>"#,
        "halfCircle" => r#"<circle cx="12" cy="12" r="8.6"/><path d="M12 3.4a8.6 8.6 0 0 1 0 17.2z" fill="currentColor" stroke="none"/>"#,
        "dropper" => r#"<path d="M14.8 3.8a2.4 2.4 0 0 1 3.4 3.4l-2 2 1 1-1.6 1.6-4.6-4.6L12.6 5.6l1 1z"/><path d="M11.4 8.4L4.6 15.2V19h3.8l6.8-6.8"/>"#,
        "curveBox" => r#"<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M6.5 17.5c3.4 0 4.4-10.6 11-10.6"/><circle cx="6.5" cy="17.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="17.5" cy="6.9" r="1.4" fill="currentColor" stroke="none"/>"#,
        "levelsBox" => r#"<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M7.5 16.5v-5M12 16.5v-9M16.5 16.5v-3"/>"#,
        "definition" => r#"<path d="M3.5 19.5h17L12 4.5z"/><path d="M7.6 14.6h8.8"/>"#,
        "selectiveColor" => r#"<circle cx="12" cy="12" r="4.2"/><circle cx="12" cy="4.4" r="1.5" fill="currentColor" stroke="none"/><circle cx="18.6" cy="8.2" r="1.5" fill="currentColor" stroke="none"/><circle cx="18.6" cy="15.8" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="19.6" r="1.5" fill="currentColor" stroke="none"/><circle cx="5.4" cy="15.8" r="1.5" fill="currentColor" stroke="none"/><circle cx="5.4" cy="8.2" r="1.5" fill="currentColor" stroke="none"/>"#,
        "waveform" => r#"<path d="M3 12h2.6l2-6 3 13 2.6-9 2 5.4H21"/>"#,
        "triangleBlade" => r#"<path d="M12 4.5L21 19.5H3z"/><path d="M8.4 14.4h7.2"/>"#,
        "vignetteCircle" => r#"<circle cx="12" cy="12" r="8.6"/><path d="M5.2 5.2l3.4 3.4M18.8 5.2l-3.4 3.4M5.2 18.8l3.4-3.4M18.8 18.8l-3.4-3.4"/>"#,
        "flipH" => r#"<path d="M12 3.5v17" stroke-dasharray="2.4 2.6"/><path d="M10 7.5L4 12l6 4.5z"/><path d="M14 7.5L20 12l-6 4.5z" fill="currentColor" stroke="none"/>"#,
        "flipV" => r#"<path d="M3.5 12h17" stroke-dasharray="2.4 2.6"/><path d="M7.5 10L12 4l4.5 6z"/><path d="M7.5 14L12 20l4.5-6z" fill="currentColor" stroke="none"/>"#,
        "straightenIcon" => r#"<circle cx="12" cy="12" r="8.6"/><path d="M6.6 15.4L15.4 6.6"/><path d="M9.4 17.4l-2 2M16.6 6.6l2-2"/>"#,
        "tiltV" => r#"<path d="M8.4 4.5h7.2L19 19.5H5z"/><path d="M12 8v8M9.6 13.6L12 16l2.4-2.4"/>"#,
        "tiltH" => r#"<path d="M4.5 8.4v7.2L19 19V5z"/><path d="M8 12h8M13.6 9.6L16 12l-2.4 2.4"/>"#,
        "cropMarks" => r#"<path d="M6.5 2.5v15h15"/><path d="M2.5 6.5h15v15"/>"#,
        "chevronsUpDown" => r#"<path d="M8.5 10L12 6.5 15.5 10"/><path d="M8.5 14L12 17.5 15.5 14"/>"#,
        "raw" => r#"<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6.5 14.5v-5h2.2a1.4 1.4 0 0 1 0 2.8H6.5m2.3 0 1.4 2.2"/><path d="M12.5 14.5 14 9.5l1.5 5m-2.4-1.6h1.8"/>"#,
        "edit" => r#"<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="10" cy="18" r="2" fill="currentColor" stroke="none"/>"#,
        "keyboard" => r#"<rect x="3" y="6.5" width="18" height="11" rx="2.2"/><path d="M6.5 10h.01M9.5 10h.01M12.5 10h.01M15.5 10h.01M18 10h.01M7 13.6h.01M10 13.6h.01M13 13.6h.01M16 13.6h1.5"/>"#,
        "stop" => r#"<rect x="7" y="7" width="10" height="10" rx="1.8"/>"#,
        _ => "",
    };
    view! {
        <svg
            width=size
            height=size
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            class=class
            style="display:block;flex-shrink:0"
            aria-hidden="true"
            focusable="false"
            inner_html=inner
        />
    }
}
