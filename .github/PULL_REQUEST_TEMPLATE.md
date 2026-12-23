## Summary

<!-- Describe what this PR changes and why. -->

## Related Issue

<!-- Fixes #(issue) -->

## Checklist

- [ ] Read-only external drive safety preserved (no unrequested writes/deletes to user media folders)
- [ ] macOS and Windows parity maintained (or platform scope clearly noted)
- [ ] `npm run test:rust` passes locally
- [ ] Windows cross-check (`cargo check --target x86_64-pc-windows-gnu` on `src-tauri` & `fotosk-win-helper`) passes if backend/helper code changed
- [ ] Screenshots attached if UI/UX changed
