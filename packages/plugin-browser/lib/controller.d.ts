import type { Browser } from "playwright-core";
import { type BrowserKind } from "./browsers.js";
export declare const READ_ONLY_ACTIONS: readonly ["status", "list_tabs", "snapshot", "get_text", "screenshot", "scroll", "wait", "downloads", "handoff", "extract_table", "hover", "recipe"];
export declare const RISKY_ACTIONS: readonly ["launch", "open_url", "navigate", "click", "type", "press", "close_tab", "download", "upload", "dialog", "fill_form", "drag", "back", "forward", "reload"];
export declare const ACTIONS: readonly ["status", "list_tabs", "snapshot", "get_text", "screenshot", "scroll", "wait", "downloads", "handoff", "extract_table", "hover", "recipe", "launch", "open_url", "navigate", "click", "type", "press", "close_tab", "download", "upload", "dialog", "fill_form", "drag", "back", "forward", "reload"];
export type BrowserAction = (typeof ACTIONS)[number];
export declare function isRiskyAction(action: unknown): boolean;
/** Like isRiskyAction, but answering a pop-up with Cancel (dialog accept=false) is safe. */
export declare function isRiskyCall(args: {
    action?: unknown;
    accept?: unknown;
} | undefined): boolean;
export declare const DIALOG_POLICIES: readonly ["ask", "accept", "dismiss"];
export type DialogPolicy = (typeof DIALOG_POLICIES)[number];
export interface BrowserConfig {
    /** CDP endpoint; default CDP_TARGET env or http://127.0.0.1:9222 */
    cdpUrl: string;
    /** Launch the browser automatically when nothing listens on cdpUrl */
    autoLaunch: boolean;
    /** Only allow the read-only actions */
    readOnly: boolean;
    /** Which browser to start: auto / chrome / edge / brave / helium */
    browser: BrowserKind;
    /** Executable to launch; auto-detected when empty */
    browserPath: string;
    /** Profile used when Raffia launches the browser; empty = Raffia's own folder per browser */
    userDataDir: string;
    /** Where screenshots are written */
    screenshotDir: string;
    /** Downloads when the host gives no work folder */
    downloadDir: string;
    /** Folder chosen in the settings for the agent's downloads; empty = the chat's work folder (downloads/) */
    downloadFolder: string;
    /** Downloads from the user's own tabs also go to downloadFolder (else ~/Downloads) */
    userDownloadsToFolder: boolean;
    /** Max characters returned by get_text */
    maxTextChars: number;
    /** Navigation / action timeout */
    timeoutMs: number;
    /** When non-empty, open_url/navigate may only visit these hosts (and their subdomains) */
    allowHosts: string[];
    /** Sites the agent may never open, read or act on (default: Indonesian internet banking) */
    blockHosts: string[];
    /** Max numbered elements in a snapshot */
    maxSnapshotElements: number;
    /** Attach a JPEG of the screenshot so vision models can see the page (Raffia host only) */
    screenshotToModel: boolean;
    /** Close the tabs the agent opened when it finishes replying (the last one it used stays open) */
    autoCloseTabs: boolean;
    /** Max tabs the agent keeps open; the oldest agent tab is closed beyond this */
    maxAgentTabs: number;
    /** Keep pages running while the browser is minimized or behind other windows */
    keepActiveInBackground: boolean;
    /** Sites where the agent may act without asking each time ("Selalu izinkan di chatgpt.com"); subdomains included */
    trustedHosts: string[];
    /** "Leave site?" / confirm / prompt pop-ups: the agent answers them (page frozen until then), or always OK / Cancel */
    dialogPolicy: DialogPolicy;
    /** Close cookie banners automatically (prefers "reject", else "accept") */
    cookieBanners: boolean;
    /** Send a small picture of the page after each step to Raffia's right panel (Raffia host only) */
    liveView: boolean;
    /** After click / type / open … the result includes a fresh snapshot (fewer steps, more tokens per step) */
    snapshotAfterAction: boolean;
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
    /** Element number from the last snapshot */
    ref?: number | string;
    /** scroll: down | up | top | bottom */
    direction?: string;
    /** open_url: open a separate tab instead of reusing the agent's work tab */
    new_tab?: boolean;
    /** wait: until this text is gone */
    text_gone?: string;
    /** wait: plain pause in seconds */
    seconds?: number;
    /** wait / downloads: give up after this many seconds */
    timeout_s?: number;
    /** upload: files in the work folder */
    files?: string[] | string;
    /** download: file name to save as */
    filename?: string;
    /** downloads: wait until running downloads finish */
    wait?: boolean;
    /** handoff: what the user should do */
    reason?: string;
    /** dialog: true = OK, false = Cancel */
    accept?: boolean;
    /** extract_table: xlsx (default) or csv */
    format?: string;
    /** extract_table: number from the list of tables on the page */
    table?: number;
    /** fill_form: the fields to fill in one step */
    fields?: FormField[];
    /** click: double-click */
    double?: boolean;
    /** click: "right" for the context menu */
    button?: string;
    /** click / hover without ref: a point on the screen (CSS pixels from the top left, see screenshot marks) */
    x?: number;
    y?: number;
    /** drag: where to drop (ref / selector, or a point) */
    to_ref?: number | string;
    to_selector?: string;
    to_x?: number;
    to_y?: number;
    /** get_text: which part of a long page (1 = first) */
    part?: number;
    /** screenshot: numbered boxes over the elements + a coordinate grid (vision mode) */
    marks?: boolean;
    /** false = no automatic snapshot after this action */
    with_snapshot?: boolean;
}
/** One field of fill_form */
export interface FormField {
    ref?: number | string;
    selector?: string;
    /** text to type, option to pick, or true/false for a checkbox */
    value?: string | boolean | number;
}
/** Question card of the host (Raffia's ask_user cards). */
export type AskFn = (questions: {
    id: string;
    question: string;
    options: {
        label: string;
        description?: string;
    }[];
    multiple?: boolean;
    allowCustom?: boolean;
}[]) => Promise<{
    id: string;
    selected: string[];
    custom?: string;
}[] | null>;
export interface RunOptions {
    signal?: AbortSignal;
    /** Attach a model-sized JPEG to screenshot results */
    withImage?: boolean;
    /** The chat's work folder: downloads go to <workspaceDir>/downloads, uploads come from here */
    workspaceDir?: string;
    /** Ask the user (handoff); omitted = nobody to ask */
    ask?: AskFn;
    /** UI language for the user-facing handoff card */
    lang?: string;
    /** Id of the agent reply; tabs are tidied when the last reply that used the browser ends */
    turnId?: string;
    /** The host shows a live picture of the page (Raffia's right panel): add a small JPEG to the results */
    live?: boolean;
}
/** "www.chatgpt.com" → "chatgpt.com" (what "Selalu izinkan di …" remembers) */
export declare const siteName: (host: string) => string;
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
export declare function normalizeUrl(raw: unknown, allowHosts?: string[], blockHosts?: string[]): string;
export declare class BrowserController {
    private config;
    private readonly connectFn;
    private browser;
    /** The tab the agent last worked with */
    private current;
    /** Page and labels of the last snapshot, for ref=N */
    private refPage;
    private refLabels;
    private queue;
    /** Tabs the agent opened (oldest first); only these may be closed by the agent */
    private agentPages;
    /** Origin of each agent tab when the agent last touched it: a different origin = the user took it over */
    private lastOrigin;
    private hooked;
    private focused;
    private downloadsList;
    private byDownload;
    private reserved;
    private workspaceDir;
    /** Why the download folder from the settings could not be used last time ("" = fine) */
    private folderProblem;
    /** Agent replies that used the browser and are still running */
    private activeTurns;
    /** Frame of each ref from the last snapshot that lives inside an iframe (absent = the page itself) */
    private refFrames;
    /** Pop-ups waiting for the agent's answer (dialogPolicy "ask") */
    private pendingDialogs;
    private dialogWaiters;
    /** Things that happened by themselves (pop-ups answered, cookie banners closed): told with the next result */
    private notes;
    /** Tabs the tidy-up is closing: their "leave site?" prompt is answered "stay", so unsaved work is kept */
    private closing;
    private cdp;
    /** Browser steps that worked (newest last), for "Simpan sebagai resep" */
    private steps;
    constructor(config: BrowserConfig, connectFn?: ConnectFn);
    /** Disconnect (never closes the user's browser or their tabs). */
    dispose(): Promise<void>;
    /** Run one action; actions are serialised so tab bookkeeping stays consistent. */
    run(args: BrowserArgs, opts?: RunOptions | AbortSignal): Promise<BrowserResult>;
    /** An agent reply finished; once no reply is using the browser any more, tidy the tabs. */
    endTurn(turnId: string): Promise<number>;
    /**
     * The agent finished replying: close the tabs it opened, except the one it used last (that is usually the
     * result the user wants to see). Tabs that hold unsaved work ("leave site?") or a running download stay open.
     */
    tidyTabs(): Promise<number>;
    private profileHint;
    private help;
    private launchOpts;
    private connect;
    /** Watch new tabs (to follow "open in new tab" links) and downloads (Playwright would keep them in a temp folder). */
    private hookBrowser;
    private hookContext;
    private hookPage;
    /**
     * Pop-ups (alert / confirm / prompt / "leave site?"). On the user's own tabs they are left for the user.
     * On the agent's tabs: plain notices are OK'd; the rest follow dialogPolicy — answered automatically, or
     * (ask) kept open until the agent answers with the dialog action. Either way the agent is told.
     */
    private onDialog;
    private dialogText;
    private cdpFor;
    /**
     * Small JPEG of what the tab shows, for the live picture in Raffia's right panel (~480 px wide).
     * Never waits long: a busy or hidden tab simply gives no picture this time.
     */
    private viewOf;
    /** A tab opened from one of the agent's tabs (target=_blank, window.open) belongs to the agent and becomes current. */
    private onNewPage;
    private adopt;
    /** Tell the page it has focus, so sites keep working while the window is in the background. */
    private keepActive;
    private enforceTabCap;
    /** Close an agent tab unless it is downloading; a "leave site?" prompt is answered "stay", so the tab stays open. */
    private closeAgentPage;
    /** The agent's work tab to reuse: its last tab, if the user has not taken it over (other site). */
    private workTab;
    private pages;
    private context;
    /** Explicit tab index → that tab; else the agent's current tab; else the visible tab; else the last one. */
    private target;
    private describe;
    /** Short label of a ref from the last snapshot, e.g. `button "Masuk"` (used in approval prompts). */
    describeRef(ref: unknown): string | undefined;
    /** Refusal text when the page is on a blocked site, else null. */
    private blocked;
    /** After an action moved the tab onto a blocked site: go back (or to a blank page) and report it. */
    private leaveIfBlocked;
    /**
     * Element target: ref=N (from the last snapshot) or a Playwright selector.
     * With a ref the snapshot's page is used, so tab may be omitted.
     */
    private element;
    /** Visible boxes embedded in the page (iframes), except blocked sites. */
    private childFrames;
    /** Snapshot of the page plus the boxes inside it; refs keep counting up across frames. Null when the page can't be read. */
    private snapshotAll;
    /** Make a snapshot's numbers the ones ref=N points to. */
    private setRefs;
    /** The fresh snapshot added to an action's result (snapshotAfterAction). */
    private autoSnapshot;
    /** Close a cookie banner on the agent's tab (reported with the result). */
    private closeCookieBanner;
    /** The site an action happens on (for "Selalu izinkan di …"), or null when unknown. */
    siteFor(args: BrowserArgs): string | null;
    isTrusted(site: string | null): boolean;
    /** "Selalu izinkan di …": the agent may act on this site (and its subdomains) without asking. */
    trust(site: string): void;
    /** The pop-up waiting for an answer, for the approval text. */
    pendingDialogInfo(): {
        type: string;
        message: string;
    } | undefined;
    /** "di chatgpt.com · klik “Kirim”" under the live picture */
    private caption;
    /** Notes that happened meanwhile + the live picture. */
    private finish;
    /**
     * Run an action, but come back as soon as a pop-up freezes the page (dialogPolicy "ask"): the click or
     * key press that opened it would otherwise hang until somebody answers it.
     */
    private raceDialog;
    /** Where the agent's downloads go when no folder is chosen in the settings (or it cannot be used) */
    private defaultDownloadDir;
    private agentDownloadDir;
    /** `upload` takes files from the work folder, and from the download folder chosen in the settings */
    private uploadRoots;
    private userDownloadDir;
    /**
     * Create the download folder. A folder from the settings that cannot be created (drive unplugged, no rights)
     * falls back to the usual one, and the reason is kept for the "downloads" report.
     */
    private readyDownloadDir;
    private show;
    /**
     * Every download is saved explicitly (over CDP the browser would keep it in a temporary folder):
     * from the agent's tabs into the work folder, from the user's own tabs into ~/Downloads.
     */
    private onDownload;
    private downloadLine;
    /** Save a URL (http/https with the browser's cookies, or a blob:/data: URL from the page) into the work folder. */
    private fetchToFile;
    /** Give a finished download the name the agent asked for. */
    private renameEntry;
    private waitDownloads;
    /** What kind of field this is (tag, type, label …), to spot password / OTP fields. */
    private fieldInfo;
    /** A point inside the visible part of the tab, or an error. */
    private pointIn;
    /** click x/y: for things without a ref (canvas, maps, pictures), read off a screenshot with marks. */
    private clickAt;
    /** Middle of an element, in the tab's coordinates (also for elements inside an iframe). */
    private centerOf;
    /** A step in words, with the element's label instead of its ref number (numbers change, labels don't). */
    private stepText;
    /** The site a step happens on (before it runs; opening a page names its address itself). */
    private stepSite;
    private remember;
    /** The steps that worked, grouped per reply: material for a SKILL.md the agent writes and saves. */
    private recipe;
    private exec;
    private act;
}
