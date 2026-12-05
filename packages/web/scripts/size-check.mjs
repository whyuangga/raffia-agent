#!/usr/bin/env node
/**
 * Size limits of the built UI (packages/web/dist), run in CI after the build: the first screen (entry JS + CSS)
 * and every part loaded on demand stay under the limits in size-budget.json (gzip KB, what a phone downloads).
 *
 *   npm -w @raffia/web run size
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const dist = path.join(root, "dist");
const budget = JSON.parse(fs.readFileSync(path.join(root, "size-budget.json"), "utf8"));

if (!fs.existsSync(path.join(dist, "index.html"))) {
  console.error("✗ packages/web/dist belum ada — jalankan dulu: npm -w @raffia/web run build");
  process.exit(1);
}

const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
const entryJs = html.match(/<script[^>]+type="module"[^>]+src="\/?([^"]+\.js)"/)?.[1];
const entryCss = html.match(/<link[^>]+rel="stylesheet"[^>]+href="\/?([^"]+\.css)"/)?.[1];
if (!entryJs || !entryCss) {
  console.error("✗ entry JS/CSS tidak ditemukan di dist/index.html");
  process.exit(1);
}

const kb = (file) => gzipSync(fs.readFileSync(path.join(dist, file)), { level: 9 }).length / 1024;
const assets = fs.readdirSync(path.join(dist, "assets")).map((f) => `assets/${f}`);
const js = assets.filter((f) => f.endsWith(".js"));

const rows = [];
const check = (label, file, size, limit) => rows.push({ label, file, size, limit, ok: size <= limit });
check("Layar pertama (JS)", entryJs, kb(entryJs), budget.entryJs);
check("Layar pertama (CSS)", entryCss, kb(entryCss), budget.entryCss);
for (const f of js.filter((f) => f !== entryJs)) check("Dimuat saat perlu", f, kb(f), budget.chunkJs);
check("Total JS", `${js.length} file`, js.reduce((n, f) => n + kb(f), 0), budget.totalJs);

for (const r of rows) {
  console.log(`${r.ok ? "✓" : "✗"} ${r.label.padEnd(20)} ${r.size.toFixed(1).padStart(7)} KB / ${String(r.limit).padStart(3)} KB  ${r.file}`);
}
const over = rows.filter((r) => !r.ok);
if (over.length) {
  console.error(
    `\n✗ Ukuran UI melewati batas (${over.map((r) => r.file).join(", ")}).\n` +
      "  Pindahkan bagian yang jarang dipakai ke import() (dimuat saat perlu), atau naikkan batas di\n" +
      "  packages/web/size-budget.json kalau memang disengaja.\n" +
      "  UI size over the limit: lazy-load rarely used parts, or raise the limit in size-budget.json on purpose."
  );
  process.exit(1);
}
console.log("\n✓ Ukuran UI masih di bawah batas.");
