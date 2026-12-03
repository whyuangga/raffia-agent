#!/usr/bin/env bash
# Regenerates every Raffia brand asset from the master mark
# (packages/web/public/assets/logo_raffia_mark_source.png, bronze on white, 1254px).
#
# Needs ImageMagick 6 (`convert`) and Node (potrace is installed into a temp folder for the SVG trace).
# Usage: bash scripts/brand-assets.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
A="$ROOT/packages/web/public/assets"
RES="$ROOT/packages/web/android/app/src/main/res"
SRC="$A/logo_raffia_mark_source.png"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT

BRONZE="#AA4D15"
KREM="#FAF9F6"
DARK="#0C0E13"
declare -A ACCENT=([primal]="#F42992" [abyssal]="#E03A3E" [chaos]="#3B82F6")

# 1) Square alpha mask of the mark (tight crop around the circle, small margin).
convert "$SRC" -background white -alpha remove -alpha off -colorspace gray -threshold 55% -negate -format "%@" info: >"$W/box"
BOX="$(cat "$W/box")"
convert "$SRC" -background white -alpha remove -alpha off -colorspace gray -crop "$BOX" +repage \
  -bordercolor white -border 4 -gravity center -background white \
  -extent "$(convert "$SRC" -background white -alpha remove -alpha off -colorspace gray -crop "$BOX" +repage -format '%[fx:max(w,h)+8]x%[fx:max(w,h)+8]' info:)" +repage \
  -resize 1600x1600 -negate -level 3%,60% "$W/alpha.png"

# mark <color> <size> <out> [dilate-radius]  — transparent PNG; small sizes get bolder strokes.
mark() {
  local color="$1" size="$2" out="$3" dil="${4:-0}"
  local m="$W/alpha.png"
  if [ "$dil" != 0 ]; then convert "$W/alpha.png" -morphology Dilate "Disk:$dil" "$W/alpha_d$dil.png"; m="$W/alpha_d$dil.png"; fi
  convert -size 1600x1600 "xc:$color" \( "$m" \) -alpha off -compose CopyOpacity -composite \
    -filter Lanczos -resize "${size}x${size}" "$out"
}
dil_for() { case "$1" in 16) echo 14 ;; 32) echo 9 ;; 48) echo 6 ;; *) echo 0 ;; esac; }

# 2) SVG trace (100×100 viewBox), shared by every color.
( cd "$W" && npm init -y >/dev/null && npm i --silent --no-audit --no-fund potrace@2 >/dev/null )
convert "$W/alpha.png" -resize 800x800 -negate -threshold 50% "$W/trace.png"
# Bold variant for small sizes (tab icon, sidebar, avatars): strokes thickened so they survive 16–24 px.
convert "$W/alpha.png" -morphology Dilate Disk:16 -resize 800x800 -negate -threshold 50% "$W/trace_bold.png"
cat >"$W/trace.cjs" <<'EOF'
const potrace = require("potrace");
const fs = require("fs");
potrace.trace(process.argv[2], { threshold: 128, turdSize: 4, optTolerance: 0.6, alphaMax: 1.0 }, (err, svg) => {
  if (err) throw err;
  const d = svg.match(/ d="([^"]+)"/)[1]
    .replace(/-?\d+(\.\d+)?/g, (n) => String(Math.round((parseFloat(n) * 100 / 800) * 100) / 100))
    .replace(/,\s+/g, ",").replace(/\s+/g, " ").trim();
  fs.writeFileSync(process.argv[3], d);
});
EOF
( cd "$W" && node trace.cjs trace.png path.txt && node trace.cjs trace_bold.png path_bold.txt )
svg() { # svg <out> <fill> [background] [path file]
  local bg=""
  [ -n "${3:-}" ] && bg="<rect width=\"100\" height=\"100\" fill=\"$3\"/>"
  printf '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">%s<path fill="%s" fill-rule="evenodd" d="%s"/></svg>\n' \
    "$bg" "$2" "$(cat "${4:-$W/path_bold.txt}")" >"$1"
}

# 3) Web favicons: bronze default + per-accent + krem (bronze on cream).
# favicon*.svg = bold (small sizes); logo_raffia_*.svg = full detail (hero, big displays).
svg "$A/logo_raffia_mark.svg" "$BRONZE" "" "$W/path.txt"
svg "$A/logo_raffia_mark_krem.svg" "$BRONZE" "$KREM" "$W/path.txt"
svg "$ROOT/packages/web/public/favicon.svg" "$BRONZE"
for s in 16 32 48 180 192 256 512; do mark "$BRONZE" "$s" "$A/favicon-$s.png" "$(dil_for $s)"; done
convert "$A/favicon-16.png" "$A/favicon-32.png" "$A/favicon-48.png" "$A/favicon-256.png" "$A/favicon.ico"
cp "$A/favicon.ico" "$ROOT/packages/web/public/favicon.ico"
for k in "${!ACCENT[@]}"; do
  c="${ACCENT[$k]}"
  svg "$A/favicon_$k.svg" "$c"
  svg "$A/logo_raffia_$k.svg" "$c" "" "$W/path.txt"
  for s in 16 32 48 180 512; do mark "$c" "$s" "$A/favicon_$k-$s.png" "$(dil_for $s)"; done
  convert "$A/favicon_$k-16.png" "$A/favicon_$k-32.png" "$A/favicon_$k-48.png" "$A/favicon_$k-180.png" "$A/favicon_$k.ico"
done
for s in 16 32 48 180 512; do
  mark "$BRONZE" "$s" "$W/k.png" "$(dil_for $s)"
  convert "$W/k.png" -background "$KREM" -flatten "$A/favicon_krem-$s.png"
done
convert "$A/favicon_krem-16.png" "$A/favicon_krem-32.png" "$A/favicon_krem-48.png" "$A/favicon_krem-180.png" "$A/favicon_krem.ico"

# 4) Big bronze logos (transparent mark; mark + wordmark).
mark "$BRONZE" 2048 "$A/logo_raffia_artifact_bronze.png"
mark "$BRONZE" 1400 "$W/big.png"
convert -size 2048x2048 xc:none \( "$W/big.png" \) -gravity north -geometry +0+110 -composite \
  -font DejaVu-Serif-Bold -pointsize 210 -fill "$BRONZE" -gravity south -annotate +0+150 "raffia-agent" \
  -trim +repage -bordercolor none -border 40 "$A/logo_raffia_agent_bronze.png"

# 5) Android launcher icons (dark tile like before) + splash (mark on cream).
for pair in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  d="${pair%%:*}"; s="${pair##*:}"; L=$((s * 4))
  r=$((L * 13 / 100))
  mark "$BRONZE" $((L * 72 / 100)) "$W/m.png"
  convert -size ${L}x${L} xc:none -fill "$DARK" -draw "roundrectangle 0,0 $((L - 1)),$((L - 1)) $r,$r" \
    "$W/m.png" -gravity center -composite -resize ${s}x${s} "$RES/mipmap-$d/ic_launcher.png"
  convert -size ${L}x${L} xc:none -fill "$DARK" -draw "circle $((L / 2)),$((L / 2)) $((L / 2)),1" \
    "$W/m.png" -gravity center -composite -resize ${s}x${s} "$RES/mipmap-$d/ic_launcher_round.png"
  f=$((s * 9 / 4))
  mark "$BRONZE" $((f * 57 / 100)) "$W/f.png"
  convert -size ${f}x${f} xc:none "$W/f.png" -gravity center -composite "$RES/mipmap-$d/ic_launcher_foreground.png"
done
for p in "$RES"/drawable*/splash.png; do
  sz="$(identify -format '%wx%h' "$p")"; wd="${sz%x*}"; ht="${sz#*x}"
  m=$(( (wd < ht ? wd : ht) * 38 / 100 ))
  mark "$BRONZE" "$m" "$W/s.png"
  convert -size "$sz" "xc:$KREM" "$W/s.png" -gravity center -composite -alpha off "$p"
done

# 6) README banner (1600×500): mark, serif wordmark, rule, tagline.
mark "$BRONZE" 360 "$W/b.png"
convert -size 1600x500 "xc:#FBFAF8" "$W/b.png" -gravity west -geometry +180+0 -composite \
  -font DejaVu-Serif-Bold -pointsize 118 -fill "$BRONZE" -gravity northwest -annotate +600+130 "raffia-agent" \
  -stroke "$BRONZE" -strokewidth 2 -draw "line 604,292 1400,292" -stroke none \
  -font DejaVu-Serif -pointsize 30 -fill "#7A4A2E" -annotate +604+312 "Personal AI agent  ·  shell  ·  files  ·  web  ·  browser" \
  -alpha off "$ROOT/docs/assets/raffia-banner.png"

echo "✓ brand assets regenerated"
