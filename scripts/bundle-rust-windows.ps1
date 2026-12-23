param(
  [switch]$SkipFfmpeg,
  [switch]$SkipGeo
)

$ErrorActionPreference = "Stop"
$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$StageDir = Join-Path $RootDir "src-tauri/target/win-resources"
$BinStage = Join-Path $StageDir "bin"
$OutDir = Join-Path $RootDir "release/win-x64"

Write-Host "1/4 Building Rust WASM frontend (Trunk + CSP boot script)..."
Push-Location $RootDir
try {
  trunk build --config src-ui/Trunk.toml --release
  if ($LASTEXITCODE -ne 0) { throw "trunk build failed" }
  python scripts/postprocess-trunk.py
  if ($LASTEXITCODE -ne 0) { throw "postprocess-trunk.py failed" }

  Write-Host "2/4 Building pure-Rust Windows helper binary (fotosk-win-helper.exe)..."
  cargo build --release --manifest-path native/rust/Cargo.toml -p fotosk-win-helper
  if ($LASTEXITCODE -ne 0) { throw "fotosk-win-helper build failed" }

  Write-Host "3/4 Staging pure-Rust Windows runtime resources..."
  if (Test-Path $StageDir) { Remove-Item -Path $StageDir -Recurse -Force }
  New-Item -ItemType Directory -Path $BinStage -Force | Out-Null

  $HelperExe = Join-Path $RootDir "native/rust/target/release/fotosk-win-helper.exe"
  if (-not (Test-Path $HelperExe)) { throw "Missing built helper at $HelperExe" }
  Copy-Item -Path $HelperExe -Destination (Join-Path $BinStage "fotosk-win-helper.exe") -Force

  if (-not $SkipFfmpeg) {
    $ffZip = Join-Path $StageDir "ffmpeg-win64.zip"
    $ffExtract = Join-Path $StageDir "ffmpeg-tmp"
    $ffUrl = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip"
    Invoke-WebRequest -Uri $ffUrl -OutFile $ffZip -UseBasicParsing
    Expand-Archive -Path $ffZip -DestinationPath $ffExtract -Force
    Get-ChildItem -Path $ffExtract -Recurse -Include "ffmpeg.exe","ffprobe.exe" | ForEach-Object {
      Copy-Item -Path $_.FullName -Destination (Join-Path $BinStage $_.Name) -Force
    }
    Remove-Item -Path $ffZip, $ffExtract -Recurse -Force
  }

  if (-not $SkipGeo) {
    uv run scripts/build-geo-assets.py --out-dir $StageDir
    if ($LASTEXITCODE -ne 0) { throw "build-geo-assets.py failed" }
  }

  Write-Host "4/4 Building Tauri Windows installer (NSIS + MSI) & portable archive..."
  Push-Location (Join-Path $RootDir "src-tauri")
  try {
    cargo tauri build --config tauri.bundle-windows.conf.json --bundles nsis,msi
    if ($LASTEXITCODE -ne 0) { throw "cargo tauri build failed" }
  } finally {
    Pop-Location
  }

  if (Test-Path $OutDir) { Remove-Item -Path $OutDir -Recurse -Force }
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

  $BundleDir = Join-Path $RootDir "src-tauri/target/release/bundle"
  Get-ChildItem -Path $BundleDir -Recurse -Include "*.exe","*.msi" | ForEach-Object {
    Copy-Item -Path $_.FullName -Destination (Join-Path $OutDir $_.Name) -Force
  }

  # Stage clean portable folder alongside installers (WebView2Loader.dll + fotosk.exe + pure-Rust resources)
  $PortableStage = Join-Path $OutDir "FOTOSK-Portable"
  New-Item -ItemType Directory -Path $PortableStage -Force | Out-Null
  Copy-Item -Path (Join-Path $RootDir "src-tauri/target/release/fotosk.exe") -Destination (Join-Path $PortableStage "FOTOSK.exe") -Force
  $Wv2Dll = Join-Path $RootDir "src-tauri/target/release/WebView2Loader.dll"
  if (Test-Path $Wv2Dll) {
    Copy-Item -Path $Wv2Dll -Destination (Join-Path $PortableStage "WebView2Loader.dll") -Force
  }
  Copy-Item -Path (Join-Path $StageDir "*") -Destination $PortableStage -Recurse -Force

  $ZipOut = Join-Path $OutDir "FOTOSK-Portable-win-x64.zip"
  Compress-Archive -Path (Join-Path $PortableStage "*") -DestinationPath $ZipOut -Force
  Remove-Item -Path $PortableStage -Recurse -Force

  Write-Host "Windows pure-Rust package ready cleanly at $OutDir"
} finally {
  Pop-Location
}
