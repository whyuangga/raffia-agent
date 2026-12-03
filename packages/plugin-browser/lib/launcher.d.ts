export declare const DEFAULT_PROFILE_DIR: string;
/** Profile folder used before the app was renamed from Rune to Raffia Agent (keeps your logged-in sites). */
export declare const LEGACY_PROFILE_DIR: string;
/** Move the old ~/.rune-chrome-profile to the new default once (only when the new one does not exist yet). */
export declare function migrateLegacyProfile(target?: string, legacy?: string): boolean;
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
