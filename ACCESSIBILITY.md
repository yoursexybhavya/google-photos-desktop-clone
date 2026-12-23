# Accessibility Statement

**FOTOSK** aims to be comfortable, legible, and keyboard-accessible across macOS and Windows desktops.

## Supported Features

- **Full Keyboard Navigation**:
  - `Cmd/Ctrl + F`: Focus global photo search
  - `Cmd/Ctrl + \`: Toggle navigation sidebar
  - `Space` / `Enter`: Open or preview focused media
  - `Arrow Left` / `Arrow Right` / `Escape`: Navigate Lightbox and close modals
  - `Cmd/Ctrl + A`, `Shift + Click`, `Cmd/Ctrl + Click`: Multi-select photos cleanly without fine-motor marquee dragging
  - `?`: Open interactive Keyboard Shortcuts reference modal
- **Dual High-Contrast Themes**: Both Dark and Light themes respect OS appearance preferences and maintain readable text contrast (`var(--ink)`, `var(--ink-2)` over elevated surfaces).
- **Semantic Landmarks & Live Regions**: Interactive controls use native `<button>`, `aria-label`, `role="alert"`, and `role="status"` progress banners.

## Feedback

If you encounter a keyboard trap, missing screen-reader label, or low-contrast control, please open a bug report in GitHub Issues or via the in-app **Bug Reports** view.
