import { type BrowserKind, type ConcreteBrowser } from "./browsers.js";
export { findBrowser } from "./browsers.js";
export declare const DEFAULT_PROFILE_DIR: string;
/**
 * Flags so pages keep working while the browser window is minimized or behind other windows
 * (no timer throttling, no renderer backgrounding).
 */
export declare const KEEP_ACTIVE_FLAGS: string[];
/** Port (and host) from a CDP URL like http://127.0.0.1:9222 */
export declare function cdpPort(cdpUrl: string): {
    host: string;
    port: number;
};
export declare function isLocalHost(host: string): boolean;
/** GET <cdpUrl>/json/version — resolves to the browser's "Browser" string, or null. */
export declare function probeCdp(cdpUrl: string, timeoutMs?: number): Promise<string | null>;
export interface LaunchOptions {
    cdpUrl: string;
    /** Which browser to start (default auto) */
    browser?: BrowserKind;
    browserPath?: string;
    /** Profile folder; default Raffia's own folder for that browser */
    userDataDir?: string;
    /** Keep pages running while the window is minimized (default true) */
    keepActive?: boolean;
    url?: string;
    /** How long to wait for the CDP endpoint to come up */
    timeoutMs?: number;
}
/** Start the browser detached (it keeps running after Raffia exits) and wait until CDP answers. */
export declare function launchBrowser(opts: LaunchOptions): Promise<{
    executable: string;
    version: string;
    kind: ConcreteBrowser;
    profile: string;
}>;
