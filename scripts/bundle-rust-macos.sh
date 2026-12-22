#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${GPHOTOS_DATA_DIR:-$HOME/Library/Application Support/GooglePhotosClone}"
OUT_DIR="$ROOT_DIR/release/mac-arm64"
APP_DIR="$OUT_DIR/FOTOSK.app"

echo "1/4 Building Rust WASM + renderer bundle + Rust core FFI + Swift helper + Rust Tauri binary..."
(cd "$ROOT_DIR" && npm run build:renderer)
PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH" cargo build --release --manifest-path "$ROOT_DIR/native/rust/Cargo.toml" -p fotosk-core -p fotosk-ffi
swift build -c release --package-path "$ROOT_DIR/native/macos"
PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH" cargo build --release --manifest-path "$ROOT_DIR/src-tauri/Cargo.toml"

echo "2/4 Staging pure-Rust FOTOSK.app bundle..."
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources/bin" "$APP_DIR/Contents/Resources/models" "$APP_DIR/Contents/Resources/assets"

cp "$ROOT_DIR/src-tauri/target/release/fotosk" "$APP_DIR/Contents/MacOS/FOTOSK"
chmod +x "$APP_DIR/Contents/MacOS/FOTOSK"

RES_DIR="$APP_DIR/Contents/Resources"
cp "$ROOT_DIR/native/macos/.build/release/gphotos-macos-helper" "$RES_DIR/bin/gphotos-macos-helper"
chmod +x "$RES_DIR/bin/gphotos-macos-helper"

if [ -f "$ROOT_DIR/node_modules/sqlite-vec-darwin-arm64/vec0.dylib" ]; then
  cp "$ROOT_DIR/node_modules/sqlite-vec-darwin-arm64/vec0.dylib" "$RES_DIR/bin/vec0.dylib"
fi

for binName in ffmpeg ffprobe; do
  if command -v "$binName" >/dev/null 2>&1; then
    cp -L "$(command -v "$binName")" "$RES_DIR/bin/$binName"
    chmod +x "$RES_DIR/bin/$binName"
  fi
done

echo "3/4 Staging CoreML models, offline gazetteer, basemap & icons..."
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
  cp "$ROOT_DIR/resources/icon.png" "$RES_DIR/icon.png"
fi

cat > "$APP_DIR/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>FOTOSK</string>
  <key>CFBundleExecutable</key>
  <string>FOTOSK</string>
  <key>CFBundleIconFile</key>
  <string>FOTOSK.icns</string>
  <key>CFBundleIdentifier</key>
  <string>com.local.fotosk</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>FOTOSK</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.5.0</string>
  <key>CFBundleVersion</key>
  <string>0.5.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

echo "4/4 Ad-hoc codesigning .app..."
codesign --force --deep --sign - "$APP_DIR" >/dev/null 2>&1 || true

echo "Packaged pure-Rust FOTOSK cleanly: $APP_DIR ($(du -sh "$APP_DIR" | awk '{print $1}'))"
