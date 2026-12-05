#!/usr/bin/env node
/**
 * Installer size limits (size-budget.json, MB), run in CI right after electron-builder:
 *
 *   node scripts/check-size.mjs win     Raffia-Agent-Setup-*.exe
 *   node scripts/check-size.mjs linux   Raffia-Agent-*.AppImage + .deb
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desk = path.resolve(here, "..");
const release = path.join(desk, "release");
const platform = process.argv[2];
const budget = JSON.parse(fs.readFileSync(path.join(desk, "size-budget.json"), "utf8"))[platform];
if (!budget) {
  console.error("Pakai: node scripts/check-size.mjs win|linux");
  process.exit(1);
}

let failed = false;
for (const [ext, limit] of Object.entries(budget)) {
  const files = fs.existsSync(release) ? fs.readdirSync(release).filter((f) => f.endsWith(`.${ext}`)) : [];
  if (!files.length) {
    console.error(`✗ tidak ada file .${ext} di release/`);
    failed = true;
    continue;
  }
  for (const f of files) {
    const size = fs.statSync(path.join(release, f)).size / 1048576;
    const ok = size <= limit;
    if (!ok) failed = true;
    console.log(`${ok ? "✓" : "✗"} ${f.padEnd(40)} ${size.toFixed(1).padStart(6)} MB / ${limit} MB`);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| ${f} | ${size.toFixed(1)} MB | ${limit} MB |\n`);
  }
}
if (failed) {
  console.error(
    "\n✗ Installer melewati batas ukuran (packages/desktop/size-budget.json). Cek dependency baru yang besar, atau naikkan\n" +
      "  batasnya kalau memang disengaja. Installer over its size limit: check for a big new dependency, or raise the limit on purpose."
  );
  process.exit(1);
}
