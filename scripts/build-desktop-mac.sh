#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
UI_DIR="$REPO_DIR/hubmarketing-ui"

cd "$UI_DIR"
echo "[HubMarketing] Build UI..."
npm run build

echo "[HubMarketing] Build installateur macOS (DMG + ZIP)..."
npm run desktop:pack:mac

echo "[HubMarketing] Installateur macOS pret dans $UI_DIR/desktop-dist"
