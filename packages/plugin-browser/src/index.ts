/**
 * @raffia/dsh-browser — Raffia's browser tool as a DeepSeek Harness (Cordis) plugin.
 *
 * Lets the agent drive *your* desktop Chrome / Edge / Brave over CDP. Because that
 * browser carries your logged-in sessions, risky actions (launch, open_url, navigate,
 * click, type, press, close_tab) are gated through the standard DSH
 * `tools/pre-execute` hook with `{ kind: 'ask' }`: DSH shows its approval UI, Raffia
 * shows its "Butuh izin" card. Read-only actions (status, list_tabs, get_text,
 * screenshot) run without asking.
 *
 * The tool definition is the plain object `defineTool()` produces (JSON Schema
 * parameters + output.render + execute), so no dsh-tools runtime import is needed.
 */
import {
  ACTIONS,
  BrowserController,
  isRiskyAction,
  normalizeConfig,
  type BrowserArgs,
  type BrowserConfig,
  type BrowserResult,
  type ConnectFn,
} from "./controller.js";

export { BrowserController, normalizeConfig, isRiskyAction, ACTIONS } from "./controller.js";
export type { BrowserConfig, BrowserResult, BrowserArgs, ConnectFn } from "./controller.js";
export { findBrowser, launchBrowser, probeCdp, migrateLegacyProfile } from "./launcher.js";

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
  "Kendalikan browser desktop milik pengguna (Chrome/Edge/Brave) via CDP — sesi login pengguna ikut terpakai. " +
  "Alur yang disarankan: snapshot → lihat daftar elemen bernomor → click/type/press dengan ref=<nomor> → snapshot lagi untuk cek hasil. " +
  "Read-only tanpa izin: status, list_tabs, snapshot (elemen interaktif bernomor), get_text (opsi selector/ref, include_links), " +
  "screenshot (opsi full_page; model vision ikut melihat gambarnya), scroll (direction down/up/top/bottom, atau ref). " +
  "Butuh izin pengguna: launch (buka browser kalau belum jalan), open_url (tab baru), navigate, click, type (isi input / pilih opsi dropdown; opsi submit=Enter), press (tombol keyboard), close_tab. " +
  "Parameter tab = indeks dari list_tabs; tanpa tab dipakai tab terakhir yang kamu pakai/yang sedang tampil. " +
  'Tanpa ref boleh pakai selector Playwright: CSS, text=Masuk, atau role=button[name="Kirim"].';

export const PARAMETERS = {
  type: "object",
  properties: {
    action: { type: "string", enum: [...ACTIONS], description: "Aksi browser" },
    url: { type: "string", description: "URL untuk open_url / navigate / launch (domain saja boleh)" },
    tab: { type: "integer", minimum: 0, description: "Indeks tab dari list_tabs" },
    ref: { type: "integer", minimum: 1, description: "Nomor elemen dari snapshot terakhir (untuk click / type / press / scroll / get_text)" },
    selector: {
      type: "string",
      description: 'Elemen untuk click / type / press / get_text: CSS, text=…, atau role=button[name="…"]',
    },
    text: { type: "string", description: "Teks untuk aksi type" },
    submit: { type: "boolean", description: "type: tekan Enter setelah mengetik" },
    key: { type: "string", description: 'press: mis. "Enter", "Escape", "PageDown", "Control+L"' },
    full_page: { type: "boolean", description: "screenshot: seluruh halaman, bukan hanya layar" },
    direction: { type: "string", enum: ["down", "up", "top", "bottom"], description: "scroll: arah (default down)" },
    include_links: { type: "boolean", description: "get_text: sertakan daftar link (teks → URL)" },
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
};

function summarize(args: BrowserArgs, describeRef?: (ref: unknown) => string | undefined): string {
  const refLabel = args.ref !== undefined && args.ref !== "" ? describeRef?.(args.ref) : undefined;
  const bits = [
    args.url,
    args.ref !== undefined && args.ref !== "" && (refLabel ? `${refLabel} [ref ${args.ref}]` : `ref ${args.ref}`),
    args.selector && `"${args.selector}"`,
    args.text !== undefined && args.action === "type" && `teks "${String(args.text).slice(0, 60)}${String(args.text).length > 60 ? "…" : ""}"`,
    args.key,
    args.tab !== undefined && `tab ${args.tab}`,
  ];
  return bits.filter(Boolean).join(" · ");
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
        return blocks;
      },
    },
    async execute(args: unknown, exec?: { signal?: AbortSignal; agent?: { id?: string } }): Promise<BrowserResult> {
      // Inline image bytes only for hosts that understand them (Raffia); DSH uses attachment refs instead.
      return controller.run((args ?? {}) as BrowserArgs, { signal: exec?.signal, withImage: exec?.agent?.id === "raffia" });
    },
    // Pure reads may overlap; snapshot/scroll/screenshot touch page state (refs, scroll, focus) and stay serial.
    isConcurrencySafe: (args: unknown) =>
      ["status", "list_tabs", "get_text"].includes(String((args as BrowserArgs | undefined)?.action ?? "")) &&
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
}

type PreToolDecision =
  | { kind: "allow" }
  | { kind: "deny"; reason: string }
  | { kind: "ask"; reason?: string; displayReason?: { en: string; [locale: string]: string } };

/** Approval gate: ask for risky actions, deny them in read-only mode, allow the rest. */
export function preExecuteGate(config: BrowserConfig, describeRef?: (ref: unknown) => string | undefined) {
  return async (exec: PreExecuteExec, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> => {
    if (exec?.name !== TOOL_NAME) return next();
    const args = (exec.arguments ?? {}) as BrowserArgs;
    const action = String(args.action ?? "");
    if (!isRiskyAction(action)) return next();
    if (config.readOnly) return { kind: "deny", reason: `Plugin browser dalam mode read-only; aksi "${action}" dimatikan.` };
    const t = RISK_TEXT[action] ?? { id: action, en: action };
    const detail = summarize(args, describeRef);
    return {
      kind: "ask",
      reason: `browser ${action}${detail ? `: ${detail}` : ""}`,
      displayReason: {
        en: `Allow the agent to ${t.en} in your browser${detail ? ` (${detail})` : ""}?`,
        id: `Izinkan agent ${t.id} di browser kamu${detail ? ` (${detail})` : ""}?`,
      },
    };
  };
}

export function apply(ctx: PluginContext, rawConfig: unknown, connectFn?: ConnectFn): void {
  const config = normalizeConfig(rawConfig);
  const controller = new BrowserController(config, connectFn);
  ctx.effect?.(() => () => controller.dispose());
  ctx.on?.("tools/pre-execute", preExecuteGate(config, (ref) => controller.describeRef(ref)));
  ctx.tools.register(createBrowserTool(controller));
}
