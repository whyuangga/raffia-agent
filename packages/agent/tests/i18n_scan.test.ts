/**
 * Guard against new untranslated server text: every Indonesian string literal in src/ must be
 * either written bilingually with pick()/L(), present in the English catalog (i18n_en.ts),
 * or explicitly listed below as model-only text (tool descriptions, prompts the user never sees).
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EN } from "../src/i18n_en.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

/** Words that only show up in Indonesian sentences (kept specific to avoid English false positives). */
const ID_WORDS =
  /\b(tidak|belum|sudah|gagal|wajib|dulu|bawaan|harus|tanpa|dengan|untuk|atau|ada|bisa|pakai|dipakai|kosong|baru|jalan|izin|ditolak|terlalu|lebih|pilih|dicopot|dibuat|dijalankan|terpasang|adalah|bukan|ditemukan|diisi|isi|lagi|sekali|ingatan|tugas|perintah|pengguna|aktifkan|nonaktif|dihapus|disimpan|dipotong|karakter|menjalankan|mengubah|menulis|lewat|berisi|catatan|peringatan|sumber|silakan|coba|pasang|copot|muat|perbarui|selesai|dijeda|berikutnya|terakhir|halaman|dibaca|cadangan|pencarian|hasil|batas|langkah)\b/i;

/** Calls whose string arguments are already bilingual. */
const BILINGUAL_CALLS = new Set(["pick", "L", "pickLang"]);
/** Calls whose arguments never reach the screen. */
const SILENT_CALLS = new Set(["log", "warn", "error", "info", "debug", "learn"]);

/**
 * Model-only or deliberately untranslated text: `file: substring`.
 * Tool descriptions / system prompts are read by the model, which answers in the user's language anyway.
 */
const ALLOW: Array<[string, string]> = [
  ["agent.ts", "Batas {} langkah tool untuk jawaban ini"],
  ["agent.ts", "Tulis jawaban akhir sekarang"],
  ["agent.ts", "(pengguna bisa meminta lanjut)"],
  ["agent.ts", "Berhenti: batas"], // the Indonesian half of an inline id/en ternary
  ["scheduler.ts", "Isi salah satu: `time`"],
  ["scheduler.ts", "Waktu = jam lokal PC pengguna"],
  ["ask.ts", "Pakai HANYA bila permintaan ambigu"], // ask_user tool description (model-only)
  ["ask.ts", "jangan untuk hal sepele"],
  ["ask.ts", "Tulis pertanyaan & pilihan"],
  ["tools.ts", "Halaman yang menolak bot"],
  ["tools.ts", "Pakai untuk info terbaru"],
  ["tools.ts", "lanjutkan dengan start_line/end_line"], // edit/read tool descriptions (model-only)
  ["tools.ts", "Tiap edit: old_text"],
  ["tools.ts", "new_text = penggantinya"],
  ["tools.ts", "Untuk menghapus teks, isi new_text kosong"],
  ["tools.ts", "Perubahan tampil sebagai diff"],
  ["tools.ts", "Isi content dengan isi file LENGKAP"],
  ["memory.ts", "Ingatan tentang pengguna"],
  ["memory.ts", "Simpan hanya fakta"],
  ["external_tools.ts", "Butuh izin"],
  ["llm.ts", "[Gambar dari hasil tool"],
  ["plugin_tools.ts", "gagal dimuat"], // Indonesian half of the STATE / STATE_EN label maps
  ["plugin_tools.ts", "Muat ulang"], // approval label, translated through "Muat ulang plugin {name}?"
  ["scheduler.ts", "tugas terjadwal \"{}\"?"], // per-action approval keys exist in the catalog
  ["server.ts", "Percakapan baru"], // NEW_CHAT_TITLES lists both languages
  ["skills.ts", "Pasang {} skill dari"], // approval reason, catalog has the joined sentence
  ["shells.ts", "Pilih shell terbaik"], // shell hints are translated by the web UI (tMaybe + en.ts)
  ["shells.ts", "bawaan Windows"],
  ["shells.ts", "bawaan macOS"],
  ["shells.ts", "paling minimal"],
  ["shells.ts", "lintas platform"],
  ["skills.ts", "(bawaan Raffia)"],
  ["skills.ts", "pilihkan skill untuk projek ini"], // trigger phrase inside the built-in skill-finder description
  ["web_search.ts", "initialize gagal"],
  ["config.ts", ""], // startup console hints
  ["mcp_catalog.ts", ""], // catalog texts all have an English sibling (descriptionEn / noteEn / labelEn, checked in mcp.test.ts); reasons are in the catalog
  ["mcp_tools.ts", "Server lokal menjalankan KODE"], // tool descriptions (model-only)
  ["mcp_tools.ts", "Server yang butuh login (OAuth)"],
  ["mcp_tools.ts", "belum tersambung"], // Indonesian half of the STATUS_ID / STATUS_EN maps
  ["mcp_tools.ts", "Tambah server MCP {} ({})?"], // approval reasons: catalog has the joined sentences
  ["mcp_tools.ts", "Tambah server MCP {}? Server lokal"],
  ["index.ts", ""],
  ["terminal_tool.ts", "Pakai untuk: perintah yang terus berjalan"], // terminal tool description (model-only)
  ["terminal_tool.ts", "atau membaca keluaran yang pengguna jalankan"],
  ["terminal_tool.ts", "action: list = daftar terminal"],
  ["terminal_tool.ts", "Kata sandi, kode OTP"],
  ["terminals.ts", "Raffia dibuka lagi · reopened"], // divider in the terminal output, both languages
  ["pc_control.ts", "list_apps = aplikasi yang sudah terpasang"], // pc tool description (model-only)
  ["pc_control.ts", "MENGENDALIKAN ISI APLIKASI: list_windows"], // pc tool description, tahap 3a part (model-only)
  ["pc_control.ts", "open_app = buka aplikasi"],
  ["pc_control.ts", "find_package = cari aplikasi"],
  ["pc_control.ts", "install_package = pasang satu aplikasi"],
  ["pc_control.ts", "Alur: kalau pengguna minta membuka aplikasi"],
  ["pc_control.ts", "Pakai alat ini untuk memasang/membuka aplikasi"],
];

interface Lit {
  text: string;
  line: number;
  calls: string[];
  prev: string;
}

/** Tiny lexer: yields string/template literals with the stack of enclosing call names. */
function literals(src: string): Lit[] {
  const out: Lit[] = [];
  const calls: string[] = [];
  let i = 0;
  const lineAt = (pos: number) => src.slice(0, pos).split("\n").length;
  const identBefore = (pos: number) => /([A-Za-z_$][\w$]*)\s*$/.exec(src.slice(Math.max(0, pos - 60), pos))?.[1] ?? "";
  const prevCode = (pos: number) => src.slice(Math.max(0, pos - 40), pos);

  const readQuoted = (q: string) => {
    const start = i;
    i++;
    let s = "";
    while (i < src.length && src[i] !== q) {
      if (src[i] === "\\") {
        s += src[i] + src[i + 1];
        i += 2;
        continue;
      }
      s += src[i++];
    }
    i++;
    out.push({ text: s, line: lineAt(start), calls: [...calls], prev: prevCode(start) });
  };

  const readTemplate = () => {
    const start = i;
    i++;
    let s = "";
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") {
        s += src[i] + src[i + 1];
        i += 2;
        continue;
      }
      if (src[i] === "$" && src[i + 1] === "{") {
        i += 2;
        s += "{}";
        code("}");
        i++;
        continue;
      }
      s += src[i++];
    }
    i++;
    out.push({ text: s, line: lineAt(start), calls: [...calls], prev: prevCode(start) });
  };

  const code = (until: string | null) => {
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (until && c === until && depth === 0) return;
      if (c === "/" && src[i + 1] === "/") {
        i = src.indexOf("\n", i);
        if (i < 0) i = src.length;
        continue;
      }
      if (c === "/" && src[i + 1] === "*") {
        i = src.indexOf("*/", i) + 2;
        continue;
      }
      if (c === '"' || c === "'") {
        readQuoted(c);
        continue;
      }
      if (c === "`") {
        readTemplate();
        continue;
      }
      if (c === "/" && /[=(,:!&|?{};\[]\s*$/.test(src.slice(Math.max(0, i - 20), i))) {
        // regex literal: skip to the closing slash
        i++;
        let inClass = false;
        while (i < src.length && (src[i] !== "/" || inClass)) {
          if (src[i] === "\\") i++;
          else if (src[i] === "[") inClass = true;
          else if (src[i] === "]") inClass = false;
          i++;
        }
        i++;
        continue;
      }
      if (c === "{") depth++;
      if (c === "}") depth--;
      if (c === "(") calls.push(identBefore(i));
      if (c === ")") calls.pop();
      i++;
    }
  };
  code(null);
  return out;
}

const norm = (s: string) =>
  s
    .replace(/\\n/g, "\n")
    .replace(/\\(["'`\\])/g, "$1")
    .replace(/\{\w*\}/g, "{}")
    .replace(/`[^`\n]*\{\}[^`\n]*`/g, "{}") // `npm ${sub}` is one {cmd} placeholder in the catalog
    .replace(/\{\}([ /]\{\})+/g, "{}")
    .replace(/\{\}\{\}/g, "{}")
    .replace(/SKILL\.md/g, "{}")
    .trim();
const catalog = Object.keys(EN).map(norm);
const inCatalog = (s: string): boolean =>
  catalog.includes(s) ||
  (s.endsWith("{}") && s.length > 2 && inCatalog(s.slice(0, -2).trim())) ||
  s.split("\n").every((l) => !l.trim() || l.trim() === "{}" || catalog.includes(l.trim())) ||
  (s.length >= 12 && catalog.some((k) => k.includes(s)));

describe("server text i18n scan", () => {
  it("every Indonesian literal in src/ is bilingual, in the catalog, or allowlisted", () => {
    const problems: string[] = [];
    for (const f of readdirSync(SRC)) {
      if (!f.endsWith(".ts") || f.startsWith("i18n")) continue;
      const allow = ALLOW.filter(([file]) => file === f).map(([, s]) => s);
      for (const lit of literals(readFileSync(path.join(SRC, f), "utf8"))) {
        if (!ID_WORDS.test(lit.text) || /^[\w./@-]+$/.test(lit.text)) continue;
        if (lit.calls.some((c) => BILINGUAL_CALLS.has(c) || SILENT_CALLS.has(c))) continue;
        if (/description\s*:\s*$/.test(lit.prev)) continue;
        if (allow.some((a) => lit.text.includes(a))) continue;
        const s = norm(lit.text);
        if (inCatalog(s)) continue;
        problems.push(`${f}:${lit.line}: ${s.slice(0, 120).replace(/\n/g, "⏎")}`);
      }
    }
    expect(problems, "Add these to i18n_en.ts, wrap them in pick(lang, id, en), or allowlist model-only text").toEqual([]);
  });
});
