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
import { BrowserController, type BrowserArgs, type BrowserConfig, type BrowserResult, type ConnectFn, type AskFn } from "./controller.js";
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
export declare const name = "raffia-browser";
export declare const inject: string[];
/** Config schema in Standard Schema form (what Cordis 4 validates against): fills defaults. */
export declare const Config: {
    readonly "~standard": {
        readonly version: 1;
        readonly vendor: "raffia";
        readonly validate: (input: unknown) => {
            value: BrowserConfig;
        };
    };
};
export declare const TOOL_NAME = "browser";
export declare const DESCRIPTION: string;
export declare const PARAMETERS: {
    readonly type: "object";
    readonly properties: {
        readonly action: {
            readonly type: "string";
            readonly enum: readonly ["status", "list_tabs", "snapshot", "get_text", "screenshot", "scroll", "wait", "downloads", "handoff", "extract_table", "hover", "recipe", "launch", "open_url", "navigate", "click", "type", "press", "close_tab", "download", "upload", "dialog", "fill_form", "drag", "back", "forward", "reload"];
            readonly description: "Aksi browser";
        };
        readonly url: {
            readonly type: "string";
            readonly description: "URL untuk open_url / navigate / launch (domain saja boleh), atau file untuk download";
        };
        readonly tab: {
            readonly type: "integer";
            readonly minimum: 0;
            readonly description: "Indeks tab dari list_tabs";
        };
        readonly ref: {
            readonly type: "integer";
            readonly minimum: 1;
            readonly description: "Nomor elemen dari snapshot terakhir (untuk click / type / press / scroll / get_text / hover / drag)";
        };
        readonly selector: {
            readonly type: "string";
            readonly description: "Elemen untuk click / type / press / get_text: CSS, text=…, atau role=button[name=\"…\"]";
        };
        readonly text: {
            readonly type: "string";
            readonly description: "type: teks yang diketik · wait: tunggu sampai teks ini muncul";
        };
        readonly submit: {
            readonly type: "boolean";
            readonly description: "type / fill_form: tekan Enter setelah mengisi";
        };
        readonly fields: {
            readonly type: "array";
            readonly maxItems: 40;
            readonly description: "fill_form: kolom yang diisi sekaligus";
            readonly items: {
                readonly type: "object";
                readonly properties: {
                    readonly ref: {
                        readonly type: "integer";
                        readonly minimum: 1;
                        readonly description: "Nomor kolom dari snapshot";
                    };
                    readonly selector: {
                        readonly type: "string";
                        readonly description: "Atau selector kolomnya";
                    };
                    readonly value: {
                        readonly type: readonly ["string", "boolean", "number"];
                        readonly description: "Teks, opsi dropdown, atau true/false untuk kotak centang";
                    };
                };
                readonly required: readonly ["value"];
            };
        };
        readonly double: {
            readonly type: "boolean";
            readonly description: "click: klik dua kali";
        };
        readonly button: {
            readonly type: "string";
            readonly enum: readonly ["left", "right"];
            readonly description: "click: right = klik kanan (menu konteks)";
        };
        readonly x: {
            readonly type: "number";
            readonly minimum: 0;
            readonly description: "click / hover / drag tanpa ref: titik x (piksel dari kiri layar, lihat screenshot marks=true)";
        };
        readonly y: {
            readonly type: "number";
            readonly minimum: 0;
            readonly description: "click / hover / drag tanpa ref: titik y (piksel dari atas layar)";
        };
        readonly to_ref: {
            readonly type: "integer";
            readonly minimum: 1;
            readonly description: "drag: nomor elemen tujuan";
        };
        readonly to_selector: {
            readonly type: "string";
            readonly description: "drag: selector tujuan";
        };
        readonly to_x: {
            readonly type: "number";
            readonly minimum: 0;
            readonly description: "drag: titik tujuan x";
        };
        readonly to_y: {
            readonly type: "number";
            readonly minimum: 0;
            readonly description: "drag: titik tujuan y";
        };
        readonly part: {
            readonly type: "integer";
            readonly minimum: 1;
            readonly description: "get_text: bagian ke berapa dari teks panjang (default 1)";
        };
        readonly marks: {
            readonly type: "boolean";
            readonly description: "screenshot: mode vision — kotak bernomor (= ref) dan garis koordinat";
        };
        readonly with_snapshot: {
            readonly type: "boolean";
            readonly description: "false = jangan sertakan snapshot otomatis di hasil aksi ini";
        };
        readonly key: {
            readonly type: "string";
            readonly description: "press: mis. \"Enter\", \"Escape\", \"PageDown\", \"Control+L\"";
        };
        readonly full_page: {
            readonly type: "boolean";
            readonly description: "screenshot: seluruh halaman, bukan hanya layar";
        };
        readonly direction: {
            readonly type: "string";
            readonly enum: readonly ["down", "up", "top", "bottom"];
            readonly description: "scroll: arah (default down)";
        };
        readonly include_links: {
            readonly type: "boolean";
            readonly description: "get_text: sertakan daftar link (teks → URL)";
        };
        readonly new_tab: {
            readonly type: "boolean";
            readonly description: "open_url: buka di tab baru, bukan tab kerja agent";
        };
        readonly text_gone: {
            readonly type: "string";
            readonly description: "wait: tunggu sampai teks ini hilang (mis. \"Memuat…\")";
        };
        readonly seconds: {
            readonly type: "number";
            readonly minimum: 0.5;
            readonly maximum: 60;
            readonly description: "wait: jeda biasa (detik) kalau tidak ada yang ditunggu";
        };
        readonly timeout_s: {
            readonly type: "integer";
            readonly minimum: 1;
            readonly maximum: 600;
            readonly description: "wait / downloads: batas tunggu dalam detik";
        };
        readonly files: {
            readonly type: "array";
            readonly items: {
                readonly type: "string";
            };
            readonly maxItems: 10;
            readonly description: "upload: path file di folder kerja (relatif atau absolut)";
        };
        readonly filename: {
            readonly type: "string";
            readonly description: "download: nama file untuk disimpan";
        };
        readonly wait: {
            readonly type: "boolean";
            readonly description: "downloads: tunggu unduhan yang sedang berjalan selesai";
        };
        readonly reason: {
            readonly type: "string";
            readonly description: "handoff: apa yang perlu pengguna lakukan (mis. \"login ke Tokopedia\", \"isi kode OTP\")";
        };
        readonly accept: {
            readonly type: "boolean";
            readonly description: "dialog: true = OK / Ya / Keluar, false = Batal";
        };
        readonly format: {
            readonly type: "string";
            readonly enum: readonly ["xlsx", "csv"];
            readonly description: "extract_table: xlsx (default, rapi di Excel) atau csv";
        };
        readonly table: {
            readonly type: "integer";
            readonly minimum: 1;
            readonly description: "extract_table: nomor tabel dari daftar tabel di halaman";
        };
    };
    readonly required: readonly ["action"];
};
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
export declare function createBrowserTool(controller: BrowserController): {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    timeoutMs: number;
    output: {
        schema: {
            type: string;
        };
        render(_args: unknown, value: unknown): Record<string, unknown>[];
    };
    execute(args: unknown, exec?: {
        signal?: AbortSignal;
        agent?: HostAgent;
    }): Promise<BrowserResult>;
    /** Raffia host: the reply ended → close the tabs the agent opened (the last one stays). */
    onTurnEnd: (turnId: string) => Promise<number>;
    isConcurrencySafe: (args: unknown) => boolean;
};
/** Minimal slice of the Cordis context this plugin uses. */
interface PluginContext {
    tools: {
        register(def: unknown): unknown;
    };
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
    dialogInfo?: () => {
        type: string;
        message: string;
    } | undefined;
}
type PreToolDecision = {
    kind: "allow";
} | {
    kind: "deny";
    reason: string;
} | {
    kind: "ask";
    reason?: string;
    displayReason?: {
        en: string;
        [locale: string]: string;
    };
    /**
     * Raffia extension: offer "Selalu izinkan di <site>". When the user picks it the host calls apply() and
     * saves `value` into the plugin config list `configKey`, so later actions on that site run without asking.
     */
    remember?: {
        site: string;
        configKey: string;
        value: string;
        label: {
            en: string;
            [locale: string]: string;
        };
        apply: () => void;
    };
};
/** Approval gate: ask for risky actions (not on trusted sites), deny them in read-only mode, allow the rest. */
export declare function preExecuteGate(config: BrowserConfig, hooksOrDescribe?: GateHooks | ((ref: unknown) => string | undefined)): (exec: PreExecuteExec, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>;
export declare function apply(ctx: PluginContext, rawConfig: unknown, connectFn?: ConnectFn): void;
