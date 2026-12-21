#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${GPHOTOS_DATA_DIR:-$HOME/Library/Application Support/GooglePhotosClone}"
OUT_DIR="$ROOT_DIR/release/mac-arm64"
APP_DIR="$OUT_DIR/FOTOSK.app"

echo "1/5 Building release Swift helper + Rust native core..."
swift build -c release --package-path "$ROOT_DIR/native/macos"
PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH" cargo build --release --manifest-path "$ROOT_DIR/native/rust/Cargo.toml"
cp "$ROOT_DIR/native/rust/target/release/libfotosk_napi.dylib" "$ROOT_DIR/native/rust/fotosk_native.node"

echo "2/5 Building main + renderer bundles..."
(cd "$ROOT_DIR" && npm run build)

echo "3/5 Staging macOS .app bundle..."
rm -rf "$APP_DIR"
mkdir -p "$OUT_DIR"
cp -R "$ROOT_DIR/node_modules/electron/dist/Electron.app" "$APP_DIR"

RES_DIR="$APP_DIR/Contents/Resources"
APP_PAYLOAD="$RES_DIR/app"
rm -rf "$RES_DIR/default_app.asar"
mkdir -p "$APP_PAYLOAD/dist" "$APP_PAYLOAD/dist-electron" "$APP_PAYLOAD/node_modules" "$RES_DIR/bin" "$RES_DIR/models" "$RES_DIR/assets"

cp -R "$ROOT_DIR/dist/"* "$APP_PAYLOAD/dist/"
cp -R "$ROOT_DIR/dist-electron/"* "$APP_PAYLOAD/dist-electron/"
cp "$ROOT_DIR/package.json" "$APP_PAYLOAD/package.json"

# Copy production native & JS dependencies cleanly
node -e '
  const fs = require("fs");
  const path = require("path");
  const root = process.argv[1];
  const out = process.argv[2];
  const seen = new Set();
  const queue = ["better-sqlite3", "sqlite-vec"];
  while (queue.length) {
    const pkg = queue.shift();
    if (seen.has(pkg)) continue;
    seen.add(pkg);
    const src = path.join(root, "node_modules", pkg);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(out, "node_modules", pkg);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true, dereference: true });
    const pj = path.join(src, "package.json");
    if (fs.existsSync(pj)) {
      const parsed = JSON.parse(fs.readFileSync(pj, "utf8"));
      const deps = [
        ...Object.keys(parsed.dependencies || {}),
        ...Object.keys(parsed.optionalDependencies || {}),
      ];
      for (const d of deps) queue.push(d);
    }
  }
' "$ROOT_DIR" "$APP_PAYLOAD"

echo "4/5 Copying native helper, Rust core, ffmpeg, models, and offline geo assets..."
cp "$ROOT_DIR/native/macos/.build/release/gphotos-macos-helper" "$RES_DIR/bin/gphotos-macos-helper"
chmod +x "$RES_DIR/bin/gphotos-macos-helper"
if [ -f "$ROOT_DIR/native/rust/fotosk_native.node" ]; then
  cp "$ROOT_DIR/native/rust/fotosk_native.node" "$RES_DIR/bin/fotosk_native.node"
fi

for binName in ffmpeg ffprobe; do
  if command -v "$binName" >/dev/null 2>&1; then
    cp -L "$(command -v "$binName")" "$RES_DIR/bin/$binName"
    chmod +x "$RES_DIR/bin/$binName"
  fi
done

if [ -d "$DATA_DIR/models" ]; then
  for item in w600k_r50.mlmodelc mobileclip_s2_vision.mlmodelc mobileclip_s2_text.mlmodelc tokenizer.json manifest.json; do
    if [ -e "$DATA_DIR/models/$item" ]; then
      cp -R "$DATA_DIR/models/$item" "$RES_DIR/models/$item"
    fi
  done
fi

if [ -d "$DATA_DIR/assets" ]; then
  cp -R "$DATA_DIR/assets/"* "$RES_DIR/assets/"
fi
if [ -f "$DATA_DIR/gazetteer.sqlite" ]; then
  cp "$DATA_DIR/gazetteer.sqlite" "$RES_DIR/gazetteer.sqlite"
fi
if [ -f "$ROOT_DIR/resources/icon.icns" ]; then
  cp "$ROOT_DIR/resources/icon.icns" "$RES_DIR/FOTOSK.icns"
  cp "$ROOT_DIR/resources/icon.icns" "$RES_DIR/electron.icns"
  cp "$ROOT_DIR/resources/icon.png" "$RES_DIR/icon.png"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile FOTOSK.icns" "$APP_DIR/Contents/Info.plist"
fi

/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName FOTOSK" "$APP_DIR/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName FOTOSK" "$APP_DIR/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.local.fotosk" "$APP_DIR/Contents/Info.plist"

echo "5/5 Ad-hoc codesigning .app..."
codesign --force --deep --sign - "$APP_DIR" >/dev/null 2>&1 || true

echo "Packaged cleanly: $APP_DIR ($(du -sh "$APP_DIR" | awk '{print $1}'))"
