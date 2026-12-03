#!/usr/bin/env bash
# Jalankan browser desktop (Chrome/Chromium/Edge/Brave) dengan remote debugging
# agar tool `browser` Raffia bisa menyambung via Chrome DevTools Protocol (CDP).
#
# Penggunaan:
#   ./scripts/launch-chrome.sh
#   CHROME_BIN=/usr/bin/chromium ./scripts/launch-chrome.sh
#
# Pastikan tidak ada instance Chrome lain yang memakai port 9222.

set -euo pipefail

CHROME_BIN="${CHROME_BIN:-google-chrome}"
PROFILE_DIR="${RAFFIA_CHROME_PROFILE:-${RUNE_CHROME_PROFILE:-$HOME/.raffia-chrome-profile}}"
# Profil dari sebelum ganti nama (Rune) dipindah sekali, supaya login situs tetap ada.
if [ "$PROFILE_DIR" = "$HOME/.raffia-chrome-profile" ] && [ ! -e "$PROFILE_DIR" ] && [ -d "$HOME/.rune-chrome-profile" ]; then
  mv "$HOME/.rune-chrome-profile" "$PROFILE_DIR"
fi

mkdir -p "$PROFILE_DIR"

exec "$CHROME_BIN" \
  --remote-debugging-port=9222 \
  --user-data-dir="$PROFILE_DIR" \
  --no-first-run \
  --no-default-browser-check \
  "$@"
