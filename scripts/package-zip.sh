#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$SRC_DIR/package.json")"
OUT_ZIP="$SRC_DIR/NonSteam-Home-Fix-v${VERSION}.zip"
DOWNLOADS_DIR="${HOME}/Downloads"

if [ ! -f "$SRC_DIR/dist/index.js" ]; then
  echo "Error: dist/index.js not found. Run 'npm run build' first." >&2
  exit 1
fi

python3 - "$SRC_DIR" "$OUT_ZIP" <<'PYEOF'
import os
import sys
import zipfile

src_dir, out_zip = sys.argv[1], sys.argv[2]
root = "NonSteam-Home-Fix"

files = [
    ("plugin.json", f"{root}/plugin.json"),
    ("package.json", f"{root}/package.json"),
    ("main.py", f"{root}/main.py"),
    ("dist/index.js", f"{root}/dist/index.js"),
]

license_path = os.path.join(src_dir, "LICENSE")
if os.path.isfile(license_path):
    files.append(("LICENSE", f"{root}/LICENSE"))

tmp_zip = out_zip + ".tmp"
with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for rel_src, arc_name in files:
        full_src = os.path.join(src_dir, rel_src)
        if not os.path.isfile(full_src):
            raise FileNotFoundError(f"Missing required build artifact: {full_src}")
        zf.write(full_src, arcname=arc_name)

os.replace(tmp_zip, out_zip)
print(f"Created {out_zip} ({os.path.getsize(out_zip)} bytes)")
PYEOF

if [ -d "$DOWNLOADS_DIR" ] && [ -w "$DOWNLOADS_DIR" ]; then
  cp -f "$OUT_ZIP" "$DOWNLOADS_DIR/NonSteam-Home-Fix-v${VERSION}.zip"
  echo "Copied to $DOWNLOADS_DIR/NonSteam-Home-Fix-v${VERSION}.zip"
fi
