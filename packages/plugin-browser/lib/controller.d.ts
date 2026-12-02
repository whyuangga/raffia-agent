import type { Browser } from "playwright-core";
export declare const READ_ONLY_ACTIONS: readonly ["status", "list_tabs", "get_text", "screenshot"];
export declare const RISKY_ACTIONS: readonly ["launch", "open_url", "navigate", "click", "type", "press", "close_tab"];
export declare const ACTIONS: readonly ["status", "list_tabs", "get_text", "screenshot", "launch", "open_url", "navigate", "click", "type", "press", "close_tab"];
export type BrowserAction = (typeof ACTIONS)[number];
export declare function isRiskyAction(action: unknown): boolean;
export interface BrowserConfig {
    /** CDP endpoint; default CDP_TARGET env or http://127.0.0.1:9222 */
    cdpUrl: string;
    /** Launch the browser automatically when nothing listens on cdpUrl */
    autoLaunch: boolean;
    /** Only allow status / list_tabs / get_text / screenshot */
    readOnly: boolean;
    /** Executable to launch; auto-detected when empty */
    browserPath: string;
    /** Profile used when Rune launches the browser */
    userDataDir: string;
    /** Where screenshots are written */
    screenshotDir: string;
    /** Max characters returned by get_text */
    maxTextChars: number;
    /** Navigation / action timeout */
    timeoutMs: number;
    /** When non-empty, open_url/navigate may only visit these hosts (and their subdomains) */
    allowHosts: string[];
}
export declare function normalizeConfig(input: unknown): BrowserConfig;
export interface BrowserArgs {
    action?: string;
    url?: string;
    tab?: number;
    selector?: string;
    text?: string;
    submit?: boolean;
    key?: string;
    full_page?: boolean;
    include_links?: boolean;
}
/** JSON value returned to the host; `text` is what the model reads. */
export interface BrowserResult {
    action: string;
    ok: boolean;
    text: string;
    url?: string;
    title?: string;
    tab?: number;
    path?: string;
    [key: string]: string | number | boolean | undefined;
}
export type ConnectFn = (cdpUrl: string, timeoutMs: number) => Promise<Browser>;
/** Normalise a user/model supplied URL; bare domains get https://. */
export declare function normalizeUrl(raw: unknown, allowHosts?: string[]): string;
export declare class BrowserController {
    private config;
    private readonly connectFn;
    private browser;
    /** The tab the agent last worked with */
    private current;
    private queue;
    constructor(config: BrowserConfig, connectFn?: ConnectFn);
    /** Disconnect (never closes the user's browser or their tabs). */
    dispose(): Promise<void>;
    /** Run one action; actions are serialised so tab bookkeeping stays consistent. */
    run(args: BrowserArgs, signal?: AbortSignal): Promise<BrowserResult>;
    private help;
    private connect;
    private pages;
    private context;
    /** Explicit tab index → that tab; else the agent's current tab; else the visible tab; else the last one. */
    private target;
    private describe;
    private exec;
}
