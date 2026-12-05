/**
 * @raffia/dsh-browser — Raffia's browser tool as a DeepSeek Harness (Cordis) plugin.
 *
 * Lets the agent drive *your* desktop Chrome / Edge / Brave / Helium over CDP. Because that
 * browser carries your logged-in sessions, risky actions (launch, open_url, navigate, click, type,
 * fill_form, press, drag, back, forward, reload, close_tab, download, upload, dialog OK) are gated through the standard DSH
 * `tools/pre-execute` hook with `{ kind: 'ask' }`: DSH shows its approval UI, Raffia
 * shows its "Butuh izin" card (with "Selalu izinkan di <situs>"). Sites the user trusts skip the
 * question. Read-only actions (status, list_tabs, snapshot, get_text, screenshot, scroll, wait,
 * downloads, handoff, extract_table, hover, recipe) run without asking.
 *
 * The tool definition is the plain object `defineTool()` produces (JSON Schema
 * parameters + output.render + execute), so no dsh-tools runtime import is needed.
 */
import {
  ACTIONS,
  BrowserController,
  isRiskyCall,
  normalizeConfig,
  type BrowserArgs,
  type BrowserConfig,
  type BrowserResult,
  type ConnectFn,
  type AskFn,
} from "./controller.js";
import { blockedBy } from "./safety.js";

export { BrowserController, normalizeConfig, isRiskyAction, isRiskyCall, siteName, ACTIONS, DIALOG_POLICIES } from "./controller.js";
export { tablesIn, toCsv, tableRows, describeTable, previewTable, type TableCandidate } from "./table.js";
export { writeXlsx, cellNumber, columnName, crc32 } from "./xlsx.js";
export { dismissCookieBanner, readMainText, drawMarks, clearMarks } from "./pagetools.js";
export { splitParts } from "./textparts.js";
export { collectSnapshot, formatSnapshot } from "./snapshot.js";
export type { BrowserConfig, BrowserResult, BrowserArgs, ConnectFn, AskFn, FormField } from "./controller.js";
export { findBrowser, launchBrowser, probeCdp, KEEP_ACTIVE_FLAGS } from "./launcher.js";
export { BROWSER_KINDS, BROWSER_LABEL, candidatesFor, kindOfExecutable, profileDirFor, type BrowserKind } from "./browsers.js";
export { DEFAULT_BLOCKED_HOSTS, blockedBy, hostOf, maskCards, secretFieldReason } from "./safety.js";
export { folderSetting, nameFromDisposition, resolveUploads, safeFileName, uniquePath } from "./files.js";

export const name = "raffia-browser";
export const inject = ["tools"];

/** Config schema in Standard Schema form (what Cordis 4 validates against): fills defaults. */
export const Config = {
  "~standard": {
    version: 1 as const,
    vendor: "raffia",
    validate: (input: unknown) => ({ value: normalizeConfig(input) }),
  },
} as const;

export const TOOL_NAME = "browser";

export const DESCRIPTION =
  "Kendalikan browser desktop milik pengguna (Chrome/Edge/Brave/Helium) via CDP — sesi login pengguna ikut terpakai. " +
  "Alur yang disarankan: snapshot → lihat daftar elemen bernomor → click/type/fill_form/press dengan ref=<nomor>. " +
  "Hasil aksi yang mengubah halaman sudah memuat snapshot baru (\"Halaman sekarang\") — pakai nomor ref dari situ, tidak perlu snapshot lagi. " +
  "Read-only tanpa izin: status, list_tabs, snapshot (elemen interaktif bernomor), " +
  "get_text (opsi selector/ref, include_links; teks panjang dibagi per bagian — lanjutkan dengan part=2, 3 …), " +
  "screenshot (opsi full_page; model vision ikut melihat gambarnya; marks=true = mode vision: kotak bernomor sesuai ref + garis koordinat tiap 100 px, " +
  "untuk halaman yang susah dibaca lewat snapshot — lalu click ref=<nomor>, atau click x=<x> y=<y> untuk canvas/peta/gambar), " +
  "scroll (direction down/up/top/bottom, atau ref), " +
  "hover (arahkan kursor ke ref/selector atau x,y untuk membuka menu yang muncul saat kursor di atasnya — tanda \"(menu)\" di snapshot), " +
  "recipe (daftar langkah browser yang berhasil, untuk disimpan sebagai skill/resep kalau pengguna minta \"simpan sebagai resep\"), " +
  "wait (tunggu text muncul / text_gone hilang / ref atau selector terlihat, timeout_s; atau seconds saja), downloads (daftar unduhan; wait=true menunggu selesai), " +
  "handoff (serahkan browser ke pengguna sebentar: login, password, captcha, kode OTP/verifikasi; isi reason; agent menunggu sampai pengguna klik Lanjutkan), " +
  "extract_table (simpan tabel / daftar berulang di halaman jadi file Excel .xlsx atau format=csv di folder kerja/downloads; tanpa ref = daftar tabel, lalu pilih table=<nomor>; opsi filename). " +
  "Butuh izin pengguna: launch (buka browser kalau belum jalan), open_url (memakai tab kerja agent; new_tab=true untuk tab baru), navigate, click, " +
  "type (isi input / pilih opsi dropdown; opsi submit=Enter), " +
  "fill_form (isi banyak kolom sekaligus: fields=[{ref, value}] — teks, opsi dropdown, atau true/false untuk centang; opsi submit=Enter di kolom terakhir), " +
  "click juga bisa double=true (klik dua kali) dan button=\"right\" (klik kanan / menu konteks), " +
  "drag (seret ref/selector atau x,y ke to_ref/to_selector atau to_x,to_y; tanda \"(bisa diseret)\" dan \"(tempat taruh)\" di snapshot), " +
  "back / forward (riwayat tab), reload (muat ulang), press (tombol keyboard), close_tab, " +
  "download (simpan file ke folder kerja/downloads: ref/selector gambar, link, atau tombol unduh, atau url; opsi filename), " +
  "upload (files = path file di folder kerja, maks 10; ref tombol unggah atau tanpa ref untuk kolom file di halaman), " +
  "dialog (jawab pop-up konfirmasi / isian / \"Yakin mau keluar?\": accept=true OK, accept=false Batal, text untuk isian; selama pop-up terbuka halaman membeku dan aksi lain ditolak). " +
  "Snapshot juga membaca isi kotak di dalam halaman (iframe) dan elemen yang bisa diklik walau bukan tombol asli (tanda \"(bisa diklik)\"). " +
  "Banner cookie ditutup otomatis; pop-up pemberitahuan biasa di-OK otomatis — semuanya dilaporkan di hasil aksi. " +
  "File yang diunduh lewat klik biasa juga otomatis masuk folder kerja/downloads. " +
  "Aturan: password dan kode OTP/verifikasi SELALU diisi pengguna lewat handoff — jangan mengetiknya dan jangan membuka Gmail/SMS/authenticator untuk mengambil kode. " +
  "Situs di daftar terlarang (mis. internet banking) tidak boleh dibuka. Nomor kartu tampil sebagai ••••. " +
  "Tab yang kamu buka dirapikan otomatis setelah kamu selesai menjawab (tab terakhir tetap terbuka); tab milik pengguna tidak pernah ditutup otomatis. " +
  "Parameter tab = indeks dari list_tabs; tanpa tab dipakai tab terakhir yang kamu pakai/yang sedang tampil. " +
  'Tanpa ref boleh pakai selector Playwright: CSS, text=Masuk, atau role=button[name="Kirim"].';

export const PARAMETERS = {
  type: "object",
  properties: {
    action: { type: "string", enum: [...ACTIONS], description: "Aksi browser" },
    url: { type: "string", description: "URL untuk open_url / navigate / launch (domain saja boleh), atau file untuk download" },
    tab: { type: "integer", minimum: 0, description: "Indeks tab dari list_tabs" },
    ref: { type: "integer", minimum: 1, description: "Nomor elemen dari snapshot terakhir (untuk click / type / press / scroll / get_text / hover / drag)" },
    selector: {
      type: "string",
      description: 'Elemen untuk click / type / press / get_text: CSS, text=…, atau role=button[name="…"]',
    },
    text: { type: "string", description: "type: teks yang diketik · wait: tunggu sampai teks ini muncul" },
    submit: { type: "boolean", description: "type / fill_form: tekan Enter setelah mengisi" },
    fields: {
      type: "array",
      maxItems: 40,
      description: "fill_form: kolom yang diisi sekaligus",
      items: {
        type: "object",
        properties: {
          ref: { type: "integer", minimum: 1, description: "Nomor kolom dari snapshot" },
          selector: { type: "string", description: "Atau selector kolomnya" },
          value: { type: ["string", "boolean", "number"], description: "Teks, opsi dropdown, atau true/false untuk kotak centang" },
        },
        required: ["value"],
      },
    },
    double: { type: "boolean", description: "click: klik dua kali" },
    button: { type: "string", enum: ["left", "right"], description: "click: right = klik kanan (menu konteks)" },
    x: { type: "number", minimum: 0, description: "click / hover / drag tanpa ref: titik x (piksel dari kiri layar, lihat screenshot marks=true)" },
    y: { type: "number", minimum: 0, description: "click / hover / drag tanpa ref: titik y (piksel dari atas layar)" },
    to_ref: { type: "integer", minimum: 1, description: "drag: nomor elemen tujuan" },
    to_selector: { type: "string", description: "drag: selector tujuan" },
    to_x: { type: "number", minimum: 0, description: "drag: titik tujuan x" },
    to_y: { type: "number", minimum: 0, description: "drag: titik tujuan y" },
    part: { type: "integer", minimum: 1, description: "get_text: bagian ke berapa dari teks panjang (default 1)" },
    marks: { type: "boolean", description: "screenshot: mode vision — kotak bernomor (= ref) dan garis koordinat" },
    with_snapshot: { type: "boolean", description: "false = jangan sertakan snapshot otomatis di hasil aksi ini" },
    key: { type: "string", description: 'press: mis. "Enter", "Escape", "PageDown", "Control+L"' },
    full_page: { type: "boolean", description: "screenshot: seluruh halaman, bukan hanya layar" },
    direction: { type: "string", enum: ["down", "up", "top", "bottom"], description: "scroll: arah (default down)" },
    include_links: { type: "boolean", description: "get_text: sertakan daftar link (teks → URL)" },
    new_tab: { type: "boolean", description: "open_url: buka di tab baru, bukan tab kerja agent" },
    text_gone: { type: "string", description: "wait: tunggu sampai teks ini hilang (mis. \"Memuat…\")" },
    seconds: { type: "number", minimum: 0.5, maximum: 60, description: "wait: jeda biasa (detik) kalau tidak ada yang ditunggu" },
    timeout_s: { type: "integer", minimum: 1, maximum: 600, description: "wait / downloads: batas tunggu dalam detik" },
    files: {
      type: "array",
      items: { type: "string" },
      maxItems: 10,
      description: "upload: path file di folder kerja (relatif atau absolut)",
    },
    filename: { type: "string", description: "download: nama file untuk disimpan" },
    wait: { type: "boolean", description: "downloads: tunggu unduhan yang sedang berjalan selesai" },
    reason: { type: "string", description: "handoff: apa yang perlu pengguna lakukan (mis. \"login ke Tokopedia\", \"isi kode OTP\")" },
    accept: { type: "boolean", description: "dialog: true = OK / Ya / Keluar, false = Batal" },
    format: { type: "string", enum: ["xlsx", "csv"], description: "extract_table: xlsx (default, rapi di Excel) atau csv" },
    table: { type: "integer", minimum: 1, description: "extract_table: nomor tabel dari daftar tabel di halaman" },
  },
  required: ["action"],
} as const;

const RISK_TEXT: Record<string, { id: string; en: string }> = {
  launch: { id: "membuka browser di komputer kamu", en: "open a browser window on your computer" },
  open_url: { id: "membuka tab baru", en: "open a new tab" },
  navigate: { id: "berpindah halaman", en: "navigate the tab" },
  click: { id: "mengklik elemen", en: "click an element" },
  type: { id: "mengetik ke halaman", en: "type into the page" },
  press: { id: "menekan tombol keyboard", en: "press a key" },
  close_tab: { id: "menutup tab", en: "close a tab" },
  download: { id: "menyimpan file ke folder kerja", en: "save a file into the work folder" },
  upload: { id: "mengunggah file dari folder kerja", en: "upload files from the work folder" },
  dialog: { id: "menjawab OK pada pop-up", en: "answer OK to a pop-up" },
  extract_table: { id: "menyimpan tabel jadi file di folder kerja", en: "save a table as a file in the work folder" },
  fill_form: { id: "mengisi formulir", en: "fill in a form" },
  drag: { id: "menyeret elemen", en: "drag an element" },
  back: { id: "kembali ke halaman sebelumnya", en: "go back a page" },
  forward: { id: "maju ke halaman berikutnya", en: "go forward a page" },
  reload: { id: "memuat ulang halaman", en: "reload the page" },
};

function uploadNames(files: unknown): string {
  const list = (Array.isArray(files) ? files : [files]).filter((f): f is string => typeof f === "string" && Boolean(f.trim()));
  const names = list.map((f) => f.split(/[\\/]/).pop() ?? f);
  return names.length ? `file ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3}` : ""}` : "";
}

const cut = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ");
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** fill_form in the approval card: which field gets which value */
function formSummary(fields: unknown, describeRef?: (ref: unknown) => string | undefined): string {
  const list = (Array.isArray(fields) ? fields : []).filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === "object");
  if (!list.length) return "";
  const one = (f: Record<string, unknown>) => {
    const has = f.ref !== undefined && f.ref !== "";
    const label = has ? (describeRef?.(f.ref) ?? `ref ${f.ref}`) : f.selector ? `"${cut(f.selector, 30)}"` : "?";
    return `${label} = "${cut(f.value, 30)}"`;
  };
  return `${list.length} kolom: ${list.slice(0, 6).map(one).join(", ")}${list.length > 6 ? ` +${list.length - 6}` : ""}`;
}

function dragTarget(args: BrowserArgs, describeRef?: (ref: unknown) => string | undefined): string {
  if (args.to_ref !== undefined && args.to_ref !== "") {
    const l = describeRef?.(args.to_ref);
    return `→ ${l ? `${l} [ref ${args.to_ref}]` : `ref ${args.to_ref}`}`;
  }
  if (args.to_selector) return `→ "${cut(args.to_selector, 40)}"`;
  if (args.to_x !== undefined && args.to_y !== undefined) return `→ titik (${args.to_x}, ${args.to_y})`;
  return "";
}

function summarize(args: BrowserArgs, describeRef?: (ref: unknown) => string | undefined): string {
  const refLabel = args.ref !== undefined && args.ref !== "" ? describeRef?.(args.ref) : undefined;
  const bits = [
    args.url,
    args.ref !== undefined && args.ref !== "" && (refLabel ? `${refLabel} [ref ${args.ref}]` : `ref ${args.ref}`),
    args.selector && `"${args.selector}"`,
    args.text !== undefined && args.action === "type" && `teks "${String(args.text).slice(0, 60)}${String(args.text).length > 60 ? "…" : ""}"`,
    args.key,
    args.action === "upload" && uploadNames(args.files),
    args.action === "download" && args.filename && `→ ${args.filename}`,
    args.action === "dialog" && args.text !== undefined && `jawaban "${String(args.text).slice(0, 60)}"`,
    args.action === "fill_form" && formSummary(args.fields, describeRef),
    args.action === "click" && args.double && "klik dua kali",
    args.action === "click" && args.button === "right" && "klik kanan",
    (args.action === "click" || args.action === "drag") && args.x !== undefined && args.y !== undefined && `titik (${args.x}, ${args.y})`,
    args.action === "drag" && dragTarget(args, describeRef),
    args.action === "fill_form" && args.submit && "lalu Enter",
    args.tab !== undefined && `tab ${args.tab}`,
  ];
  return bits.filter(Boolean).join(" · ");
}

/** What the host tells about the agent run (Raffia adds workspaceDir / ask / lang / turnId). */
interface HostAgent {
  id?: string;
  workspaceDir?: unknown;
  ask?: AskFn;
  lang?: unknown;
  turnId?: unknown;
  /** Raffia: the chat's access mode ("read-only" keeps asking even on trusted sites) */
  mode?: unknown;
}

/** The ToolDefinition object, as `defineTool()` would build it. */
export function createBrowserTool(controller: BrowserController) {
  return {
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: PARAMETERS as unknown as Record<string, unknown>,
    timeoutMs: 120_000,
    output: {
      schema: { type: "object" },
      render(_args: unknown, value: unknown) {
        const v = value as BrowserResult | undefined;
        const blocks: Record<string, unknown>[] = [{ type: "text", text: v?.text ?? JSON.stringify(value) }];
        if (typeof v?.image === "string" && v.image) {
          blocks.push({ type: "image", data: v.image, mimeType: typeof v.imageMime === "string" ? v.imageMime : "image/jpeg" });
        }
        // Raffia extension: the live picture for the right panel (never sent to the model)
        if (typeof v?.view === "string" && v.view) {
          blocks.push({ type: "raffia_view", data: v.view, mimeType: "image/jpeg", caption: v.viewCaption ?? "", url: v.viewUrl ?? "" });
        }
        return blocks;
      },
    },
    async execute(args: unknown, exec?: { signal?: AbortSignal; agent?: HostAgent }): Promise<BrowserResult> {
      const a = exec?.agent;
      return controller.run((args ?? {}) as BrowserArgs, {
        signal: exec?.signal,
        // Inline image bytes only for hosts that understand them (Raffia); DSH uses attachment refs instead.
        withImage: a?.id === "raffia",
        workspaceDir: typeof a?.workspaceDir === "string" ? a.workspaceDir : undefined,
        ask: typeof a?.ask === "function" ? a.ask : undefined,
        lang: typeof a?.lang === "string" ? a.lang : undefined,
        turnId: typeof a?.turnId === "string" ? a.turnId : undefined,
        live: a?.id === "raffia",
      });
    },
    /** Raffia host: the reply ended → close the tabs the agent opened (the last one stays). */
    onTurnEnd: (turnId: string) => controller.endTurn(turnId),
    // Pure reads may overlap; snapshot/scroll/screenshot/wait touch page state (refs, scroll, focus) and stay serial.
    isConcurrencySafe: (args: unknown) =>
      ["status", "list_tabs", "get_text", "recipe"].includes(String((args as BrowserArgs | undefined)?.action ?? "")) &&
      (args as BrowserArgs).ref === undefined,
  };
}

/** Minimal slice of the Cordis context this plugin uses. */
interface PluginContext {
  tools: { register(def: unknown): unknown };
  effect?(fn: () => () => unknown): unknown;
  on?(name: string, listener: (...args: any[]) => unknown): unknown;
}

interface PreExecuteExec {
  name: string;
  arguments?: unknown;
  agent?: HostAgent;
}

/** What the gate may ask the controller (all optional, so the gate also works on its own). */
export interface GateHooks {
  /** Short label of a ref from the last snapshot */
  describeRef?: (ref: unknown) => string | undefined;
  /** The site the action happens on */
  siteFor?: (args: BrowserArgs) => string | null;
  /** Remember a trusted site in memory */
  trust?: (site: string) => void;
  /** The pop-up waiting for an answer */
  dialogInfo?: () => { type: string; message: string } | undefined;
}

type PreToolDecision =
  | { kind: "allow" }
  | { kind: "deny"; reason: string }
  | {
      kind: "ask";
      reason?: string;
      displayReason?: { en: string; [locale: string]: string };
      /**
       * Raffia extension: offer "Selalu izinkan di <site>". When the user picks it the host calls apply() and
       * saves `value` into the plugin config list `configKey`, so later actions on that site run without asking.
       */
      remember?: { site: string; configKey: string; value: string; label: { en: string; [locale: string]: string }; apply: () => void };
    };

/** Approval gate: ask for risky actions (not on trusted sites), deny them in read-only mode, allow the rest. */
export function preExecuteGate(config: BrowserConfig, hooksOrDescribe?: GateHooks | ((ref: unknown) => string | undefined)) {
  const hooks: GateHooks = typeof hooksOrDescribe === "function" ? { describeRef: hooksOrDescribe } : (hooksOrDescribe ?? {});
  return async (exec: PreExecuteExec, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> => {
    if (exec?.name !== TOOL_NAME) return next();
    const args = (exec.arguments ?? {}) as BrowserArgs;
    const action = String(args.action ?? "");
    // Saving a table writes into the work folder: Raffia's Read-only access mode asks first
    const writesInReadOnly = action === "extract_table" && exec.agent?.mode === "read-only";
    if (!isRiskyCall(args) && !writesInReadOnly) return next();
    if (config.readOnly && !writesInReadOnly) return { kind: "deny", reason: `Plugin browser dalam mode read-only; aksi "${action}" dimatikan.` };
    const site = hooks.siteFor?.(args) ?? null;
    // "Selalu izinkan di …": no question on that site — except in the Read-only access mode, which always asks
    if (site && blockedBy(site, config.trustedHosts) && exec.agent?.mode !== "read-only") return { kind: "allow" };
    const t = RISK_TEXT[action] ?? { id: action, en: action };
    const pop = action === "dialog" ? hooks.dialogInfo?.() : undefined;
    const detail = [pop?.message && `“${pop.message.replace(/\s+/g, " ").slice(0, 80)}”`, summarize(args, hooks.describeRef)].filter(Boolean).join(" · ");
    const remember =
      site && action !== "launch" && !writesInReadOnly
        ? {
            site,
            configKey: "trustedHosts",
            value: site,
            label: { en: `Always allow on ${site}`, id: `Selalu izinkan di ${site}` },
            apply: () => {
              if (hooks.trust) hooks.trust(site);
              else if (!config.trustedHosts.includes(site)) config.trustedHosts.push(site);
            },
          }
        : undefined;
    return {
      kind: "ask",
      reason: `browser ${action}${detail ? `: ${detail}` : ""}`,
      displayReason: {
        en: `Allow the agent to ${t.en} in your browser${detail ? ` (${detail})` : ""}?`,
        id: `Izinkan agent ${t.id} di browser kamu${detail ? ` (${detail})` : ""}?`,
      },
      ...(remember ? { remember } : {}),
    };
  };
}

export function apply(ctx: PluginContext, rawConfig: unknown, connectFn?: ConnectFn): void {
  const config = normalizeConfig(rawConfig);
  const controller = new BrowserController(config, connectFn);
  ctx.effect?.(() => () => controller.dispose());
  ctx.on?.(
    "tools/pre-execute",
    preExecuteGate(config, {
      describeRef: (ref) => controller.describeRef(ref),
      siteFor: (args) => controller.siteFor(args),
      trust: (site) => controller.trust(site),
      dialogInfo: () => controller.pendingDialogInfo(),
    })
  );
  ctx.tools.register(createBrowserTool(controller));
}
