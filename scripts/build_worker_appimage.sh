#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/indexer"

echo "[1/4] Sync Python environment with build extras..."
uv sync --locked --extra build

echo "[2/4] Build YukiWorker with PyInstaller..."
uv run --no-sync pyinstaller --noconfirm --clean YukiWorker.spec

DIST="$ROOT/indexer/dist/YukiWorker"
if [ ! -x "$DIST/YukiWorker" ]; then
  echo "PyInstaller build failed: $DIST/YukiWorker not found" >&2
  exit 1
fi

echo "[3/4] Create AppDir..."
APPDIR="$ROOT/dist-appimage/YukiWorker.AppDir"
rm -rf "$APPDIR"
mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/share/applications" "$APPDIR/usr/share/icons/hicolor/256x256/apps"
cp -a "$DIST" "$APPDIR/usr/bin/YukiWorker"
cp "$ROOT/packaging/linux/AppRun" "$APPDIR/AppRun"
chmod +x "$APPDIR/AppRun"
cp "$ROOT/packaging/linux/yuki-worker.desktop" "$APPDIR/yuki-worker.desktop"
cp "$ROOT/packaging/yuki-worker.png" "$APPDIR/yuki-worker.png"
cp "$ROOT/packaging/yuki-worker.png" "$APPDIR/usr/share/icons/hicolor/256x256/apps/yuki-worker.png"
cp "$ROOT/packaging/linux/yuki-worker.desktop" "$APPDIR/usr/share/applications/yuki-worker.desktop"

echo "[4/4] Package as AppImage..."
TOOL_DIR="$ROOT/build-tools"
TOOL="$TOOL_DIR/appimagetool-x86_64.AppImage"
mkdir -p "$TOOL_DIR"
if [ ! -x "$TOOL" ]; then
  curl -fsSL -o "$TOOL" "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage"
  chmod +x "$TOOL"
fi
OUT_DIR="$ROOT/dist-appimage"
mkdir -p "$OUT_DIR"
ARCH=x86_64 "$TOOL" --appimage-extract-and-run "$APPDIR" "$OUT_DIR/YukiWorker-x86_64.AppImage"

echo "Built: $OUT_DIR/YukiWorker-x86_64.AppImage"
ls -lh "$OUT_DIR/YukiWorker-x86_64.AppImage"
