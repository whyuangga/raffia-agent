export declare const BROWSER_KINDS: readonly ["auto", "chrome", "edge", "brave", "helium"];
export type BrowserKind = (typeof BROWSER_KINDS)[number];
export type ConcreteBrowser = Exclude<BrowserKind, "auto">;
export declare const BROWSER_LABEL: Record<ConcreteBrowser, string>;
export declare function normalizeKind(v: unknown): BrowserKind;
/** Raffia's own profile folder for a browser (Chrome keeps the original ~/.raffia-chrome-profile). */
export declare function profileDirFor(kind: ConcreteBrowser, home?: string): string;
/** Guess the browser from its executable path (for "auto" and custom paths). Chromium counts as Chrome. */
export declare function kindOfExecutable(p: string): ConcreteBrowser;
interface Env {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    home: string;
}
/** Install locations to try, per browser, in order of preference. */
export declare function candidatesFor(kind: ConcreteBrowser, e?: Env): string[];
/**
 * Absolute path of the browser to start, or null. A custom path (`preferred`) always wins; CHROME_BIN counts for
 * "auto" and "chrome".
 */
export declare function findBrowser(kind?: BrowserKind, preferred?: string, exists?: (p: string) => boolean, e?: Env): string | null;
export {};
