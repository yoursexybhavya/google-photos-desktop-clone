# Security Policy

## Supported Versions

| Version | Supported | Notes |
| --- | --- | --- |
| `0.5.x` (`main`) | Yes | Active Rust/Tauri macOS & Windows builds |
| `< 0.5.0` | No | Legacy Electron runtime (end of support) |

## Privacy & Security Architecture

- **Local-First Processing**: Photo indexing, EXIF/QuickTime parsing, face clustering, OCR, and CLIP embeddings stay local to the user's machine (`~/Library/Application Support/GooglePhotosClone` on macOS, `%APPDATA%\GooglePhotosClone` on Windows).
- **Hidden & Archive Vault Protection**: Access to Hidden items requires session unlock via native OS authentication (**Touch ID / Mac Password** on macOS via `LocalAuthentication`; **Windows Hello Fingerprint / Face / PIN** on Windows via `UserConsentVerifier`) or an optional custom FOTOSK Passcode protected with salted **PBKDF2-HMAC-SHA256** (100,000 iterations) and constant-time comparison.
- **API Keys**: Optional cloud AI provider keys (Gemini / OpenAI / Anthropic) are stored in the OS Keychain / Credential Manager rather than plain-text config exports.
- **Local Media HTTP Server**: Loops back exclusively on `127.0.0.1` with a per-session random bearer token.

## Reporting a Vulnerability

Please **do not** file public GitHub issues for sensitive security vulnerabilities.

1. Use [GitHub Private Vulnerability Reporting](https://github.com/yoursexybhavya/google-photos-desktop-clone/security/advisories/new) if enabled on the repository, **or**
2. Email **krishnajangid6781@gmail.com** with the subject `[FOTOSK SECURITY]` containing:
   - Affected component (`src-tauri`, `src-ui`, `fotosk-core`, helper, or `website/`)
   - Reproduction steps or proof-of-concept
   - Impact assessment (e.g., bypass of Hidden vault lock, arbitrary local file read, media token leak)

We aim to acknowledge reports within 48 hours and coordinate a patched release before public disclosure.
