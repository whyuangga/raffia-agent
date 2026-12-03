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
import { BrowserController, type BrowserConfig, type BrowserResult, type ConnectFn } from "./controller.js";
export { BrowserController, normalizeConfig, isRiskyAction, ACTIONS } from "./controller.js";
export type { BrowserConfig, BrowserResult, BrowserArgs, ConnectFn } from "./controller.js";
export { findBrowser, launchBrowser, probeCdp, migrateLegacyProfile } from "./launcher.js";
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
            readonly enum: readonly ["status", "list_tabs", "snapshot", "get_text", "screenshot", "scroll", "launch", "open_url", "navigate", "click", "type", "press", "close_tab"];
            readonly description: "Aksi browser";
        };
        readonly url: {
            readonly type: "string";
            readonly description: "URL untuk open_url / navigate / launch (domain saja boleh)";
        };
        readonly tab: {
            readonly type: "integer";
            readonly minimum: 0;
            readonly description: "Indeks tab dari list_tabs";
        };
        readonly ref: {
            readonly type: "integer";
            readonly minimum: 1;
            readonly description: "Nomor elemen dari snapshot terakhir (untuk click / type / press / scroll / get_text)";
        };
        readonly selector: {
            readonly type: "string";
            readonly description: "Elemen untuk click / type / press / get_text: CSS, text=…, atau role=button[name=\"…\"]";
        };
        readonly text: {
            readonly type: "string";
            readonly description: "Teks untuk aksi type";
        };
        readonly submit: {
            readonly type: "boolean";
            readonly description: "type: tekan Enter setelah mengetik";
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
    };
    readonly required: readonly ["action"];
};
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
        agent?: {
            id?: string;
        };
    }): Promise<BrowserResult>;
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
};
/** Approval gate: ask for risky actions, deny them in read-only mode, allow the rest. */
export declare function preExecuteGate(config: BrowserConfig, describeRef?: (ref: unknown) => string | undefined): (exec: PreExecuteExec, next: () => Promise<PreToolDecision>) => Promise<PreToolDecision>;
export declare function apply(ctx: PluginContext, rawConfig: unknown, connectFn?: ConnectFn): void;
