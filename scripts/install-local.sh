#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN_DIR="${DECKY_HOME:-$HOME/homebrew}/plugins/NonSteam-Home-Fix"

if [ ! -f "$SRC_DIR/dist/index.js" ]; then
  echo "Error: dist/index.js not found. Run 'npm run build' first." >&2
  exit 1
fi

echo "Installing NonSteam Home Fix to: $PLUGIN_DIR"
sudo mkdir -p "$PLUGIN_DIR"
sudo rsync -a --delete \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude 'src' \
  --exclude 'scripts' \
  --exclude '*.zip' \
  "$SRC_DIR/plugin.json" \
  "$SRC_DIR/package.json" \
  "$SRC_DIR/main.py" \
  "$SRC_DIR/dist" \
  "$PLUGIN_DIR/"

echo "Done. Reload in Decky or restart plugin_loader when ready:"
echo "  sudo systemctl restart plugin_loader.service"
