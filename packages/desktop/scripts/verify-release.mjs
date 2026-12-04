#!/usr/bin/env node
/**
 * Check a finished installer build before it is published (run by the workflow after `pack` / `pack:linux`):
 *
 *   node scripts/verify-release.mjs win|linux
 *
 * - latest.yml (Windows) / latest-linux.yml (Linux) exist, carry the expected version, and every file they
 *   list is in release/ with the same size and sha512 — otherwise installed apps could not update;
 * - the expected installers are there (.exe + .blockmap / .AppImage + .deb);
 * - the unpacked app has resources/app-update.yml, the window preload and electron-updater.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desk = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// RAFFIA_RELEASE_DIR: another output folder (tests)
const rel = process.env.RAFFIA_RELEASE_DIR || path.join(desk, "release");
const platform = process.argv[2];
if (platform !== "win" && platform !== "linux") {
  console.error("usage: verify-release.mjs win|linux");
  process.exit(2);
}

const problems = [];
const fail = (m) => problems.push(m);

/** The few fields electron-builder writes into latest*.yml (flat YAML with one `files:` list). */
function parseLatestYml(text) {
  const out = { version: null, files: [] };
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const top = /^(\w+):\s*(.*)$/.exec(raw);
    if (top) {
      cur = null;
      if (top[1] === "version") out.version = top[2].replace(/^['"]|['"]$/g, "");
      continue;
    }
    const item = /^\s*-\s+(\w+):\s*(.*)$/.exec(raw);
    if (item) {
      cur = { [item[1]]: item[2].replace(/^['"]|['"]$/g, "") };
      out.files.push(cur);
      continue;
    }
    const field = /^\s+(\w+):\s*(.*)$/.exec(raw);
    if (field && cur) cur[field[1]] = field[2].replace(/^['"]|['"]$/g, "");
  }
  return out;
}

const sha512 = (file) => createHash("sha512").update(fs.readFileSync(file)).digest("base64");
const version = (process.env.RAFFIA_APP_VERSION || JSON.parse(fs.readFileSync(path.join(desk, "app", "package.json"), "utf8")).version)
  .trim()
  .replace(/^v/, "");

const ymlName = platform === "win" ? "latest.yml" : "latest-linux.yml";
const ymlPath = path.join(rel, ymlName);
if (!fs.existsSync(ymlPath)) {
  fail(`${ymlName} is missing (publish config in electron-builder.yml?)`);
} else {
  const y = parseLatestYml(fs.readFileSync(ymlPath, "utf8"));
  if (y.version !== version) fail(`${ymlName}: version ${y.version} ≠ ${version}`);
  if (!y.files.length) fail(`${ymlName}: no files listed`);
  for (const f of y.files) {
    const file = path.join(rel, f.url ?? "");
    if (!f.url || !fs.existsSync(file)) {
      fail(`${ymlName}: ${f.url} is not in release/`);
      continue;
    }
    if (String(fs.statSync(file).size) !== String(f.size)) fail(`${ymlName}: size of ${f.url} differs`);
    if (sha512(file) !== f.sha512) fail(`${ymlName}: sha512 of ${f.url} differs`);
    console.log(`• ${ymlName} → ${f.url} (${(fs.statSync(file).size / 1048576).toFixed(1)} MB) ✓`);
  }
}

const expect =
  platform === "win"
    ? [`Raffia-Agent-Setup-${version}.exe`, `Raffia-Agent-Setup-${version}.exe.blockmap`]
    : [`Raffia-Agent-${version}.AppImage`, `Raffia-Agent-${version}.deb`];
for (const f of expect) if (!fs.existsSync(path.join(rel, f))) fail(`${f} is missing`);

const unpacked = path.join(rel, platform === "win" ? "win-unpacked" : "linux-unpacked", "resources");
for (const f of [
  "app-update.yml",
  "app/dist/preload.js",
  "app/dist/updater.js",
  "app/dist/acp-entry.js",
  "app/node_modules/electron-updater/out/main.js",
  "app/node_modules/@raffia/agent/dist/acp/main.js",
]) {
  if (!fs.existsSync(path.join(unpacked, f))) fail(`${path.relative(rel, path.join(unpacked, f))} is missing`);
}

if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`);
  process.exit(1);
}
console.log(`✓ ${platform} release ${version} is complete`);
