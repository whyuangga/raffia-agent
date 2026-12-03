# Jalankan Microsoft Edge / Chrome dengan remote debugging agar tool `browser`
# Raffia bisa menyambung via Chrome DevTools Protocol (CDP).
#
# Penggunaan (PowerShell):
#   .\scripts\launch-chrome.ps1
# Set $env:CHROME_BIN ke path browser kalau bukan default.

$CHROME_BIN = $env:CHROME_BIN
if (-not $CHROME_BIN) {
  $CHROME_BIN = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
  if (-not (Test-Path $CHROME_BIN)) {
    $CHROME_BIN = "C:\Program Files\Google\Chrome\Application\chrome.exe"
  }
}

$PROFILE_DIR = if ($env:RAFFIA_CHROME_PROFILE) { $env:RAFFIA_CHROME_PROFILE } else { "$env:USERPROFILE\.raffia-chrome-profile" }
New-Item -ItemType Directory -Force -Path $PROFILE_DIR | Out-Null

& $CHROME_BIN `
  --remote-debugging-port=9222 `
  --user-data-dir="$PROFILE_DIR" `
  --no-first-run `
  --no-default-browser-check
