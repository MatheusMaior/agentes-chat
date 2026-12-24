#!/bin/sh
# Builds the Dock tile plug-in (src-tauri/dock-tile, ADR 0179) into src-tauri/native/DockTile.plugin, universal and
# signed, for the macOS bundle (tauri.native.conf.json puts it in Contents/PlugIns). Tauri signs the app around it but
# not inside it, so it is signed here first with the app's identity: `-` (ad-hoc) by default; with `--runtime` the
# hardened runtime and a timestamp, as notarization asks.
# Usage: scripts/dock-tile.sh [identity] [--runtime]
set -eu

cd "$(dirname "$0")/../src-tauri"
identity="${1:--}"
out=native/DockTile.plugin

rm -rf "$out"
mkdir -p "$out/Contents/MacOS"
cp dock-tile/Info.plist "$out/Contents/Info.plist"
clang -bundle -fobjc-arc -O2 -arch arm64 -arch x86_64 -mmacosx-version-min=11.0 -framework AppKit \
  -o "$out/Contents/MacOS/DockTile" dock-tile/DockTile.m

if [ "${2:-}" = "--runtime" ]; then
  codesign --force --options runtime --timestamp -s "$identity" "$out"
else
  codesign --force -s "$identity" "$out"
fi
codesign --verify --strict "$out"
