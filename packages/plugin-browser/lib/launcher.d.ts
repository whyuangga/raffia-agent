export declare const DEFAULT_PROFILE_DIR: string;
/** Absolute path of an installed Chromium-based browser, or null. */
export declare function findBrowser(preferred?: string): string | null;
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
    browserPath?: string;
    userDataDir?: string;
    url?: string;
    /** How long to wait for the CDP endpoint to come up */
    timeoutMs?: number;
}
/** Start the browser detached (it keeps running after Raffia exits) and wait until CDP answers. */
export declare function launchBrowser(opts: LaunchOptions): Promise<{
    executable: string;
    version: string;
}>;
