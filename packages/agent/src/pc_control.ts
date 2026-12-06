/**
 * Kendali PC, tahap 2: find, install and open apps on Windows.
 *
 * - Installed apps come from the Start Menu (`Get-StartApps`: desktop programs and Store apps alike) and open
 *   through `shell:AppsFolder\<AppID>`, the same way a click in the Start Menu does.
 * - New apps come from winget (the Windows package manager, also the Microsoft Store catalog). Installing always
 *   shows the "Pasang VLC? Ya / Tidak" card unless the user turned that off for Full access.
 *
 * Off by default (Settings → Plugins → Kendali PC). Windows only for now; Linux follows later.
 * Every process is started without a shell (argument lists), so names and ids never become commands.
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { AccessMode, PcStatus, ToolOutcome, ToolResult, UiLang } from "@raffia/shared";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";
import { contextMode } from "./access.js";
import { getSettings, setPcSupportedProbe } from "./settings.js";
import { pick } from "./i18n.js";
import { killTree } from "./shells.js";

export const PC_TOOL = "pc";

export const PC_ACTIONS = ["list_apps", "open_app", "find_package", "install_package"] as const;
export type PcAction = (typeof PC_ACTIONS)[number];

export const pcToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: PC_TOOL,
      description:
        "Kendali PC (Windows): cari, pasang, dan buka aplikasi di PC pengguna. " +
        "list_apps = aplikasi yang sudah terpasang (dari Start Menu; opsi query untuk menyaring). " +
        "open_app = buka aplikasi: name (nama dari list_apps, boleh sebagian) atau app_id; atau uri \"ms-settings:…\" untuk halaman Pengaturan Windows (mis. ms-settings:bluetooth). " +
        "find_package = cari aplikasi yang bisa dipasang lewat winget (katalog winget + Microsoft Store): query → daftar nama, id, versi, sumber. " +
        "install_package = pasang satu aplikasi: id persis dari find_package (+ source). Pengguna melihat kartu \"Pasang …? Ya / Tidak\"; Windows bisa minta izin admin (UAC). " +
        "Alur: kalau pengguna minta membuka aplikasi, cek list_apps dulu; kalau belum ada, find_package lalu install_package (tanya pengguna dulu kalau hasilnya lebih dari satu yang cocok), lalu open_app. " +
        "Pakai alat ini untuk memasang/membuka aplikasi, bukan shell winget/start. Jangan memasang aplikasi yang tidak diminta pengguna.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...PC_ACTIONS], description: "Aksi" },
          query: { type: "string", description: "list_apps: saring nama · find_package: kata kunci (mis. \"vlc\", \"spotify\")" },
          name: { type: "string", description: "open_app: nama aplikasi · install_package: nama untuk kartu konfirmasi (opsional)" },
          app_id: { type: "string", description: "open_app: AppID dari list_apps (kalau nama kembar)" },
          uri: { type: "string", description: "open_app: halaman Pengaturan Windows, mis. ms-settings:display" },
          id: { type: "string", description: "install_package: id persis dari find_package, mis. VideoLAN.VLC" },
          source: { type: "string", enum: ["winget", "msstore"], description: "install_package: sumber dari find_package" },
        },
        required: ["action"],
      },
    },
  },
];

export const PC_TOOLS_CONCURRENCY_SAFE_ACTIONS = new Set<string>(["list_apps", "find_package"]);

// ---------- process runner (swappable for tests) ----------

export interface PcRun {
  /** Exit code as an unsigned 32-bit number (winget's 0x8A15… codes), null when killed */
  code: number | null;
  stdout: string;
  stderr: string;
  /** The program does not exist on this PC */
  missing?: boolean;
  timedOut?: boolean;
  aborted?: boolean;
}

export type PcRunner = (file: string, args: string[], opts: { timeoutMs: number; signal?: AbortSignal }) => Promise<PcRun>;

const MAX_CAPTURE = 400_000;

export const defaultRunner: PcRunner = (file, args, opts) =>
  new Promise((resolve) => {
    let out = "";
    let err = "";
    let child: ChildProcess;
    let timedOut = false;
    let aborted = false;
    try {
      child = spawn(file, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve({ code: null, stdout: "", stderr: "", missing: true });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, opts.timeoutMs);
    const onAbort = () => {
      aborted = true;
      killTree(child);
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (d: Buffer) => {
      if (out.length < MAX_CAPTURE) out += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (err.length < MAX_CAPTURE) err += d.toString("utf8");
    });
    let settled = false;
    const done = (r: PcRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(r);
    };
    child.on("error", (e: NodeJS.ErrnoException) => done({ code: null, stdout: out, stderr: err || e.message, missing: e.code === "ENOENT" }));
    child.on("close", (code) => done({ code: code === null ? null : code >>> 0, stdout: out, stderr: err, timedOut, aborted }));
  });

let runner: PcRunner = defaultRunner;
let platformOverride: NodeJS.Platform | null = null;

/** Tests: fake winget / PowerShell / explorer. */
export function setPcRunnerForTests(r: PcRunner | null): void {
  runner = r ?? defaultRunner;
  appsCache = null;
}

/** Tests: pretend to run on another OS. */
export function setPcPlatformForTests(p: NodeJS.Platform | null): void {
  platformOverride = p;
}

export function pcPlatform(): NodeJS.Platform {
  return platformOverride ?? process.platform;
}

/** Only Windows for now (Linux follows later). */
export function pcSupported(): boolean {
  return pcPlatform() === "win32";
}

// Settings → Plugins shows "Khusus Windows" instead of "Aktif" on other systems
setPcSupportedProbe(pcSupported);

/** The model sees the `pc` tool only when the user turned Kendali PC on, on a supported OS. */
export function pcToolEnabled(): boolean {
  return getSettings().pc.enabled && pcSupported();
}

// ---------- winget ----------

/** winget's own result codes (HRESULT 0x8A15xxxx). */
export const WINGET = {
  NO_APPLICATIONS_FOUND: 0x8a150014,
  NO_APPLICABLE_INSTALLER: 0x8a150010,
  INSTALLER_HASH_MISMATCH: 0x8a150011,
  UPDATE_NOT_APPLICABLE: 0x8a15002b,
  PACKAGE_ALREADY_INSTALLED: 0x8a150061,
} as const;

export interface WingetRow {
  name: string;
  id: string;
  version: string;
  source: string;
  /** Long names/ids are cut with "…" by winget */
  truncated: boolean;
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** Text after the last carriage return (winget redraws its spinner with \r). */
function cleanLines(out: string): string[] {
  return out
    .replace(ANSI, "")
    .split("\n")
    .map((l) => {
      const parts = l.split("\r").filter((p) => p.trim() !== "");
      return (parts[parts.length - 1] ?? "").replace(/\s+$/, "");
    });
}

/**
 * Parse winget's table output (search / list). Column headers are translated by Windows, so columns are found by
 * position: the header line sits right above the "-----" line; Name and Id are the first two columns, Version the
 * third and Source the last one (when there are at least four).
 */
export function parseWingetTable(out: string): WingetRow[] {
  const lines = cleanLines(out);
  const dash = lines.findIndex((l) => /^-{8,}\s*$/.test(l));
  if (dash < 1) return [];
  const header = lines[dash - 1]!;
  const starts: number[] = [];
  for (const m of header.matchAll(/\S+/g)) starts.push(m.index!);
  if (starts.length < 3) return [];
  // Column starts by character index: winget pads with spaces, so a row is cut at the same places.
  const cell = (row: string, i: number) => {
    const from = starts[i]!;
    const to = i + 1 < starts.length ? starts[i + 1]! : row.length;
    return row.slice(from, to).trim();
  };
  const rows: WingetRow[] = [];
  for (const line of lines.slice(dash + 1)) {
    if (!line.trim()) break;
    if (/^-{8,}/.test(line)) continue;
    // Widths drift when a name has wide characters: fall back to splitting on runs of 2+ spaces from the right.
    let name = cell(line, 0);
    let id = cell(line, 1);
    let version = cell(line, 2);
    let source = starts.length >= 4 ? cell(line, starts.length - 1) : "";
    if (!id || /\s/.test(id)) {
      const parts = line.trim().split(/\s{2,}|\s(?=\S+$)/);
      if (parts.length < 3) continue;
      name = parts[0]!;
      id = parts[1]!;
      version = parts[2]!;
      source = starts.length >= 4 && parts.length >= 4 ? parts[parts.length - 1]! : "";
    }
    if (!id) continue;
    rows.push({ name, id, version, source, truncated: name.endsWith("…") || id.endsWith("…") });
  }
  return rows;
}

const WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9._+\-]{0,127}$/;

/** A winget package id or a Microsoft Store product id (9NBLGGH4NNS1). */
export function validPackageId(id: string): boolean {
  return WINGET_ID.test(id) && !id.includes("..");
}

const COMMON = ["--accept-source-agreements", "--disable-interactivity"];

async function winget(args: string[], timeoutMs: number, signal?: AbortSignal): Promise<PcRun> {
  return runner("winget", [...args, ...COMMON], { timeoutMs, signal });
}

function wingetMissing(lang?: UiLang): string {
  return pick(
    lang,
    "winget (Windows Package Manager) belum ada di PC ini. Minta pengguna memasang \"App Installer\" dari Microsoft Store (ms-windows-store://pdp/?productid=9NBLGGH4NNS1), lalu coba lagi.",
    "winget (Windows Package Manager) is not on this PC. Ask the user to install \"App Installer\" from the Microsoft Store (ms-windows-store://pdp/?productid=9NBLGGH4NNS1), then try again."
  );
}

const hex = (code: number) => `0x${(code >>> 0).toString(16).toUpperCase()}`;

function tailText(r: PcRun, lines = 8): string {
  return cleanLines(`${r.stdout}\n${r.stderr}`)
    .filter((l) => l.trim() && !/^[\s\-\\|/█▒]+$/.test(l) && !/^\s*[█▒]/.test(l))
    .slice(-lines)
    .join("\n");
}

// ---------- Start Menu apps ----------

export interface StartApp {
  name: string;
  appId: string;
}

let appsCache: { at: number; apps: StartApp[] } | null = null;
const APPS_TTL = 60_000;

const PS_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];
const START_APPS_SCRIPT =
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress";

export function parseStartApps(json: string): StartApp[] {
  let data: unknown;
  try {
    data = JSON.parse(json.trim() || "[]");
  } catch {
    return [];
  }
  const list = Array.isArray(data) ? data : data && typeof data === "object" ? [data] : [];
  const out: StartApp[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    const r = x as { Name?: unknown; AppID?: unknown };
    if (typeof r.Name !== "string" || typeof r.AppID !== "string") continue;
    const name = r.Name.trim();
    const appId = r.AppID.trim();
    if (!name || !appId || seen.has(appId)) continue;
    seen.add(appId);
    out.push({ name, appId });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function startApps(signal?: AbortSignal, fresh = false): Promise<StartApp[] | { error: string }> {
  if (!fresh && appsCache && Date.now() - appsCache.at < APPS_TTL) return appsCache.apps;
  const r = await runner("powershell.exe", [...PS_ARGS, START_APPS_SCRIPT], { timeoutMs: 30_000, signal });
  if (r.missing) return { error: "powershell" };
  if (r.code !== 0) return { error: tailText(r, 4) || `exit ${r.code}` };
  const apps = parseStartApps(r.stdout);
  appsCache = { at: Date.now(), apps };
  return apps;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Best Start Menu matches for a name: exact, then starts-with, then contains (every word). */
export function matchApps(apps: StartApp[], query: string): StartApp[] {
  const q = norm(query);
  if (!q) return [];
  const exact = apps.filter((a) => norm(a.name) === q);
  if (exact.length) return exact;
  const starts = apps.filter((a) => norm(a.name).startsWith(q));
  if (starts.length) return starts;
  const words = q.split(" ");
  return apps.filter((a) => {
    const n = norm(a.name);
    return words.every((w) => n.includes(w));
  });
}

// ---------- the tool ----------

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const ended = (output: string, outcome: ToolOutcome): ToolResult => ({ output, outcome });

type Answer = "yes" | "no" | "expired" | "nobody";

/** Shows the Ya / Tidak card; "expired" when it was not answered in time. */
async function askYesNo(ctx: ToolContext, action: string, args: Record<string, unknown>, question: string): Promise<Answer> {
  if (!ctx.confirm) return "nobody";
  let expired = false;
  const ok = await ctx.confirm(PC_TOOL, action, args, question, { yesNo: true, onExpire: () => (expired = true) });
  return ok ? "yes" : expired ? "expired" : "no";
}

export async function pcTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  if (!getSettings().pc.enabled) {
    return { output: pick(lang, "Kendali PC sedang mati. Pengguna bisa menyalakannya di Pengaturan → Plugins → Kendali PC.", "PC control is off. The user can turn it on in Settings → Plugins → PC control.") };
  }
  if (!pcSupported()) {
    return { output: pick(lang, "Kendali PC baru tersedia untuk Windows. Linux menyusul.", "PC control is only available on Windows for now. Linux comes later.") };
  }
  const action = str(args.action);
  switch (action) {
    case "list_apps":
      return listApps(str(args.query), ctx);
    case "open_app":
      return openApp(args, ctx);
    case "find_package":
      return findPackage(str(args.query), ctx);
    case "install_package":
      return installPackage(args, ctx);
    default:
      return { output: pick(lang, `Aksi tidak dikenal: "${action}". Pilih salah satu: ${PC_ACTIONS.join(", ")}.`, `Unknown action: "${action}". Use one of: ${PC_ACTIONS.join(", ")}.`) };
  }
}

function appsError(e: { error: string }, lang?: UiLang): ToolResult {
  if (e.error === "powershell") return { output: pick(lang, "PowerShell tidak ditemukan, jadi daftar aplikasi tidak bisa dibaca.", "PowerShell was not found, so the app list can't be read.") };
  return { output: pick(lang, `Gagal membaca daftar aplikasi Start Menu: ${e.error}`, `Could not read the Start Menu app list: ${e.error}`) };
}

async function listApps(query: string, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  const apps = await startApps(ctx.signal);
  if (!Array.isArray(apps)) return appsError(apps, lang);
  const list = query ? matchApps(apps, query) : apps;
  if (!list.length) {
    return {
      output: query
        ? pick(lang, `Tidak ada aplikasi terpasang yang cocok dengan "${query}". Cari yang bisa dipasang dengan find_package.`, `No installed app matches "${query}". Look for one to install with find_package.`)
        : pick(lang, "Start Menu tidak berisi aplikasi.", "The Start Menu has no apps."),
    };
  }
  const max = 60;
  const lines = list.slice(0, max).map((a) => `- ${a.name}  [app_id: ${a.appId}]`);
  const more = list.length > max ? pick(lang, `\n…dan ${list.length - max} lagi (pakai query untuk menyaring).`, `\n…and ${list.length - max} more (use query to filter).`) : "";
  const head = query
    ? pick(lang, `${list.length} aplikasi terpasang cocok dengan "${query}":`, `${list.length} installed apps match "${query}":`)
    : pick(lang, `${list.length} aplikasi terpasang:`, `${list.length} installed apps:`);
  return { output: `${head}\n${lines.join("\n")}${more}` };
}

/** Read-only mode asks before opening anything; the other modes just open. */
async function approveOpen(label: string, args: Record<string, unknown>, ctx: ToolContext, mode: AccessMode): Promise<ToolResult | null> {
  if (mode !== "read-only") return null;
  const lang = ctx.lang;
  const answer = await askYesNo(ctx, "open_app", args, pick(lang, `Buka ${label}?`, `Open ${label}?`));
  if (answer === "yes") return null;
  if (answer === "nobody") return ended(pick(lang, `Membuka ${label} butuh persetujuan pengguna (mode Read-only).`, `Opening ${label} needs the user's approval (Read-only mode).`), "declined");
  if (answer === "expired") {
    return ended(
      pick(lang, `Pertanyaan "Buka ${label}?" tidak dijawab dalam 60 detik, jadi tidak dibuka. Tanya pengguna apakah masih mau membukanya.`, `"Open ${label}?" was not answered within 60 seconds, so it was not opened. Ask the user whether they still want it.`),
      "expired"
    );
  }
  return ended(pick(lang, `Pengguna tidak mengizinkan membuka ${label}.`, `The user did not allow opening ${label}.`), "declined");
}

const SETTINGS_URI = /^ms-settings:[A-Za-z0-9\-_.?=&]*$/;

async function openApp(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  const mode = contextMode(ctx);
  const uri = str(args.uri);
  if (uri) {
    if (!SETTINGS_URI.test(uri)) {
      return { output: pick(lang, `uri hanya boleh halaman Pengaturan Windows (ms-settings:…), bukan "${uri}".`, `uri may only be a Windows Settings page (ms-settings:…), not "${uri}".`) };
    }
    const label = pick(lang, `Pengaturan Windows (${uri})`, `Windows Settings (${uri})`);
    const refused = await approveOpen(label, args, ctx, mode);
    if (refused) return refused;
    await runner("explorer.exe", [uri], { timeoutMs: 15_000, signal: ctx.signal });
    return { output: pick(lang, `${label} dibuka.`, `${label} opened.`) };
  }
  const name = str(args.name);
  const appId = str(args.app_id);
  if (!name && !appId) return { output: pick(lang, "Isi name (nama aplikasi) atau app_id.", "Give name (the app name) or app_id.") };
  let apps = await startApps(ctx.signal);
  if (!Array.isArray(apps)) return appsError(apps, lang);
  let found = appId ? apps.filter((a) => a.appId.toLowerCase() === appId.toLowerCase()) : matchApps(apps, name);
  if (!found.length) {
    // Just installed? The Start Menu list is cached for a minute.
    apps = await startApps(ctx.signal, true);
    if (!Array.isArray(apps)) return appsError(apps, lang);
    found = appId ? apps.filter((a) => a.appId.toLowerCase() === appId.toLowerCase()) : matchApps(apps, name);
  }
  if (!found.length) {
    return {
      outcome: "failed",
      output: pick(
        lang,
        `Aplikasi "${name || appId}" tidak ada di Start Menu. Kalau belum terpasang, cari dengan find_package lalu pasang dengan install_package.`,
        `"${name || appId}" is not in the Start Menu. If it isn't installed, look it up with find_package and install it with install_package.`
      ),
    };
  }
  if (found.length > 1 && !appId) {
    const lines = found.slice(0, 10).map((a) => `- ${a.name}  [app_id: ${a.appId}]`);
    return {
      output: pick(lang, `Ada ${found.length} aplikasi yang cocok dengan "${name}". Pilih satu lalu panggil lagi dengan app_id:\n`, `${found.length} apps match "${name}". Pick one and call again with app_id:\n`) + lines.join("\n"),
    };
  }
  const app = found[0]!;
  const refused = await approveOpen(app.name, args, ctx, mode);
  if (refused) return refused;
  // explorer.exe returns exit code 1 even when it worked, so the code is not checked.
  const r = await runner("explorer.exe", [`shell:AppsFolder\\${app.appId}`], { timeoutMs: 15_000, signal: ctx.signal });
  if (r.missing) return ended(pick(lang, "explorer.exe tidak ditemukan, aplikasi tidak bisa dibuka.", "explorer.exe was not found, so the app can't be opened."), "failed");
  return { output: pick(lang, `${app.name} dibuka.`, `${app.name} opened.`) };
}

function rowsText(rows: WingetRow[], lang?: UiLang): string {
  return rows
    .map((r) => {
      const cut = r.truncated ? pick(lang, " (nama terpotong: cari lebih spesifik sebelum memasang)", " (cut off: search more precisely before installing)") : "";
      return `- ${r.name} · id: ${r.id} · ${pick(lang, "versi", "version")} ${r.version || "?"}${r.source ? ` · source: ${r.source}` : ""}${cut}`;
    })
    .join("\n");
}

async function findPackage(query: string, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  if (!query) return { output: pick(lang, "Isi query, mis. \"vlc\".", "Give a query, e.g. \"vlc\".") };
  const r = await winget(["search", "--query", query, "--count", "15"], 90_000, ctx.signal);
  if (r.missing) return { output: wingetMissing(lang) };
  if (r.aborted) return { output: pick(lang, "Dibatalkan.", "Cancelled.") };
  if (r.timedOut) return { output: pick(lang, "winget terlalu lama menjawab. Periksa koneksi internet, lalu coba lagi.", "winget took too long to answer. Check the internet connection and try again.") };
  const rows = parseWingetTable(r.stdout);
  if (!rows.length) {
    if (r.code === WINGET.NO_APPLICATIONS_FOUND || r.code === 0) {
      return { output: pick(lang, `Tidak ada aplikasi yang cocok dengan "${query}" di winget. Coba kata kunci lain (mis. nama resmi dalam bahasa Inggris).`, `No app matches "${query}" in winget. Try another keyword (e.g. the official English name).`) };
    }
    return { output: pick(lang, `Pencarian winget gagal (kode ${hex(r.code ?? 0)}).\n${tailText(r)}`, `The winget search failed (code ${hex(r.code ?? 0)}).\n${tailText(r)}`) };
  }
  return {
    output:
      pick(lang, `${rows.length} hasil winget untuk "${query}":\n`, `${rows.length} winget results for "${query}":\n`) +
      rowsText(rows, lang) +
      pick(
        lang,
        "\nPasang dengan install_package id=<id> source=<source>. Kalau ada beberapa yang mirip, tanya pengguna dulu yang mana.",
        "\nInstall with install_package id=<id> source=<source>. If several look alike, ask the user which one first."
      ),
  };
}

async function installPackage(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  const id = str(args.id);
  const source = str(args.source);
  if (!id) return { outcome: "failed", output: pick(lang, "Isi id persis dari find_package, mis. VideoLAN.VLC.", "Give the exact id from find_package, e.g. VideoLAN.VLC.") };
  if (id.endsWith("…")) return { outcome: "failed", output: pick(lang, "Id ini terpotong. Cari lagi dengan find_package memakai kata kunci yang lebih spesifik.", "This id is cut off. Search again with find_package using a more specific keyword.") };
  if (!validPackageId(id)) return { outcome: "failed", output: pick(lang, `Id paket tidak valid: "${id}".`, `Invalid package id: "${id}".`) };
  if (source && source !== "winget" && source !== "msstore") return { outcome: "failed", output: pick(lang, `source harus winget atau msstore, bukan "${source}".`, `source must be winget or msstore, not "${source}".`) };
  const src = source ? ["--source", source] : [];

  // 1) Look the package up by its exact id: real name, version and source for the card.
  const found = await winget(["search", "--id", id, "--exact", ...src], 90_000, ctx.signal);
  if (found.missing) return { outcome: "failed", output: wingetMissing(lang) };
  if (found.aborted) return { outcome: "failed", output: pick(lang, "Dibatalkan.", "Cancelled.") };
  if (found.timedOut) return { outcome: "failed", output: pick(lang, "winget terlalu lama menjawab. Periksa koneksi internet, lalu coba lagi.", "winget took too long to answer. Check the internet connection and try again.") };
  const pkg = parseWingetTable(found.stdout).find((r) => r.id.toLowerCase() === id.toLowerCase());
  if (!pkg) return { outcome: "failed", output: pick(lang, `Paket dengan id "${id}" tidak ditemukan di winget. Cari dulu dengan find_package.`, `No package with id "${id}" in winget. Look it up with find_package first.`) };
  const label = !pkg.truncated && pkg.name ? pkg.name : str(args.name) || pkg.name.replace(/…$/, "") || id;
  const pkgSource = pkg.source || source;

  // 2) Already installed? Then there is nothing to ask.
  const installed = await winget(["list", "--id", pkg.id, "--exact"], 60_000, ctx.signal);
  const have = parseWingetTable(installed.stdout).find((r) => r.id.toLowerCase() === pkg.id.toLowerCase());
  if (have) {
    return {
      outcome: "unchanged",
      output: pick(
        lang,
        `${label} sudah terpasang (versi ${have.version || "?"}). Buka dengan open_app name="${label}".`,
        `${label} is already installed (version ${have.version || "?"}). Open it with open_app name="${label}".`
      ),
    };
  }

  // 3) "Pasang VLC? Ya / Tidak"
  const mode = contextMode(ctx);
  const mustAsk = getSettings().pc.askInstall || mode !== "danger-full-access";
  if (mustAsk) {
    const from = pkgSource === "msstore" ? "Microsoft Store" : "winget";
    const reason = pick(
      lang,
      `Pasang ${label}${pkg.version ? ` versi ${pkg.version}` : ""} dari ${from}?`,
      `Install ${label}${pkg.version ? ` version ${pkg.version}` : ""} from ${from}?`
    );
    const answer = await askYesNo(ctx, "install_package", { id: pkg.id, name: label, version: pkg.version, source: pkgSource }, reason);
    if (answer === "nobody") {
      return ended(pick(lang, `Memasang ${label} butuh persetujuan pengguna, tapi tidak ada yang bisa ditanya sekarang.`, `Installing ${label} needs the user's approval, but nobody can be asked right now.`), "declined");
    }
    if (answer === "expired") {
      return ended(
        pick(
          lang,
          `Pertanyaan "Pasang ${label}?" tidak dijawab dalam 60 detik, jadi ${label} tidak dipasang. Tanya pengguna apakah masih mau memasangnya.`,
          `"Install ${label}?" was not answered within 60 seconds, so ${label} was not installed. Ask the user whether they still want it.`
        ),
        "expired"
      );
    }
    if (answer === "no") return ended(pick(lang, `Pengguna memilih tidak memasang ${label}.`, `The user chose not to install ${label}.`), "declined");
  }

  // 4) Install (silent; Windows may still show its admin prompt).
  const r = await winget(
    ["install", "--id", pkg.id, "--exact", ...(pkgSource ? ["--source", pkgSource] : []), "--silent", "--accept-package-agreements"],
    20 * 60_000,
    ctx.signal
  );
  if (r.missing) return { outcome: "failed", output: wingetMissing(lang) };
  if (r.aborted) return { outcome: "failed", output: pick(lang, `Pemasangan ${label} dihentikan.`, `Installing ${label} was stopped.`) };
  if (r.timedOut) return { outcome: "failed", output: pick(lang, `Pemasangan ${label} lebih dari 20 menit dan dihentikan.`, `Installing ${label} took over 20 minutes and was stopped.`) };
  appsCache = null;
  if (r.code === 0) {
    return { output: pick(lang, `${label} berhasil dipasang. Buka dengan open_app name="${label}".`, `${label} was installed. Open it with open_app name="${label}".`) };
  }
  if (r.code === WINGET.PACKAGE_ALREADY_INSTALLED || r.code === WINGET.UPDATE_NOT_APPLICABLE) {
    return { outcome: "unchanged", output: pick(lang, `${label} sudah terpasang. Buka dengan open_app name="${label}".`, `${label} is already installed. Open it with open_app name="${label}".`) };
  }
  if (r.code === WINGET.NO_APPLICATIONS_FOUND) {
    return { outcome: "failed", output: pick(lang, `winget tidak menemukan ${pkg.id}. Cari lagi dengan find_package.`, `winget could not find ${pkg.id}. Search again with find_package.`) };
  }
  if (r.code === WINGET.NO_APPLICABLE_INSTALLER) {
    return { outcome: "failed", output: pick(lang, `${label} tidak punya penginstal yang cocok untuk PC ini (mis. beda arsitektur atau versi Windows).`, `${label} has no installer that fits this PC (e.g. a different architecture or Windows version).`) };
  }
  if (r.code === WINGET.INSTALLER_HASH_MISMATCH) {
    return { outcome: "failed", output: pick(lang, `File penginstal ${label} tidak cocok dengan yang tercatat di winget, jadi tidak dipasang demi keamanan. Coba lagi nanti.`, `The ${label} installer does not match what winget expects, so it was not installed for safety. Try again later.`) };
  }
  return {
    outcome: "failed",
    output: pick(
      lang,
      `Pemasangan ${label} gagal (kode ${hex(r.code ?? 0)}). Mungkin izin admin (UAC) ditolak atau penginstalnya gagal.\n${tailText(r)}`,
      `Installing ${label} failed (code ${hex(r.code ?? 0)}). The admin prompt (UAC) may have been declined or the installer failed.\n${tailText(r)}`
    ),
  };
}

// ---------- status for Settings ----------

export async function pcStatus(): Promise<PcStatus> {
  const platform = pcPlatform();
  if (!pcSupported()) return { platform, supported: false, winget: false };
  const r = await runner("winget", ["--version"], { timeoutMs: 15_000 });
  const version = r.code === 0 ? r.stdout.trim().split(/\s+/)[0] : undefined;
  return { platform, supported: true, winget: r.code === 0, ...(version ? { wingetVersion: version } : {}) };
}
