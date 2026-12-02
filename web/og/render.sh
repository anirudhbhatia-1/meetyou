#!/bin/sh
# Renders web/og/og-image.html to web/public/og-image.png (1200×630) with headless Chrome.
# Needs Google Chrome and `pnpm install` (for the bundled fonts). Run from the repository root.
set -eu
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
HERE="$(cd "$(dirname "$0")" && pwd)"
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --allow-file-access-from-files --virtual-time-budget=2000 \
  --window-size=1200,630 --screenshot="$HERE/../public/og-image.png" "file://$HERE/og-image.html"
