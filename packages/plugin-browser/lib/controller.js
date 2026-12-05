/**
 * Drives the user's own desktop browser through the Chrome DevTools Protocol.
 * Raffia connects to a browser that is already running (or launches one with a
 * dedicated profile) — it never downloads its own Chromium.
 *
 * Besides clicking and typing it can save downloads into the work folder, upload files from it, wait for a page
 * to finish, hand the browser to the user for logins / captchas / codes, and tidy up the tabs it opened.
 */
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BROWSER_LABEL, normalizeKind, profileDirFor } from "./browsers.js";
import { DOWNLOAD_SUBDIR, displayPath, ensureDir, folderSetting, extForMime, nameFromDisposition, nameFromUrl, resolveUploads, safeFileName, uniquePath, } from "./files.js";
import { launchBrowser, probeCdp } from "./launcher.js";
import { DEFAULT_BLOCKED_HOSTS, blockedBy, cleanHosts, hostOf, maskCards, secretFieldReason } from "./safety.js";
import { collectSnapshot, formatSnapshot, refSelector } from "./snapshot.js";
import { clearMarks, dismissCookieBanner, drawMarks, readMainText } from "./pagetools.js";
import { splitParts } from "./textparts.js";
import { describeTable, previewTable, tableRows, tablesIn, toCsv } from "./table.js";
import { writeXlsx } from "./xlsx.js";
export const READ_ONLY_ACTIONS = [
    "status",
    "list_tabs",
    "snapshot",
    "get_text",
    "screenshot",
    "scroll",
    "wait",
    "downloads",
    "handoff",
    "extract_table",
    "hover",
    "recipe",
];
export const RISKY_ACTIONS = [
    "launch",
    "open_url",
    "navigate",
    "click",
    "type",
    "press",
    "close_tab",
    "download",
    "upload",
    "dialog",
    "fill_form",
    "drag",
    "back",
    "forward",
    "reload",
];
export const ACTIONS = [...READ_ONLY_ACTIONS, ...RISKY_ACTIONS];
export function isRiskyAction(action) {
    return RISKY_ACTIONS.includes(String(action));
}
/** Like isRiskyAction, but answering a pop-up with Cancel (dialog accept=false) is safe. */
export function isRiskyCall(args) {
    if (String(args?.action ?? "") === "dialog")
        return args?.accept === true;
    return isRiskyAction(args?.action);
}
export const DIALOG_POLICIES = ["ask", "accept", "dismiss"];
export function normalizeConfig(input) {
    const c = (input && typeof input === "object" ? input : {});
    const str = (v, d) => (typeof v === "string" && v.trim() ? v.trim() : d);
    const num = (v, d, min, max) => typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d;
    return {
        cdpUrl: str(c.cdpUrl, process.env.CDP_TARGET || "http://127.0.0.1:9222"),
        autoLaunch: c.autoLaunch === true,
        readOnly: c.readOnly === true,
        browser: normalizeKind(c.browser),
        browserPath: str(c.browserPath, ""),
        userDataDir: str(c.userDataDir, ""),
        screenshotDir: str(c.screenshotDir, path.join(os.homedir(), ".raffia", "screenshots")),
        downloadDir: str(c.downloadDir, path.join(os.homedir(), ".raffia", "downloads")),
        downloadFolder: folderSetting(c.downloadFolder, os.homedir()),
        userDownloadsToFolder: c.userDownloadsToFolder === true,
        maxTextChars: num(c.maxTextChars, 8000, 500, 100_000),
        timeoutMs: num(c.timeoutMs, 20_000, 1000, 120_000),
        maxSnapshotElements: num(c.maxSnapshotElements, 150, 20, 1000),
        screenshotToModel: c.screenshotToModel !== false,
        allowHosts: Array.isArray(c.allowHosts)
            ? c.allowHosts.filter((h) => typeof h === "string" && Boolean(h.trim())).map((h) => h.trim().toLowerCase())
            : [],
        blockHosts: Array.isArray(c.blockHosts) ? cleanHosts(c.blockHosts) : [...DEFAULT_BLOCKED_HOSTS],
        autoCloseTabs: c.autoCloseTabs !== false,
        maxAgentTabs: num(c.maxAgentTabs, 5, 1, 20),
        keepActiveInBackground: c.keepActiveInBackground !== false,
        trustedHosts: Array.isArray(c.trustedHosts) ? cleanHosts(c.trustedHosts) : [],
        dialogPolicy: DIALOG_POLICIES.includes(String(c.dialogPolicy)) ? c.dialogPolicy : "ask",
        cookieBanners: c.cookieBanners !== false,
        liveView: c.liveView !== false,
        snapshotAfterAction: c.snapshotAfterAction !== false,
    };
}
const hasTarget = (a) => (a.ref !== undefined && a.ref !== null && String(a.ref).trim() !== "") || Boolean(String(a.selector ?? "").trim());
const numOf = (v) => typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null;
/** x/y of a point on the screen, or null */
const pointOf = (x, y) => {
    const a = numOf(x);
    const b = numOf(y);
    return a !== null && b !== null && a >= 0 && b >= 0 ? { x: Math.round(a), y: Math.round(b) } : null;
};
/** "true" / "ya" / "on" / 1 → tick the checkbox */
const truthy = (v) => v === true || v === 1 || /^(true|ya|yes|y|on|1|centang|checked|v|✓)$/i.test(String(v ?? "").trim());
/** Actions that may run while a pop-up waits for an answer */
const DURING_DIALOG = new Set(["dialog", "status", "list_tabs", "downloads", "handoff", "launch", "recipe"]);
/** Actions after which the live picture is refreshed */
const VIEW_ACTIONS = new Set([
    "open_url",
    "navigate",
    "click",
    "type",
    "press",
    "scroll",
    "wait",
    "upload",
    "download",
    "dialog",
    "snapshot",
    "handoff",
    "extract_table",
    "fill_form",
    "hover",
    "drag",
    "back",
    "forward",
    "reload",
]);
/** Actions whose result ends with a fresh snapshot (snapshotAfterAction) */
const AUTO_SNAPSHOT = new Set(["open_url", "navigate", "click", "type", "press", "scroll", "dialog", "fill_form", "hover", "drag", "back", "forward", "reload"]);
/** Actions remembered for "Simpan sebagai resep" */
const RECIPE_ACTIONS = new Set([
    "open_url",
    "navigate",
    "click",
    "type",
    "press",
    "fill_form",
    "hover",
    "drag",
    "back",
    "forward",
    "reload",
    "scroll",
    "wait",
    "download",
    "upload",
    "dialog",
    "extract_table",
    "handoff",
]);
/** Elements in the automatic snapshot (the full list is one snapshot away) */
const AUTO_SNAPSHOT_MAX = 60;
const dialogKind = (type) => type === "beforeunload" ? "“Yakin mau keluar dari halaman?”" : type === "prompt" ? "isian" : type === "confirm" ? "konfirmasi" : "pemberitahuan";
const quoteMsg = (m) => (m ? ` “${m.replace(/\s+/g, " ").slice(0, 200)}”` : "");
/** "www.chatgpt.com" → "chatgpt.com" (what "Selalu izinkan di …" remembers) */
export const siteName = (host) => host.toLowerCase().replace(/^www\./, "");
const defaultConnect = async (cdpUrl, timeoutMs) => {
    let pw;
    try {
        pw = await import("playwright-core");
    }
    catch {
        throw new SetupError("Paket playwright-core belum terpasang di server agent (npm install).");
    }
    return pw.chromium.connectOverCDP(cdpUrl, { timeout: timeoutMs });
};
class SetupError extends Error {
}
/** Normalise a user/model supplied URL; bare domains get https://. */
export function normalizeUrl(raw, allowHosts = [], blockHosts = []) {
    let s = String(raw ?? "").trim();
    if (!s)
        throw new Error("Parameter url wajib diisi.");
    if (s === "about:blank")
        return s;
    // "localhost:3000" / "example.com:8080/x" are host:port, not a scheme
    const hostPort = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(s);
    if (hostPort || !/^[a-z][a-z0-9+.-]*:/i.test(s)) {
        s = `${/^(localhost|127\.|\[?::1)/i.test(s) ? "http" : "https"}://${s}`;
    }
    let u;
    try {
        u = new URL(s);
    }
    catch {
        throw new Error(`URL tidak valid: ${raw}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
        throw new Error(`Hanya URL http/https yang diizinkan (bukan ${u.protocol}).`);
    }
    const host = u.hostname.toLowerCase();
    if (blockedBy(host, blockHosts))
        throw new Error(blockedText(host));
    if (allowHosts.length) {
        if (!allowHosts.some((h) => host === h || host.endsWith(`.${h}`))) {
            throw new Error(`Host ${host} tidak ada di daftar allowHosts plugin.`);
        }
    }
    return u.href;
}
const blockedText = (host) => `Situs ${host} ada di daftar situs terlarang (Pengaturan → Plugins → Browser). Agent tidak boleh membuka, membaca, atau memakainya; minta pengguna melakukannya sendiri.`;
function tidy(text) {
    return text
        .replace(/[ \t\f\v\u00a0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const sleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
        clearTimeout(t);
        resolve();
    }, { once: true });
});
/** Rejects after `ms` (frames of other sites or a frozen page must not hang an action) */
const withTimeout = (p, ms) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    t.unref?.();
    p.then((v) => {
        clearTimeout(t);
        resolve(v);
    }, (e) => {
        clearTimeout(t);
        reject(e);
    });
});
const originOf = (url) => {
    try {
        return new URL(url).origin;
    }
    catch {
        return url;
    }
};
const MAX_FETCH_BYTES = 100 * 1024 * 1024;
export class BrowserController {
    config;
    connectFn;
    browser = null;
    /** The tab the agent last worked with */
    current = null;
    /** Page and labels of the last snapshot, for ref=N */
    refPage = null;
    refLabels = new Map();
    queue = Promise.resolve();
    /** Tabs the agent opened (oldest first); only these may be closed by the agent */
    agentPages = new Set();
    /** Origin of each agent tab when the agent last touched it: a different origin = the user took it over */
    lastOrigin = new WeakMap();
    hooked = new WeakSet();
    focused = new WeakSet();
    downloadsList = [];
    byDownload = new WeakMap();
    reserved = new Set();
    workspaceDir;
    /** Why the download folder from the settings could not be used last time ("" = fine) */
    folderProblem = "";
    /** Agent replies that used the browser and are still running */
    activeTurns = new Set();
    /** Frame of each ref from the last snapshot that lives inside an iframe (absent = the page itself) */
    refFrames = new Map();
    /** Pop-ups waiting for the agent's answer (dialogPolicy "ask") */
    pendingDialogs = new Map();
    dialogWaiters = new Set();
    /** Things that happened by themselves (pop-ups answered, cookie banners closed): told with the next result */
    notes = [];
    /** Tabs the tidy-up is closing: their "leave site?" prompt is answered "stay", so unsaved work is kept */
    closing = new WeakSet();
    cdp = new WeakMap();
    /** Browser steps that worked (newest last), for "Simpan sebagai resep" */
    steps = [];
    constructor(config, connectFn = defaultConnect) {
        this.config = config;
        this.connectFn = connectFn;
    }
    /** Disconnect (never closes the user's browser or their tabs). */
    async dispose() {
        const b = this.browser;
        this.browser = null;
        this.current = null;
        this.agentPages.clear();
        if (b)
            await b.close().catch(() => undefined);
    }
    /** Run one action; actions are serialised so tab bookkeeping stays consistent. */
    run(args, opts = {}) {
        const o = opts instanceof AbortSignal ? { signal: opts } : opts;
        if (o.workspaceDir)
            this.workspaceDir = o.workspaceDir;
        if (o.turnId)
            this.activeTurns.add(o.turnId);
        const next = this.queue.then(() => this.exec(args, o));
        this.queue = next.catch(() => undefined);
        return next;
    }
    /** An agent reply finished; once no reply is using the browser any more, tidy the tabs. */
    endTurn(turnId) {
        if (!this.activeTurns.delete(turnId) || this.activeTurns.size > 0)
            return Promise.resolve(0);
        return this.tidyTabs();
    }
    /**
     * The agent finished replying: close the tabs it opened, except the one it used last (that is usually the
     * result the user wants to see). Tabs that hold unsaved work ("leave site?") or a running download stay open.
     */
    tidyTabs() {
        const next = this.queue.then(async () => {
            if (!this.config.autoCloseTabs || !this.browser?.isConnected())
                return 0;
            const alive = [...this.agentPages].filter((p) => !p.isClosed());
            const keep = this.current && alive.includes(this.current) ? this.current : alive[alive.length - 1];
            let closed = 0;
            for (const p of alive) {
                if (p === keep)
                    continue;
                if (await this.closeAgentPage(p))
                    closed++;
            }
            return closed;
        });
        this.queue = next.catch(() => undefined);
        return next.catch(() => 0);
    }
    profileHint() {
        if (this.config.userDataDir)
            return this.config.userDataDir;
        return this.config.browser === "auto" ? "~/.raffia-<browser>-profile" : profileDirFor(this.config.browser);
    }
    help(reason) {
        return (`Browser tidak terhubung ke ${this.config.cdpUrl}: ${reason}\n` +
            "Cara menyambungkan:\n" +
            "• Minta aku menjalankan aksi browser \"launch\" (membuka Chrome/Edge/Brave/Helium dengan profil khusus Raffia), atau\n" +
            "• Jalankan sendiri: scripts/launch-chrome.sh (macOS/Linux) atau scripts/launch-chrome.ps1 (Windows), atau\n" +
            `  chrome --remote-debugging-port=9222 --user-data-dir=${this.profileHint()}\n` +
            "• Atau aktifkan autoLaunch di Settings → Plugins → Raffia Browser → Konfigurasi.");
    }
    launchOpts(url) {
        return {
            cdpUrl: this.config.cdpUrl,
            browser: this.config.browser,
            browserPath: this.config.browserPath || undefined,
            userDataDir: this.config.userDataDir || undefined,
            keepActive: this.config.keepActiveInBackground,
            url,
        };
    }
    async connect() {
        if (this.browser?.isConnected())
            return this.browser;
        this.browser = null;
        const connectOnce = async () => {
            const b = await this.connectFn(this.config.cdpUrl, Math.min(this.config.timeoutMs, 10_000));
            b.on?.("disconnected", () => {
                if (this.browser === b) {
                    this.browser = null;
                    this.current = null;
                    this.agentPages.clear();
                }
            });
            return b;
        };
        try {
            this.browser = await connectOnce();
        }
        catch (e) {
            if (!this.config.autoLaunch || e instanceof SetupError)
                throw e;
            await launchBrowser(this.launchOpts());
            this.browser = await connectOnce();
        }
        this.hookBrowser(this.browser);
        return this.browser;
    }
    // ---------- tabs ----------
    /** Watch new tabs (to follow "open in new tab" links) and downloads (Playwright would keep them in a temp folder). */
    hookBrowser(b) {
        for (const ctx of b.contexts?.() ?? [])
            this.hookContext(ctx);
    }
    hookContext(ctx) {
        if (this.hooked.has(ctx))
            return;
        this.hooked.add(ctx);
        ctx.on?.("page", (p) => void this.onNewPage(p));
        // With a listener Playwright no longer answers pop-ups by itself (it would OK "leave site?" and lose work)
        ctx.on?.("dialog", (d) => void this.onDialog(d));
        for (const p of ctx.pages())
            this.hookPage(p);
    }
    hookPage(p) {
        if (this.hooked.has(p))
            return;
        this.hooked.add(p);
        p.on?.("download", (d) => void this.onDownload(p, d));
        p.on?.("close", () => {
            this.agentPages.delete(p);
            this.pendingDialogs.delete(p);
            if (this.current === p)
                this.current = null;
        });
        p.on?.("dialogclosed", (d) => {
            // answered in the browser by the user (or by the dialog action)
            if (this.pendingDialogs.get(p)?.dialog === d)
                this.pendingDialogs.delete(p);
        });
    }
    /**
     * Pop-ups (alert / confirm / prompt / "leave site?"). On the user's own tabs they are left for the user.
     * On the agent's tabs: plain notices are OK'd; the rest follow dialogPolicy — answered automatically, or
     * (ask) kept open until the agent answers with the dialog action. Either way the agent is told.
     */
    async onDialog(d) {
        const page = d.page?.() ?? null;
        const type = d.type();
        const message = d.message?.() ?? "";
        if (page && this.closing.has(page)) {
            // tidying up: a tab with unsaved work stays open
            await (type === "beforeunload" ? d.dismiss() : d.accept()).catch(() => undefined);
            return;
        }
        if (!page || !(this.agentPages.has(page) || page === this.current))
            return; // the user's tab: theirs to answer
        if (type === "alert") {
            await d.accept().catch(() => undefined);
            this.notes.push(`Pop-up pemberitahuan${quoteMsg(message)} muncul dan sudah di-OK otomatis.`);
            return;
        }
        const policy = this.config.dialogPolicy;
        if (policy !== "ask") {
            const ok = policy === "accept";
            await (ok ? d.accept(type === "prompt" ? d.defaultValue() : undefined) : d.dismiss()).catch(() => undefined);
            this.notes.push(`Pop-up ${dialogKind(type)}${quoteMsg(message)} dijawab ${ok ? "OK" : "Batal"} otomatis (Pengaturan → Plugins → Browser).`);
            return;
        }
        this.pendingDialogs.set(page, { dialog: d, type, message });
        for (const w of [...this.dialogWaiters])
            w();
    }
    dialogText(p) {
        const prompt = p.type === "prompt" ? ", text=jawaban" : "";
        return (`Muncul pop-up ${dialogKind(p.type)}${quoteMsg(p.message)}. Halaman membeku sampai pop-up dijawab: ` +
            `jalankan aksi dialog dengan accept=true (OK${prompt}) atau accept=false (Batal). Kalau ragu, tanya pengguna dulu.`);
    }
    cdpFor(p) {
        let s = this.cdp.get(p);
        if (!s) {
            s = Promise.resolve()
                .then(() => p.context().newCDPSession(p))
                .catch(() => null);
            this.cdp.set(p, s);
        }
        return s;
    }
    /**
     * Small JPEG of what the tab shows, for the live picture in Raffia's right panel (~480 px wide).
     * Never waits long: a busy or hidden tab simply gives no picture this time.
     */
    async viewOf(p) {
        if (p.isClosed() || this.pendingDialogs.has(p))
            return null;
        const shot = (async () => {
            const s = await this.cdpFor(p);
            if (s) {
                const m = (await s.send("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true }).catch(() => null));
                const [w, h] = m?.result?.value ?? [];
                if (w && h) {
                    const r = (await s
                        .send("Page.captureScreenshot", { format: "jpeg", quality: 55, clip: { x: 0, y: 0, width: w, height: h, scale: Math.min(1, 480 / w) } })
                        .catch(() => null));
                    if (r?.data)
                        return r.data;
                }
            }
            const buf = await p.screenshot({ type: "jpeg", quality: 40, timeout: 2500 }).catch(() => null);
            return buf && buf.length < 1_500_000 ? buf.toString("base64") : null;
        })();
        return Promise.race([shot, sleep(3000).then(() => null)]);
    }
    /** A tab opened from one of the agent's tabs (target=_blank, window.open) belongs to the agent and becomes current. */
    async onNewPage(p) {
        this.hookPage(p);
        const opener = await Promise.resolve()
            .then(() => p.opener?.())
            .catch(() => null);
        if (opener && this.agentPages.has(opener)) {
            await this.adopt(p);
            this.current = p;
        }
    }
    async adopt(p) {
        this.hookPage(p);
        this.agentPages.add(p);
        void this.keepActive(p);
        await this.enforceTabCap(p);
    }
    /** Tell the page it has focus, so sites keep working while the window is in the background. */
    async keepActive(p) {
        if (!this.config.keepActiveInBackground || this.focused.has(p))
            return;
        this.focused.add(p);
        try {
            const s = await this.cdpFor(p);
            await s?.send("Emulation.setFocusEmulationEnabled", { enabled: true });
        }
        catch {
            /* not supported (fake browser, other engine): the launch flags still help */
        }
    }
    async enforceTabCap(keep) {
        const alive = [...this.agentPages].filter((p) => !p.isClosed());
        let extra = alive.length - this.config.maxAgentTabs;
        for (const p of alive) {
            if (extra <= 0)
                break;
            if (p === keep || p === this.current)
                continue;
            if (await this.closeAgentPage(p))
                extra--;
        }
    }
    /** Close an agent tab unless it is downloading; a "leave site?" prompt is answered "stay", so the tab stays open. */
    async closeAgentPage(p) {
        if (p.isClosed())
            return false;
        if (this.downloadsList.some((d) => d.page === p && d.status === "downloading"))
            return false;
        const pages = this.browser ? this.pages(this.browser) : [];
        if (pages.length <= 1)
            return false; // never close the last tab: that would quit the browser
        if (this.pendingDialogs.has(p))
            return false; // a question is still open there
        this.closing.add(p);
        await p.close({ runBeforeUnload: true }).catch(() => undefined);
        await sleep(300);
        setTimeout(() => this.closing.delete(p), 3000).unref?.();
        if (p.isClosed()) {
            this.agentPages.delete(p);
            return true;
        }
        return false;
    }
    /** The agent's work tab to reuse: its last tab, if the user has not taken it over (other site). */
    workTab() {
        const alive = [...this.agentPages].filter((p) => !p.isClosed());
        const p = this.current && alive.includes(this.current) ? this.current : alive[alive.length - 1];
        if (!p)
            return null;
        const last = this.lastOrigin.get(p);
        if (last !== undefined && last !== originOf(p.url())) {
            this.agentPages.delete(p); // the user is using it now
            return null;
        }
        return p;
    }
    pages(browser) {
        return browser.contexts().flatMap((c) => c.pages());
    }
    async context(browser) {
        return browser.contexts()[0] ?? (await browser.newContext());
    }
    /** Explicit tab index → that tab; else the agent's current tab; else the visible tab; else the last one. */
    async target(browser, tab, create = false) {
        const pages = this.pages(browser);
        if (typeof tab === "number" && Number.isInteger(tab)) {
            const page = pages[tab];
            if (!page)
                throw new Error(`Tab ${tab} tidak ada (ada ${pages.length} tab, mulai dari 0). Pakai list_tabs.`);
            return { page, index: tab };
        }
        if (this.current && !this.current.isClosed()) {
            const i = pages.indexOf(this.current);
            if (i >= 0)
                return { page: this.current, index: i };
        }
        for (let i = 0; i < pages.length; i++) {
            const visible = await Promise.race([
                pages[i].evaluate(() => document.visibilityState === "visible").catch(() => false),
                new Promise((r) => setTimeout(() => r(false), 800)),
            ]);
            if (visible)
                return { page: pages[i], index: i };
        }
        if (pages.length)
            return { page: pages[pages.length - 1], index: pages.length - 1 };
        if (!create)
            return null;
        const page = await (await this.context(browser)).newPage();
        await this.adopt(page);
        return { page, index: this.pages(browser).indexOf(page) };
    }
    async describe(page) {
        return { title: await page.title().catch(() => ""), url: page.url() };
    }
    /** Short label of a ref from the last snapshot, e.g. `button "Masuk"` (used in approval prompts). */
    describeRef(ref) {
        const n = Number(ref);
        return Number.isInteger(n) ? this.refLabels.get(n) : undefined;
    }
    /** Refusal text when the page is on a blocked site, else null. */
    blocked(page) {
        const host = hostOf(page.url());
        return blockedBy(host, this.config.blockHosts) ? blockedText(host) : null;
    }
    /** After an action moved the tab onto a blocked site: go back (or to a blank page) and report it. */
    async leaveIfBlocked(page) {
        const why = this.blocked(page);
        if (!why)
            return null;
        await page.goBack({ timeout: 5000 }).catch(() => null);
        if (this.blocked(page))
            await page.goto("about:blank").catch(() => undefined);
        return why;
    }
    /**
     * Element target: ref=N (from the last snapshot) or a Playwright selector.
     * With a ref the snapshot's page is used, so tab may be omitted.
     */
    async element(browser, args, required) {
        if (args.ref !== undefined && args.ref !== null && String(args.ref).trim() !== "") {
            const n = Number(String(args.ref).replace(/^\[|\]$/g, ""));
            if (!Number.isInteger(n) || n < 1)
                return `ref tidak valid: ${args.ref}`;
            const page = this.refPage;
            if (!page || page.isClosed())
                return "Belum ada snapshot untuk tab ini. Jalankan aksi snapshot dulu.";
            if (!this.refLabels.has(n)) {
                return `ref ${n} tidak ada di snapshot terakhir${this.refLabels.size ? ` (1–${this.refLabels.size})` : ""}. Jalankan snapshot lagi.`;
            }
            const index = this.pages(browser).indexOf(page);
            const selector = refSelector(n);
            // A ref inside an iframe is looked up in that frame (Playwright's CSS also finds it inside shadow roots)
            const frame = this.refFrames.get(n);
            if (frame?.isDetached?.())
                return `ref ${n} ada di kotak (iframe) yang sudah hilang. Jalankan snapshot lagi.`;
            const scope = (frame ?? page);
            const exists = await scope.$(selector).catch(() => null);
            if (!exists)
                return `ref ${n} sudah tidak ada di halaman (halaman berubah). Jalankan snapshot lagi.`;
            return { page, scope, index, selector, label: `ref ${n}${this.refLabels.get(n) ? ` (${this.refLabels.get(n)})` : ""}` };
        }
        const selector = String(args.selector ?? "").trim();
        if (!selector && required) {
            return 'Butuh ref (dari snapshot) atau selector (CSS, text=Masuk, role=button[name="Kirim"]).';
        }
        const t = await this.target(browser, args.tab);
        if (!t)
            return "Tidak ada tab terbuka.";
        return { ...t, scope: t.page, selector: selector || null, label: selector ? `"${selector}"` : "" };
    }
    // ---------- frames, cookie banners, trusted sites, live picture ----------
    /** Visible boxes embedded in the page (iframes), except blocked sites. */
    async childFrames(page) {
        const main = page.mainFrame?.();
        const frames = (page.frames?.() ?? []).filter((f) => f !== main && !f.isDetached());
        const out = [];
        for (const f of frames.slice(0, 15)) {
            const url = f.url();
            const host = hostOf(url);
            if (host && blockedBy(host, this.config.blockHosts))
                continue;
            const el = await withTimeout(f.frameElement(), 1500).catch(() => null);
            const box = el ? await withTimeout(el.boundingBox(), 1500).catch(() => null) : null;
            if (!box || box.width < 20 || box.height < 20)
                continue;
            out.push({ frame: f, label: host || "halaman ini" });
        }
        return out;
    }
    /** Snapshot of the page plus the boxes inside it; refs keep counting up across frames. Null when the page can't be read. */
    async snapshotAll(page, max = this.config.maxSnapshotElements) {
        const data = (await page.evaluate(collectSnapshot, { max, start: 1 }));
        if (!data || typeof data !== "object" || !Array.isArray(data.items))
            return null;
        const frames = new Map();
        for (const { frame, label } of await this.childFrames(page)) {
            const room = max - data.items.length;
            if (room <= 0)
                break;
            const next = 1 + data.items.length;
            const sub = await withTimeout(frame.evaluate(collectSnapshot, { max: room, start: next }), 2500).catch(() => null);
            if (!sub?.items)
                continue;
            for (const it of sub.items) {
                it.frame = label;
                frames.set(it.ref, frame);
            }
            data.items.push(...sub.items);
            data.total += sub.total;
            data.omitted += sub.omitted;
        }
        return { data, frames };
    }
    /** Make a snapshot's numbers the ones ref=N points to. */
    setRefs(page, snap) {
        this.refPage = page;
        this.refFrames = snap.frames;
        this.refLabels = new Map(snap.data.items.map((i) => [i.ref, maskCards(`${i.role}${i.name ? ` "${i.name.slice(0, 40)}"` : ""}`)]));
    }
    /** The fresh snapshot added to an action's result (snapshotAfterAction). */
    async autoSnapshot() {
        const page = this.current;
        if (!page || page.isClosed() || this.pendingDialogs.size || this.blocked(page))
            return null;
        await sleep(150);
        if (page.isClosed() || this.pendingDialogs.size)
            return null;
        const snap = await withTimeout(this.snapshotAll(page, Math.min(this.config.maxSnapshotElements, AUTO_SNAPSHOT_MAX)), 6000).catch(() => null);
        if (!snap)
            return null;
        const d = await this.describe(page);
        const index = this.browser?.isConnected() ? this.pages(this.browser).indexOf(page) : -1;
        this.setRefs(page, snap);
        return maskCards(`Halaman sekarang (snapshot otomatis — ref di bawah ini yang berlaku):\n${formatSnapshot(snap.data, { ...d, tab: index }, { auto: true })}`);
    }
    /** Close a cookie banner on the agent's tab (reported with the result). */
    async closeCookieBanner(page) {
        if (!this.config.cookieBanners || !(this.agentPages.has(page) || page === this.current))
            return;
        const label = await withTimeout(page.evaluate(dismissCookieBanner), 2000).catch(() => null);
        if (typeof label !== "string" || !label || label.length > 60)
            return;
        this.notes.push(`Banner cookie ditutup otomatis (klik “${label}”).`);
        await sleep(300);
    }
    /** The site an action happens on (for "Selalu izinkan di …"), or null when unknown. */
    siteFor(args) {
        const action = String(args?.action ?? "");
        const hasEl = (args.ref !== undefined && String(args.ref).trim() !== "") || Boolean(String(args.selector ?? "").trim());
        const fromUrl = ["open_url", "navigate", "launch"].includes(action) || (action === "download" && !hasEl && !/^(blob|data):/i.test(String(args.url ?? "")));
        if (fromUrl) {
            if (!args.url)
                return null;
            try {
                return siteName(hostOf(normalizeUrl(args.url))) || null;
            }
            catch {
                return null;
            }
        }
        let page = null;
        const field = Array.isArray(args.fields) ? args.fields.find((f) => f && f.ref !== undefined && String(f.ref).trim() !== "") : undefined;
        const ref = args.ref ?? field?.ref;
        if (action === "dialog")
            page = [...this.pendingDialogs.keys()][0];
        else if (ref !== undefined && String(ref).trim() !== "" && this.refPage && !this.refPage.isClosed())
            page = this.refPage;
        else if (typeof args.tab === "number" && this.browser?.isConnected())
            page = this.pages(this.browser)[args.tab];
        else if (this.current && !this.current.isClosed())
            page = this.current;
        const host = page ? hostOf(page.url()) : "";
        return host ? siteName(host) : null;
    }
    isTrusted(site) {
        return Boolean(site && blockedBy(site, this.config.trustedHosts));
    }
    /** "Selalu izinkan di …": the agent may act on this site (and its subdomains) without asking. */
    trust(site) {
        const s = siteName(site);
        if (s && !this.config.trustedHosts.includes(s))
            this.config.trustedHosts.push(s);
    }
    /** The pop-up waiting for an answer, for the approval text. */
    pendingDialogInfo() {
        const p = [...this.pendingDialogs.values()][0];
        return p ? { type: p.type, message: p.message } : undefined;
    }
    /** "di chatgpt.com · klik “Kirim”" under the live picture */
    caption(action, args, page, lang) {
        const en = lang === "en";
        const host = siteName(hostOf(page.url())) || page.url().slice(0, 40);
        const label = args.ref !== undefined && String(args.ref).trim() !== "" ? this.refLabels.get(Number(args.ref)) : undefined;
        const name = label ? (/"(.*)"/.exec(label)?.[1] ?? label) : args.selector ? String(args.selector) : "";
        const q = (s) => `“${s.slice(0, 40)}”`;
        const verbs = {
            open_url: [`membuka ${host}`, `opening ${host}`],
            navigate: [`membuka ${host}`, `opening ${host}`],
            click: args.double
                ? [name ? `klik dua kali ${q(name)}` : "klik dua kali", name ? `double-clicking ${q(name)}` : "double-clicking"]
                : args.button === "right"
                    ? [name ? `klik kanan ${q(name)}` : "klik kanan", name ? `right-clicking ${q(name)}` : "right-clicking"]
                    : [name ? `klik ${q(name)}` : "klik", name ? `clicking ${q(name)}` : "clicking"],
            type: [name ? `mengetik di ${q(name)}` : "mengetik", name ? `typing into ${q(name)}` : "typing"],
            press: [`menekan ${args.key ?? "tombol"}`, `pressing ${args.key ?? "a key"}`],
            scroll: ["menggulir halaman", "scrolling"],
            wait: ["menunggu halaman", "waiting for the page"],
            upload: ["mengunggah file", "uploading files"],
            download: ["mengunduh file", "downloading a file"],
            dialog: ["menjawab pop-up", "answering a pop-up"],
            snapshot: ["membaca halaman", "reading the page"],
            handoff: ["menunggu kamu", "waiting for you"],
            extract_table: ["mengambil tabel", "taking a table"],
            fill_form: ["mengisi formulir", "filling in a form"],
            hover: [name ? `mengarahkan kursor ke ${q(name)}` : "mengarahkan kursor", name ? `hovering over ${q(name)}` : "hovering"],
            drag: ["menyeret elemen", "dragging"],
            back: ["kembali ke halaman sebelumnya", "going back"],
            forward: ["maju ke halaman berikutnya", "going forward"],
            reload: ["memuat ulang halaman", "reloading the page"],
        };
        const v = verbs[action];
        const verb = v ? v[en ? 1 : 0] : action;
        return en ? `on ${host} · ${verb}` : `di ${host} · ${verb}`;
    }
    /** Notes that happened meanwhile + the live picture. */
    async finish(result, action, args, o) {
        if (this.notes.length) {
            result.text += `\n${this.notes.map((n) => `ℹ ${n}`).join("\n")}`;
            this.notes = [];
        }
        if (result.ok && this.config.snapshotAfterAction && AUTO_SNAPSHOT.has(action) && args.with_snapshot !== false) {
            const snap = await this.autoSnapshot().catch(() => null);
            if (snap)
                result.text += `\n\n${snap}`;
        }
        if (o.live && this.config.liveView && VIEW_ACTIONS.has(action)) {
            const page = this.current;
            if (page && !page.isClosed() && !this.blocked(page)) {
                const img = await this.viewOf(page).catch(() => null);
                if (img) {
                    result.view = img;
                    result.viewCaption = this.caption(action, args, page, o.lang);
                    result.viewUrl = page.url();
                }
            }
        }
        return result;
    }
    /**
     * Run an action, but come back as soon as a pop-up freezes the page (dialogPolicy "ask"): the click or
     * key press that opened it would otherwise hang until somebody answers it.
     */
    async raceDialog(action, run) {
        if (DURING_DIALOG.has(action))
            return run;
        let wake = () => undefined;
        const appeared = new Promise((r) => (wake = () => r(null)));
        this.dialogWaiters.add(wake);
        try {
            const r = await Promise.race([run, appeared]);
            if (r)
                return r;
            run.catch(() => undefined);
            const [page, pd] = [...this.pendingDialogs.entries()][0] ?? [];
            const index = page && this.browser?.isConnected() ? this.pages(this.browser).indexOf(page) : -1;
            return {
                action,
                ok: true,
                text: `Aksi ${action} dijalankan${index >= 0 ? ` di tab [${index}]` : ""}, lalu ${pd ? this.dialogText(pd).replace(/^M/, "m") : "muncul pop-up."}`,
                ...(index >= 0 ? { tab: index } : {}),
            };
        }
        finally {
            this.dialogWaiters.delete(wake);
        }
    }
    // ---------- downloads ----------
    /** Where the agent's downloads go when no folder is chosen in the settings (or it cannot be used) */
    defaultDownloadDir() {
        return this.workspaceDir ? path.join(this.workspaceDir, DOWNLOAD_SUBDIR) : this.config.downloadDir;
    }
    agentDownloadDir() {
        return this.config.downloadFolder || this.defaultDownloadDir();
    }
    /** `upload` takes files from the work folder, and from the download folder chosen in the settings */
    uploadRoots() {
        return [this.workspaceDir, this.config.downloadFolder].filter((d) => Boolean(d));
    }
    userDownloadDir() {
        return this.config.userDownloadsToFolder && this.config.downloadFolder ? this.config.downloadFolder : path.join(os.homedir(), "Downloads");
    }
    /**
     * Create the download folder. A folder from the settings that cannot be created (drive unplugged, no rights)
     * falls back to the usual one, and the reason is kept for the "downloads" report.
     */
    async readyDownloadDir(dir) {
        try {
            await ensureDir(dir);
            if (dir === this.config.downloadFolder)
                this.folderProblem = "";
            return dir;
        }
        catch (e) {
            if (dir !== this.config.downloadFolder)
                throw e;
            this.folderProblem = `Folder unduhan dari pengaturan (${dir}) tidak bisa dipakai: ${(e?.message ?? String(e)).split("\n")[0]}. File disimpan ke ${this.show(this.defaultDownloadDir())}.`;
            return ensureDir(this.defaultDownloadDir());
        }
    }
    show(file) {
        return displayPath(file, this.workspaceDir);
    }
    /**
     * Every download is saved explicitly (over CDP the browser would keep it in a temporary folder):
     * from the agent's tabs into the work folder, from the user's own tabs into ~/Downloads.
     */
    onDownload(page, d) {
        const known = this.byDownload.get(d);
        if (known)
            return known;
        const agent = this.agentPages.has(page) || page === this.current;
        const dir = agent ? this.agentDownloadDir() : this.userDownloadDir();
        const name = safeFileName(d.suggestedFilename?.() || nameFromUrl(d.url()) || "unduhan");
        const file = uniquePath(dir, name, this.reserved);
        this.reserved.add(file);
        const entry = { file, url: d.url(), status: "downloading", agent, page, done: Promise.resolve() };
        entry.done = (async () => {
            try {
                const ready = await this.readyDownloadDir(dir);
                if (ready !== dir) {
                    // The chosen folder could not be created: same name in the usual folder
                    this.reserved.delete(entry.file);
                    entry.file = uniquePath(ready, name, this.reserved);
                    this.reserved.add(entry.file);
                }
                await d.saveAs(entry.file);
                entry.bytes = (await stat(entry.file)).size;
                entry.status = "done";
            }
            catch (e) {
                entry.status = "failed";
                entry.error = (await d.failure().catch(() => null)) || (e?.message ?? String(e)).split("\n")[0];
            }
            finally {
                this.reserved.delete(entry.file);
            }
        })();
        this.byDownload.set(d, entry);
        this.downloadsList.push(entry);
        if (this.downloadsList.length > 30)
            this.downloadsList.splice(0, this.downloadsList.length - 30);
        return entry;
    }
    downloadLine(e) {
        const where = e.agent ? "" : this.config.userDownloadsToFolder && this.config.downloadFolder ? " (dari tab pengguna)" : " (dari tab pengguna, ke folder Downloads)";
        if (e.status === "done")
            return `✓ ${this.show(e.file)} · ${kb(e.bytes ?? 0)}${where}`;
        if (e.status === "failed")
            return `✗ ${path.basename(e.file)} gagal: ${e.error ?? "?"}`;
        return `… ${path.basename(e.file)} masih diunduh${where}`;
    }
    /** Save a URL (http/https with the browser's cookies, or a blob:/data: URL from the page) into the work folder. */
    async fetchToFile(page, url, filename) {
        let body;
        let mime = "";
        let disposition = "";
        if (/^(blob|data):/i.test(url)) {
            const r = await page.evaluate(async ([u, max]) => {
                const res = await fetch(u);
                const blob = await res.blob();
                if (blob.size > max)
                    return { error: `terlalu besar (${blob.size} byte)` };
                const buf = new Uint8Array(await blob.arrayBuffer());
                let bin = "";
                for (let i = 0; i < buf.length; i += 0x8000)
                    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
                return { data: btoa(bin), type: blob.type };
            }, [url, MAX_FETCH_BYTES]);
            if ("error" in r)
                throw new Error(`File ${r.error}.`);
            body = Buffer.from(r.data ?? "", "base64");
            mime = r.type ?? "";
        }
        else {
            const u = normalizeUrl(url, [], this.config.blockHosts);
            const res = await page.context().request.get(u, { timeout: this.config.timeoutMs, maxRedirects: 10 });
            if (!res.ok())
                throw new Error(`Server menjawab ${res.status()} ${res.statusText()}`.trim());
            body = await res.body();
            if (body.length > MAX_FETCH_BYTES)
                throw new Error(`File terlalu besar (${kb(body.length)}).`);
            const h = res.headers();
            mime = h["content-type"] ?? "";
            disposition = h["content-disposition"] ?? "";
        }
        let name = safeFileName(filename || nameFromDisposition(disposition) || nameFromUrl(url) || "unduhan");
        if (!path.extname(name) && extForMime(mime))
            name += extForMime(mime);
        const dir = await this.readyDownloadDir(this.agentDownloadDir());
        const file = uniquePath(dir, name, this.reserved);
        await writeFile(file, body);
        const entry = { file, url, status: "done", bytes: body.length, agent: true, page, done: Promise.resolve() };
        this.downloadsList.push(entry);
        return entry;
    }
    /** Give a finished download the name the agent asked for. */
    async renameEntry(e, filename) {
        if (e.status !== "done")
            return;
        let name = safeFileName(filename);
        if (!path.extname(name))
            name += path.extname(e.file);
        const target = uniquePath(path.dirname(e.file), name, this.reserved);
        if (target === e.file)
            return;
        await rename(e.file, target);
        e.file = target;
    }
    async waitDownloads(timeoutS, signal) {
        const pending = this.downloadsList.filter((d) => d.status === "downloading");
        if (!pending.length)
            return true;
        let timer;
        const timedOut = await Promise.race([
            Promise.all(pending.map((d) => d.done)).then(() => false),
            new Promise((r) => {
                timer = setTimeout(() => r(true), timeoutS * 1000);
                signal?.addEventListener("abort", () => r(true), { once: true });
            }),
        ]);
        clearTimeout(timer);
        return !timedOut;
    }
    // ---------- form fields, points on the screen ----------
    /** What kind of field this is (tag, type, label …), to spot password / OTP fields. */
    async fieldInfo(scope, selector) {
        const info = await Promise.resolve()
            .then(() => scope.$eval(selector, (el) => {
            const e = el;
            const lab = e.labels?.[0]?.innerText ?? "";
            return {
                tag: el.tagName.toLowerCase(),
                type: e.type || "",
                autocomplete: el.getAttribute("autocomplete") || "",
                name: el.getAttribute("name") || "",
                id: el.id || "",
                label: `${el.getAttribute("aria-label") || ""} ${lab} ${el.getAttribute("placeholder") || ""}`.trim(),
            };
        }, undefined))
            .catch(() => null);
        return info && typeof info === "object" && typeof info.tag === "string" ? info : null;
    }
    /** A point inside the visible part of the tab, or an error. */
    async pointIn(page, p) {
        const size = (await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight })).catch(() => null));
        const w = typeof size?.w === "number" ? size.w : 0;
        const h = typeof size?.h === "number" ? size.h : 0;
        if (w && h && (p.x > w || p.y > h)) {
            return `Titik (${p.x}, ${p.y}) di luar layar tab (${w}×${h}). Koordinat dihitung dari pojok kiri atas bagian yang terlihat; scroll dulu kalau perlu, lalu screenshot marks=true.`;
        }
        return null;
    }
    /** click x/y: for things without a ref (canvas, maps, pictures), read off a screenshot with marks. */
    async clickAt(browser, args, at, fail) {
        const t = await this.target(browser, args.tab);
        if (!t)
            return fail("Tidak ada tab terbuka.");
        const why = this.blocked(t.page);
        if (why)
            return fail(why);
        const out = await this.pointIn(t.page, at);
        if (out)
            return fail(out);
        this.current = t.page;
        const before = t.page.url();
        const button = args.button === "right" ? "right" : "left";
        if (args.double)
            await t.page.mouse.dblclick(at.x, at.y, { button });
        else
            await t.page.mouse.click(at.x, at.y, { button });
        await sleep(300);
        await t.page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => undefined);
        const blocked = await this.leaveIfBlocked(t.page);
        if (blocked)
            return fail(blocked, { tab: t.index });
        const d = await this.describe(t.page);
        const how = args.double ? "Klik dua kali" : button === "right" ? "Klik kanan" : "Klik";
        const moved = d.url !== before ? ` · pindah ke ${d.title ? `${d.title} — ` : ""}${d.url}` : ` · masih di ${d.url}`;
        return { action: "click", ok: true, text: `${how} di titik (${at.x}, ${at.y}) di tab [${t.index}]${moved}`, ...d, tab: t.index };
    }
    /** Middle of an element, in the tab's coordinates (also for elements inside an iframe). */
    async centerOf(scope, selector) {
        const handle = await scope.$(selector).catch(() => null);
        if (!handle)
            return null;
        await handle.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined);
        const box = await handle.boundingBox().catch(() => null);
        return box && box.width > 0 && box.height > 0 ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
    }
    // ---------- recipes ("Simpan sebagai resep") ----------
    /** A step in words, with the element's label instead of its ref number (numbers change, labels don't). */
    stepText(action, args) {
        const label = (ref, sel) => {
            if (ref !== undefined && ref !== null && String(ref).trim() !== "") {
                return this.refLabels.get(Number(String(ref).replace(/^\[|\]$/g, ""))) ?? `ref ${ref}`;
            }
            return sel ? `"${String(sel)}"` : "";
        };
        const el = label(args.ref, args.selector);
        const q = (s, n = 80) => `"${maskCards(String(s ?? "")).replace(/\s+/g, " ").slice(0, n)}"`;
        const at = pointOf(args.x, args.y);
        switch (action) {
            case "open_url":
            case "navigate":
                return `buka ${args.url}`;
            case "click": {
                const how = args.double ? "klik dua kali" : args.button === "right" ? "klik kanan" : "klik";
                if (el)
                    return `${how} ${el}`;
                return at ? `${how} di titik (${at.x}, ${at.y}) — posisi bisa berubah, cek dengan screenshot marks=true` : how;
            }
            case "type":
                return `ketik ${q(args.text)} di ${el}${args.submit ? " lalu Enter" : ""}`;
            case "fill_form": {
                const fields = Array.isArray(args.fields) ? args.fields : [];
                return `isi formulir: ${fields.map((f) => `${label(f?.ref, f?.selector)} = ${q(f?.value, 40)}`).join("; ")}${args.submit ? " lalu Enter" : ""}`;
            }
            case "press":
                return `tekan ${args.key}${el ? ` di ${el}` : ""}`;
            case "hover":
                return el ? `arahkan kursor ke ${el}` : at ? `arahkan kursor ke titik (${at.x}, ${at.y})` : "arahkan kursor";
            case "drag": {
                const to = label(args.to_ref, args.to_selector) || (pointOf(args.to_x, args.to_y) ? `titik (${args.to_x}, ${args.to_y})` : "?");
                return `seret ${el} ke ${to}`;
            }
            case "back":
                return "kembali ke halaman sebelumnya";
            case "forward":
                return "maju ke halaman berikutnya";
            case "reload":
                return "muat ulang halaman";
            case "scroll":
                return el ? `gulir ke ${el}` : `gulir ${args.direction ?? "down"}`;
            case "wait":
                if (args.text)
                    return `tunggu sampai teks ${q(args.text)} muncul`;
                if (args.text_gone)
                    return `tunggu sampai teks ${q(args.text_gone)} hilang`;
                return el ? `tunggu sampai ${el} terlihat` : `tunggu ${numOf(args.seconds) ?? 2} detik`;
            case "download":
                return `unduh ${el || args.url}${args.filename ? ` sebagai ${q(args.filename)}` : ""}`;
            case "upload": {
                const files = (Array.isArray(args.files) ? args.files : [args.files]).filter(Boolean).map((f) => path.basename(String(f)));
                return `unggah ${files.join(", ") || "file"}${el ? ` lewat ${el}` : ""}`;
            }
            case "dialog":
                return `jawab pop-up ${args.accept === true ? "OK" : "Batal"}${args.text !== undefined ? ` dengan ${q(args.text)}` : ""}`;
            case "extract_table":
                return `simpan tabel${args.table ? ` nomor ${args.table}` : ""} jadi ${String(args.format ?? "xlsx").toLowerCase() === "csv" ? "CSV" : "Excel"}`;
            case "handoff":
                return `minta pengguna menyelesaikan sendiri: ${String(args.reason ?? "login / kode").slice(0, 120)}`;
        }
        return null;
    }
    /** The site a step happens on (before it runs; opening a page names its address itself). */
    stepSite(action) {
        if (action === "open_url" || action === "navigate")
            return "";
        const page = this.refPage && !this.refPage.isClosed() ? (this.current ?? this.refPage) : this.current;
        return page && !page.isClosed() ? siteName(hostOf(page.url())) : "";
    }
    remember(turn, site, text) {
        this.steps.push({ turn: turn ?? "", site, text });
        if (this.steps.length > 100)
            this.steps.splice(0, this.steps.length - 100);
    }
    /** The steps that worked, grouped per reply: material for a SKILL.md the agent writes and saves. */
    recipe(o) {
        const list = this.steps.slice(-60);
        if (!list.length) {
            return {
                action: "recipe",
                ok: false,
                text: "Belum ada langkah browser yang berhasil untuk dijadikan resep. Kerjakan tugasnya dulu sampai berhasil.",
            };
        }
        const groups = [];
        for (const s of list) {
            const g = groups[groups.length - 1];
            if (g && g[0].turn === s.turn)
                g.push(s);
            else
                groups.push([s]);
        }
        const lines = ["Langkah browser yang berhasil (terlama di atas):"];
        groups.forEach((g, i) => {
            const mine = o.turnId && g[0].turn === o.turnId ? " (pesan ini)" : "";
            lines.push(`Pesan ${i + 1}${mine}:`);
            g.forEach((s, j) => lines.push(`  ${j + 1}. ${s.site ? `[${s.site}] ` : ""}${s.text}`));
        });
        lines.push("", "Untuk menyimpannya sebagai resep: ambil langkah yang perlu saja, ganti nilai yang berubah-ubah dengan {placeholder} (mis. {nama produk}), " +
            "tulis label tombol/kolom (bukan nomor ref), tambahkan cara memastikan berhasil, lalu simpan sebagai skill " +
            '(Raffia: save_skill dengan name, description "Pakai saat …", body = langkah dalam Markdown, requires=["browser"]). ' +
            "Password dan kode OTP tidak ditulis di resep: di langkah itu pakai handoff.");
        return { action: "recipe", ok: true, text: lines.join("\n"), steps: list.length };
    }
    // ---------- actions ----------
    async exec(args, o) {
        const { signal } = o;
        const withImage = o.withImage === true;
        const action = String(args.action ?? "");
        const fail = (text, extra = {}) => ({ action, ok: false, text, ...extra });
        if (!ACTIONS.includes(action)) {
            return fail(`Aksi tidak dikenal: "${args.action}". Pilihan: ${ACTIONS.join(", ")}.`);
        }
        if (this.config.readOnly && isRiskyAction(action) && action !== "dialog") {
            return fail(`Plugin browser dalam mode read-only; aksi "${action}" dimatikan.`);
        }
        if (signal?.aborted)
            return fail("Dibatalkan.");
        if (action === "dialog" && args.accept === true && this.config.readOnly) {
            return fail('Plugin browser dalam mode read-only; pop-up hanya boleh dijawab Batal (accept=false).');
        }
        // A pop-up froze a page: it has to be answered first
        if (!DURING_DIALOG.has(action)) {
            const waiting = [...this.pendingDialogs.values()][0];
            if (waiting)
                return fail(this.dialogText(waiting));
        }
        const timeout = this.config.timeoutMs;
        const toUrl = (raw) => normalizeUrl(raw, this.config.allowHosts, this.config.blockHosts);
        // Actions that do not need an existing connection.
        if (action === "recipe")
            return this.recipe(o);
        if (action === "status") {
            const version = await probeCdp(this.config.cdpUrl);
            if (!version)
                return fail(this.help("tidak ada yang menjawab di port CDP"));
            const b = await this.connect().catch(() => null);
            const n = b ? this.pages(b).length : 0;
            const mine = [...this.agentPages].filter((p) => !p.isClosed()).length;
            return {
                action,
                ok: true,
                text: `Terhubung ke ${version} di ${this.config.cdpUrl} · ${n} tab terbuka${mine ? ` (${mine} dibuka agent)` : ""}.`,
                tabs: n,
            };
        }
        if (action === "launch") {
            let url;
            try {
                url = args.url ? toUrl(args.url) : undefined;
            }
            catch (e) {
                return fail(e.message);
            }
            const already = await probeCdp(this.config.cdpUrl);
            if (already) {
                if (url)
                    return this.exec({ ...args, action: "open_url" }, o);
                return { action, ok: true, text: `Browser sudah berjalan (${already}) di ${this.config.cdpUrl}.` };
            }
            try {
                const r = await launchBrowser(this.launchOpts(url));
                return {
                    action,
                    ok: true,
                    text: `Membuka ${BROWSER_LABEL[r.kind]} (${r.version}) dengan profil ${r.profile}${url ? ` → ${url}` : ""}.`,
                };
            }
            catch (e) {
                return fail(`Gagal membuka browser: ${e.message}`);
            }
        }
        let browser;
        try {
            browser = await this.connect();
        }
        catch (e) {
            return fail(this.help(e?.message?.split("\n")[0] ?? String(e)));
        }
        try {
            const step = RECIPE_ACTIONS.has(action) ? this.stepText(action, args) : null;
            const site = step ? this.stepSite(action) : "";
            const result = await this.raceDialog(action, this.act(browser, action, args, o, fail, timeout, toUrl, withImage));
            if (step && result.ok)
                this.remember(o.turnId, site, step);
            return await this.finish(result, action, args, o);
        }
        catch (e) {
            const msg = e?.message ?? String(e);
            if (!browser.isConnected()) {
                this.browser = null;
                return fail(this.help(msg.split("\n")[0]));
            }
            if (/Timeout .*exceeded/i.test(msg) && (action === "click" || action === "type" || action === "press" || action === "upload")) {
                const what = args.ref !== undefined ? `ref ${args.ref}` : `"${args.selector}"`;
                return fail(`Elemen ${what} tidak ditemukan/tidak bisa diklik dalam batas waktu. Jalankan snapshot lalu pakai ref yang baru.`);
            }
            return fail(`Aksi ${action} gagal: ${msg.split("\n")[0]}`);
        }
        finally {
            const cur = this.current;
            if (cur && !cur.isClosed() && this.agentPages.has(cur))
                this.lastOrigin.set(cur, originOf(cur.url()));
        }
    }
    async act(browser, action, args, o, fail, timeout, toUrl, withImage) {
        const { signal } = o;
        switch (action) {
            case "list_tabs": {
                const pages = this.pages(browser);
                if (!pages.length)
                    return { action, ok: true, text: "(tidak ada tab terbuka)", tabs: 0 };
                const cur = this.current;
                const lines = await Promise.all(pages.map(async (p, i) => {
                    const { title, url } = await this.describe(p);
                    const mine = this.agentPages.has(p) ? " (agent)" : "";
                    return `${p === cur ? "*" : " "}${i}: ${title ? `${title} — ` : ""}${url}${mine}`;
                }));
                return { action, ok: true, text: lines.join("\n"), tabs: pages.length };
            }
            case "open_url": {
                let url;
                try {
                    url = toUrl(args.url);
                }
                catch (e) {
                    return fail(e.message);
                }
                const reuse = args.new_tab === true ? null : this.workTab();
                let page;
                if (reuse) {
                    page = reuse;
                }
                else {
                    page = await (await this.context(browser)).newPage();
                    await this.adopt(page);
                }
                this.current = page;
                await page.goto(url, { timeout, waitUntil: "domcontentloaded" });
                await page.bringToFront().catch(() => undefined);
                const index = this.pages(browser).indexOf(page);
                const blocked = await this.leaveIfBlocked(page);
                if (blocked)
                    return fail(blocked, { tab: index });
                await this.closeCookieBanner(page);
                const d = await this.describe(page);
                const how = reuse ? `Membuka di tab kerja agent [${index}]` : `Membuka tab baru [${index}]`;
                return { action, ok: true, text: `${how}: ${d.title ? `${d.title} — ` : ""}${d.url}`, ...d, tab: index };
            }
            case "navigate": {
                let url;
                try {
                    url = toUrl(args.url);
                }
                catch (e) {
                    return fail(e.message);
                }
                const t = (await this.target(browser, args.tab, true));
                this.current = t.page;
                await t.page.goto(url, { timeout, waitUntil: "domcontentloaded" });
                const blocked = await this.leaveIfBlocked(t.page);
                if (blocked)
                    return fail(blocked, { tab: t.index });
                await this.closeCookieBanner(t.page);
                const d = await this.describe(t.page);
                return { action, ok: true, text: `Tab [${t.index}] → ${d.title ? `${d.title} — ` : ""}${d.url}`, ...d, tab: t.index };
            }
            case "click": {
                const at = pointOf(args.x, args.y);
                if (!hasTarget(args) && at)
                    return this.clickAt(browser, args, at, fail);
                const t = await this.element(browser, args, true);
                if (typeof t === "string")
                    return fail(t);
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                this.current = t.page;
                const before = t.page.url();
                // A link with target=_blank opens a new tab a moment after the click: catch it and work there
                let popup = null;
                const popupP = (t.page.waitForEvent?.("popup", { timeout: 2500 }) ?? Promise.resolve(null))
                    .then((p) => (popup = p))
                    .catch(() => null);
                const button = args.button === "right" ? "right" : "left";
                if (args.double)
                    await t.scope.dblclick(t.selector, { timeout: Math.min(timeout, 10_000), button });
                else
                    await t.scope.click(t.selector, { timeout: Math.min(timeout, 10_000), button });
                await Promise.race([popupP, sleep(400)]);
                if (popup) {
                    const p = popup;
                    await this.adopt(p);
                    this.current = p;
                    await p.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => undefined);
                    const blockedNew = await this.leaveIfBlocked(p);
                    if (blockedNew)
                        return fail(blockedNew);
                }
                else {
                    await t.page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => undefined);
                }
                const blocked = await this.leaveIfBlocked(t.page);
                if (blocked)
                    return fail(blocked, { tab: t.index });
                // A link that opened a new agent tab: that tab is current now
                const page = this.current ?? t.page;
                const d = await this.describe(page);
                const index = this.pages(browser).indexOf(page);
                const moved = page !== t.page
                    ? ` · membuka tab baru [${index}]: ${d.title ? `${d.title} — ` : ""}${d.url}`
                    : d.url !== before
                        ? ` · pindah ke ${d.title ? `${d.title} — ` : ""}${d.url}`
                        : ` · masih di ${d.url}`;
                const how = args.double ? "Klik dua kali" : button === "right" ? "Klik kanan" : "Klik";
                return { action, ok: true, text: `${how} ${t.label} di tab [${t.index}]${moved}`, ...d, tab: index };
            }
            case "scroll": {
                const t = await this.element(browser, args, false);
                if (typeof t === "string")
                    return fail(t);
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                this.current = t.page;
                const dir = String(args.direction ?? "down").toLowerCase();
                if (t.selector) {
                    await t.scope.locator(t.selector).first().scrollIntoViewIfNeeded({ timeout: 5000 });
                }
                else {
                    await t.page.evaluate((dirArg) => {
                        const h = window.innerHeight * 0.85;
                        if (dirArg === "top")
                            window.scrollTo(0, 0);
                        else if (dirArg === "bottom")
                            window.scrollTo(0, document.documentElement.scrollHeight);
                        else
                            window.scrollBy(0, dirArg === "up" ? -h : h);
                    }, dir);
                }
                const pos = await t.page
                    .evaluate(() => [Math.round(window.scrollY), Math.max(0, document.documentElement.scrollHeight - window.innerHeight)])
                    .catch(() => [0, 0]);
                return {
                    action,
                    ok: true,
                    text: `Scroll ${t.selector ? `ke ${t.label}` : dir} di tab [${t.index}] · posisi ${pos[0]}/${pos[1]}px. Jalankan snapshot untuk elemen yang sekarang terlihat.`,
                    tab: t.index,
                };
            }
            case "snapshot": {
                const t = await this.target(browser, args.tab);
                if (!t)
                    return fail("Tidak ada tab terbuka. Buka dulu dengan open_url.");
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                this.current = t.page;
                await this.closeCookieBanner(t.page);
                const d = await this.describe(t.page);
                const snap = await this.snapshotAll(t.page);
                if (!snap)
                    return fail("Halaman ini belum bisa dibaca (mungkin masih memuat). Tunggu sebentar lalu snapshot lagi.");
                this.setRefs(t.page, snap);
                return {
                    action,
                    ok: true,
                    text: maskCards(formatSnapshot(snap.data, { ...d, tab: t.index })),
                    ...d,
                    tab: t.index,
                    elements: snap.data.items.length,
                };
            }
            case "type": {
                const t = await this.element(browser, args, true);
                if (typeof t === "string")
                    return fail(t);
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                const selector = t.selector;
                const text = String(args.text ?? "");
                this.current = t.page;
                const info = await this.fieldInfo(t.scope, selector);
                const secret = info ? secretFieldReason(info) : null;
                if (secret === "password") {
                    return fail(`${t.label} adalah kolom password. Password selalu diketik pengguna sendiri: jalankan aksi handoff (reason mis. "masukkan password") lalu lanjutkan setelah pengguna selesai.`);
                }
                if (secret === "otp") {
                    return fail(`${t.label} adalah kolom kode OTP/verifikasi. Kode selalu diisi pengguna sendiri lewat aksi handoff. Jangan membuka Gmail, SMS, atau aplikasi authenticator untuk mengambil kodenya.`);
                }
                let how = `Mengetik ${text.length} karakter ke ${t.label}`;
                if (info?.tag === "select") {
                    // Dropdowns: pick the option by visible label, else by value.
                    const picked = await t.scope
                        .selectOption(selector, { label: text }, { timeout: 5000 })
                        .catch(() => t.scope.selectOption(selector, text, { timeout: 5000 }));
                    how = `Memilih "${text}" di ${t.label}${picked.length ? "" : " (opsi tidak ditemukan)"}`;
                }
                else {
                    await t.scope.fill(selector, text, { timeout: Math.min(timeout, 10_000) });
                }
                if (args.submit) {
                    await t.scope.press(selector, "Enter", { timeout: 5000 });
                    await t.page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => undefined);
                    const blocked = await this.leaveIfBlocked(t.page);
                    if (blocked)
                        return fail(blocked, { tab: t.index });
                }
                return {
                    action,
                    ok: true,
                    text: `${how} di tab [${t.index}]${args.submit ? " lalu Enter" : ""}.`,
                    tab: t.index,
                    url: t.page.url(),
                };
            }
            case "fill_form": {
                const fields = Array.isArray(args.fields) ? args.fields.filter((f) => f && typeof f === "object") : [];
                if (!fields.length)
                    return fail('Parameter fields wajib diisi, mis. [{"ref":3,"value":"Budi"},{"ref":5,"value":"Jakarta"},{"ref":7,"value":true}].');
                if (fields.length > 40)
                    return fail("Maksimal 40 kolom sekali isi. Bagi jadi beberapa fill_form.");
                const ready = [];
                for (const [i, f] of fields.entries()) {
                    if (!hasTarget(f))
                        return fail(`Kolom ke-${i + 1} tidak punya ref atau selector.`);
                    if (f.value === undefined || f.value === null)
                        return fail(`Kolom ke-${i + 1} tidak punya value.`);
                    const t = await this.element(browser, { ...args, ref: f.ref, selector: f.selector }, true);
                    if (typeof t === "string")
                        return fail(`Kolom ke-${i + 1}: ${t}`);
                    const why = this.blocked(t.page);
                    if (why)
                        return fail(why);
                    if (ready.length && ready[0].t.page !== t.page)
                        return fail("Semua kolom harus ada di tab yang sama.");
                    const info = await this.fieldInfo(t.scope, t.selector);
                    const secret = info ? secretFieldReason(info) : null;
                    if (secret === "password") {
                        return fail(`Tidak ada yang diisi: ${t.label} adalah kolom password. Isi kolom lain tanpa kolom itu, lalu jalankan handoff supaya pengguna mengetik passwordnya sendiri.`);
                    }
                    if (secret === "otp") {
                        return fail(`Tidak ada yang diisi: ${t.label} adalah kolom kode OTP/verifikasi. Kode selalu diisi pengguna sendiri lewat handoff — jangan membuka Gmail, SMS, atau authenticator.`);
                    }
                    ready.push({ t, info, value: f.value });
                }
                const page = ready[0].t.page;
                this.current = page;
                const lines = [];
                let failed = 0;
                for (const { t, info, value } of ready) {
                    const sel = t.selector;
                    const type = (info?.type ?? "").toLowerCase();
                    try {
                        if (info?.tag === "select") {
                            const text = String(value);
                            const picked = await t.scope
                                .selectOption(sel, { label: text }, { timeout: 5000 })
                                .catch(() => t.scope.selectOption(sel, text, { timeout: 5000 }));
                            if (!picked.length)
                                throw new Error(`opsi "${text}" tidak ditemukan`);
                            lines.push(`✓ ${t.label}: pilih "${maskCards(text)}"`);
                        }
                        else if (type === "checkbox" || type === "radio") {
                            const on = truthy(value);
                            if (type === "radio" && !on) {
                                lines.push(`– ${t.label}: dilewati (pilihan radio tidak bisa dikosongkan; pilih opsi lain)`);
                                continue;
                            }
                            await t.scope.setChecked(sel, on, { timeout: 5000 });
                            lines.push(`✓ ${t.label}: ${on ? "dicentang" : "tidak dicentang"}`);
                        }
                        else if (type === "file") {
                            throw new Error("kolom file — pakai aksi upload");
                        }
                        else {
                            const text = String(value);
                            await t.scope.fill(sel, text, { timeout: Math.min(timeout, 10_000) });
                            lines.push(`✓ ${t.label}: ${text.length} karakter`);
                        }
                    }
                    catch (e) {
                        failed++;
                        const msg = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 160);
                        lines.push(`✗ ${t.label}: gagal (${msg})`);
                    }
                }
                const index = this.pages(browser).indexOf(page);
                let submitted = "";
                if (args.submit && !failed) {
                    const last = ready[ready.length - 1].t;
                    await last.scope.press(last.selector, "Enter", { timeout: 5000 });
                    await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => undefined);
                    const blocked = await this.leaveIfBlocked(page);
                    if (blocked)
                        return fail(blocked, { tab: index });
                    submitted = " lalu Enter";
                }
                else if (args.submit) {
                    submitted = " (Enter tidak ditekan karena ada kolom yang gagal)";
                }
                const done = ready.length - failed;
                return {
                    action,
                    ok: failed === 0,
                    text: `Mengisi ${done} dari ${ready.length} kolom di tab [${index}]${submitted}.\n${lines.join("\n")}`,
                    tab: index,
                    url: page.url(),
                    filled: done,
                };
            }
            case "hover": {
                const at = pointOf(args.x, args.y);
                if (!hasTarget(args) && at) {
                    const t = await this.target(browser, args.tab);
                    if (!t)
                        return fail("Tidak ada tab terbuka.");
                    const why = this.blocked(t.page);
                    if (why)
                        return fail(why);
                    const out = await this.pointIn(t.page, at);
                    if (out)
                        return fail(out);
                    this.current = t.page;
                    await t.page.mouse.move(at.x, at.y, { steps: 4 });
                    await sleep(400);
                    return { action, ok: true, text: `Kursor di titik (${at.x}, ${at.y}) di tab [${t.index}]. Menu/tooltip yang muncul terlihat di snapshot.`, tab: t.index };
                }
                const t = await this.element(browser, args, true);
                if (typeof t === "string")
                    return fail(t);
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                this.current = t.page;
                await t.scope.hover(t.selector, { timeout: Math.min(timeout, 10_000) });
                // Menus that open on hover need a moment
                await sleep(400);
                return { action, ok: true, text: `Kursor di atas ${t.label} di tab [${t.index}]. Menu/tooltip yang muncul terlihat di snapshot.`, tab: t.index };
            }
            case "drag": {
                const fromPoint = pointOf(args.x, args.y);
                const toPoint = pointOf(args.to_x, args.to_y);
                const hasTo = hasTarget({ ref: args.to_ref, selector: args.to_selector });
                if (!hasTarget(args) && !fromPoint)
                    return fail("Butuh yang diseret: ref/selector (atau x,y), dan tujuannya: to_ref/to_selector (atau to_x,to_y).");
                if (!hasTo && !toPoint)
                    return fail("Butuh tujuan: to_ref / to_selector (dari snapshot), atau to_x + to_y.");
                let page;
                let index;
                let from;
                let fromLabel;
                if (hasTarget(args)) {
                    const t = await this.element(browser, args, true);
                    if (typeof t === "string")
                        return fail(t);
                    page = t.page;
                    index = t.index;
                    from = await this.centerOf(t.scope, t.selector);
                    if (!from)
                        return fail(`${t.label} tidak terlihat di layar, jadi tidak bisa diseret.`);
                    fromLabel = t.label;
                }
                else {
                    const t = await this.target(browser, args.tab);
                    if (!t)
                        return fail("Tidak ada tab terbuka.");
                    page = t.page;
                    index = t.index;
                    from = fromPoint;
                    fromLabel = `titik (${fromPoint.x}, ${fromPoint.y})`;
                }
                const why = this.blocked(page);
                if (why)
                    return fail(why);
                let to;
                let toLabel;
                if (hasTo) {
                    const d = await this.element(browser, { ...args, ref: args.to_ref, selector: args.to_selector }, true);
                    if (typeof d === "string")
                        return fail(`Tujuan: ${d}`);
                    if (d.page !== page)
                        return fail("Yang diseret dan tujuannya harus ada di tab yang sama.");
                    to = await this.centerOf(d.scope, d.selector);
                    if (!to)
                        return fail(`Tujuan ${d.label} tidak terlihat di layar.`);
                    toLabel = d.label;
                }
                else {
                    const out = await this.pointIn(page, toPoint);
                    if (out)
                        return fail(out);
                    to = toPoint;
                    toLabel = `titik (${toPoint.x}, ${toPoint.y})`;
                }
                this.current = page;
                // The source may have moved while the target scrolled into view: measure it again
                if (hasTarget(args)) {
                    const t = await this.element(browser, args, true);
                    if (typeof t !== "string")
                        from = (await this.centerOf(t.scope, t.selector)) ?? from;
                }
                await page.mouse.move(from.x, from.y);
                await page.mouse.down();
                await page.mouse.move(from.x + 6, from.y + 6, { steps: 2 });
                await page.mouse.move(to.x, to.y, { steps: 12 });
                await sleep(150);
                await page.mouse.up();
                await sleep(300);
                return { action, ok: true, text: `Menyeret ${fromLabel} ke ${toLabel} di tab [${index}]. Cek hasilnya dengan snapshot.`, tab: index };
            }
            case "back":
            case "forward":
            case "reload": {
                const t = await this.target(browser, args.tab);
                if (!t)
                    return fail("Tidak ada tab terbuka.");
                this.current = t.page;
                const before = t.page.url();
                const opts = { waitUntil: "domcontentloaded", timeout };
                const res = action === "back" ? await t.page.goBack(opts) : action === "forward" ? await t.page.goForward(opts) : await t.page.reload(opts);
                if (action !== "reload" && !res && t.page.url() === before) {
                    return fail(action === "back" ? "Tidak ada halaman sebelumnya di tab ini." : "Tidak ada halaman berikutnya di tab ini.", { tab: t.index });
                }
                // A new tab starts on an empty page: going back there is not a real previous page, so step forward again
                if (action === "back" && t.page.url() === "about:blank" && before !== "about:blank") {
                    await t.page.goForward(opts).catch(() => null);
                    return fail("Tidak ada halaman sebelumnya di tab ini.", { tab: t.index });
                }
                const blocked = await this.leaveIfBlocked(t.page);
                if (blocked)
                    return fail(blocked, { tab: t.index });
                await this.closeCookieBanner(t.page);
                const d = await this.describe(t.page);
                const verb = action === "back" ? "Kembali ke" : action === "forward" ? "Maju ke" : "Memuat ulang";
                return { action, ok: true, text: `${verb} ${d.title ? `${d.title} — ` : ""}${d.url} di tab [${t.index}].`, ...d, tab: t.index };
            }
            case "press": {
                const key = String(args.key ?? "").trim();
                if (!key)
                    return fail('Parameter key wajib diisi (mis. "Enter", "Escape", "Control+L").');
                const t = await this.element(browser, args, false);
                if (typeof t === "string")
                    return fail(t);
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                this.current = t.page;
                if (t.selector)
                    await t.scope.press(t.selector, key, { timeout: 5000 });
                else
                    await t.page.keyboard.press(key);
                const blocked = await this.leaveIfBlocked(t.page);
                if (blocked)
                    return fail(blocked, { tab: t.index });
                return { action, ok: true, text: `Menekan ${key} di tab [${t.index}].`, tab: t.index };
            }
            case "close_tab": {
                const t = await this.target(browser, args.tab);
                if (!t)
                    return fail("Tidak ada tab terbuka.");
                const explicit = typeof args.tab === "number";
                if (!this.agentPages.has(t.page) && !explicit) {
                    return fail(`Tab [${t.index}] milik pengguna. Tab pengguna hanya ditutup kalau pengguna memintanya: sebut nomor tabnya (tab=${t.index}).`);
                }
                if (this.pages(browser).length <= 1)
                    return fail("Ini tab terakhir; menutupnya akan menutup browser. Biarkan terbuka.");
                const d = await this.describe(t.page);
                await t.page.close();
                this.agentPages.delete(t.page);
                if (this.current === t.page)
                    this.current = null;
                if (this.refPage === t.page)
                    this.refPage = null;
                return { action, ok: true, text: `Menutup tab [${t.index}]: ${d.title || d.url}`, ...d, tab: t.index };
            }
            case "get_text": {
                const t = await this.target(browser, args.tab);
                if (!t)
                    return fail("Tidak ada tab terbuka. Buka dulu dengan open_url.");
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                const d = await this.describe(t.page);
                const hasRef = args.ref !== undefined && args.ref !== "";
                let raw;
                let part = "";
                if (hasRef || args.selector) {
                    let scope = t.page;
                    if (hasRef) {
                        const frame = this.refFrames.get(Number(args.ref));
                        if (frame && !frame.isDetached())
                            scope = frame;
                    }
                    const sel = hasRef ? refSelector(Number(args.ref)) : String(args.selector);
                    raw = await scope
                        .innerText(sel, { timeout: 5000 })
                        .catch(async () => (await scope.textContent(sel, { timeout: 3000 }).catch(() => "")) ?? "");
                }
                else {
                    // The main part of the page (article / <main>); the whole page when that part is nearly empty
                    const r = (await t.page.evaluate(readMainText).catch(() => null));
                    const m = r && typeof r === "object" && typeof r.text === "string"
                        ? { text: r.text, main: r.main === true }
                        : { text: await t.page.innerText("body", { timeout: 5000 }).catch(() => ""), main: false };
                    raw = m.text;
                    if (m.main)
                        part = ' · bagian utama halaman (selector="body" untuk seluruh halaman)';
                    // Boxes embedded in the page (payment forms, widgets): their text follows
                    for (const { frame, label } of await this.childFrames(t.page)) {
                        const ft = await withTimeout(frame.evaluate(() => document.body?.innerText ?? ""), 2500).catch(() => "");
                        if (typeof ft === "string" && ft.trim())
                            raw += `\n\n--- isi kotak (iframe) ${label} ---\n${ft}`;
                    }
                }
                // Long pages come in parts (part=2, 3 …) instead of being cut off
                const full = maskCards(tidy(raw));
                const max = this.config.maxTextChars;
                const parts = full.length > max ? splitParts(full, max) : [full];
                const want = Math.max(1, Math.floor(numOf(args.part) ?? 1));
                if (want > parts.length)
                    return fail(`Bagian ${want} tidak ada: teks ini ${parts.length === 1 ? "hanya 1 bagian" : `hanya ${parts.length} bagian`}.`);
                let body = parts[want - 1];
                const later = parts.slice(want).reduce((n, p) => n + p.length, 0);
                const truncated = want < parts.length;
                if (truncated) {
                    const same = hasRef || args.selector ? " dengan ref/selector yang sama" : "";
                    body += `\n…[dipotong, ${later} karakter lagi — lanjutkan dengan get_text part=${want + 1}${same}]`;
                }
                if (parts.length > 1)
                    part += ` · bagian ${want} dari ${parts.length}`;
                let links = "";
                if (args.include_links) {
                    const list = await t.page
                        .$$eval("a[href]", (as) => as
                        .map((a) => [(a.innerText || a.getAttribute("aria-label") || "").trim(), a.href])
                        .filter(([txt, href]) => txt && /^https?:/.test(href))
                        .slice(0, 60))
                        .catch(() => []);
                    if (list.length)
                        links = maskCards(`\n\nLink:\n${list.map(([txt, href]) => `- ${txt.replace(/\s+/g, " ").slice(0, 80)} → ${href}`).join("\n")}`);
                }
                return {
                    action,
                    ok: true,
                    text: `# ${d.title || "(tanpa judul)"}\n${d.url} · tab [${t.index}]${part}\n\n${body || "(halaman kosong)"}${links}`,
                    ...d,
                    tab: t.index,
                    truncated,
                };
            }
            case "screenshot": {
                const t = await this.target(browser, args.tab);
                if (!t)
                    return fail("Tidak ada tab terbuka.");
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                const d = await this.describe(t.page);
                // Vision mode: numbered boxes (= refs) and a 100 px grid drawn over the page for this one picture
                let marked = "";
                const markFrames = [];
                if (args.marks) {
                    this.current = t.page;
                    const snap = await this.snapshotAll(t.page);
                    if (snap) {
                        this.setRefs(t.page, snap);
                        await withTimeout(t.page.evaluate(drawMarks, { grid: true }), 3000).catch(() => 0);
                        for (const f of new Set(snap.frames.values())) {
                            markFrames.push(f);
                            await withTimeout(f.evaluate(drawMarks, { grid: false }), 2000).catch(() => 0);
                        }
                        marked =
                            "\nKotak bernomor = nomor ref di daftar bawah; garis merah putus-putus = koordinat tiap 100 px (x ke kanan, y ke bawah, dari pojok kiri atas layar). " +
                                "Klik dengan ref=<nomor>, atau click x=<x> y=<y> untuk titik yang tidak bernomor (canvas, peta, gambar).\n\n" +
                                maskCards(formatSnapshot(snap.data, { ...d, tab: t.index }));
                    }
                }
                const unmark = async () => {
                    if (!args.marks)
                        return;
                    await withTimeout(t.page.evaluate(clearMarks), 2000).catch(() => undefined);
                    for (const f of markFrames)
                        await withTimeout(f.evaluate(clearMarks), 1500).catch(() => undefined);
                };
                let buf;
                try {
                    buf = await t.page.screenshot({ type: "png", fullPage: Boolean(args.full_page) && !args.marks, timeout, ...(args.marks ? { scale: "css" } : {}) });
                }
                catch (e) {
                    await unmark();
                    throw e;
                }
                await mkdir(this.config.screenshotDir, { recursive: true });
                const host = (() => {
                    try {
                        return new URL(d.url).hostname.replace(/[^\w.-]+/g, "_") || "page";
                    }
                    catch {
                        return "page";
                    }
                })();
                const file = path.join(this.config.screenshotDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${host}.png`);
                await writeFile(file, buf);
                let image;
                if (withImage && this.config.screenshotToModel) {
                    // Viewport-only JPEG keeps the request small for vision models.
                    // CSS pixels, so x/y read off the picture are the x/y a click needs
                    const jpg = await t.page.screenshot({ type: "jpeg", quality: 60, timeout, scale: "css" }).catch(() => null);
                    if (jpg && jpg.length < 4_000_000)
                        image = jpg.toString("base64");
                }
                await unmark();
                return {
                    action,
                    ok: true,
                    text: `Screenshot tab [${t.index}] (${d.title || d.url}) disimpan: ${file} (${Math.round(buf.length / 1024)} KB).` +
                        (image ? " Gambar layar dilampirkan untuk model." : "") +
                        (args.marks && !image ? " (Gambar tidak dikirim ke model: model ini tidak melihat gambar atau screenshotToModel mati.)" : "") +
                        marked,
                    ...d,
                    tab: t.index,
                    path: file,
                    bytes: buf.length,
                    ...(image ? { image, imageMime: "image/jpeg" } : {}),
                };
            }
            case "wait": {
                const maxS = Math.min(300, Math.max(1, Number(args.timeout_s) || 30));
                const text = String(args.text ?? "").trim();
                const gone = String(args.text_gone ?? "").trim();
                const hasEl = (args.ref !== undefined && String(args.ref).trim() !== "") || Boolean(String(args.selector ?? "").trim());
                if (!text && !gone && !hasEl) {
                    const secs = Math.min(60, Math.max(0.5, Number(args.seconds) || 2));
                    await sleep(secs * 1000, signal);
                    return { action, ok: true, text: `Menunggu ${secs} detik.` };
                }
                let page;
                let index;
                let selector = null;
                let scope = null;
                let label = "";
                if (hasEl) {
                    // Wait for an element to become visible (a ref may not exist yet on a selector-based wait)
                    const t = await this.element(browser, args, false);
                    if (typeof t === "string")
                        return fail(t);
                    ({ page, index, selector, label, scope } = t);
                }
                else {
                    const t = await this.target(browser, args.tab);
                    if (!t)
                        return fail("Tidak ada tab terbuka.");
                    ({ page, index } = t);
                }
                const why = this.blocked(page);
                if (why)
                    return fail(why);
                this.current = page;
                const started = Date.now();
                const deadline = started + maxS * 1000;
                const check = async () => {
                    if (selector)
                        return (scope ?? page).isVisible(selector).catch(() => false);
                    const body = await page.evaluate(() => document.body?.innerText ?? "").catch(() => null);
                    if (body === null)
                        return false; // navigating: try again
                    const low = body.toLowerCase();
                    return (!text || low.includes(text.toLowerCase())) && (!gone || !low.includes(gone.toLowerCase()));
                };
                const what = selector ? `${label} terlihat` : [text && `teks "${text}" muncul`, gone && `teks "${gone}" hilang`].filter(Boolean).join(" dan ");
                while (!signal?.aborted) {
                    if (await check()) {
                        const s = ((Date.now() - started) / 1000).toFixed(1);
                        return { action, ok: true, text: `Selesai menunggu: ${what} setelah ${s} detik di tab [${index}].`, tab: index };
                    }
                    if (Date.now() >= deadline)
                        break;
                    await sleep(500, signal);
                }
                if (signal?.aborted)
                    return fail("Dibatalkan.");
                return fail(`Belum terjadi setelah ${maxS} detik: ${what}. Jalankan snapshot untuk melihat keadaan halaman, atau tunggu lagi.`, { tab: index });
            }
            case "downloads": {
                let note = "";
                if (args.wait) {
                    const maxS = Math.min(600, Math.max(1, Number(args.timeout_s) || 120));
                    const ok = await this.waitDownloads(maxS, signal);
                    if (!ok)
                        note = `\nMasih ada unduhan yang belum selesai setelah ${maxS} detik.`;
                }
                if (this.folderProblem)
                    note += `\n${this.folderProblem}`;
                const list = this.downloadsList.slice(-15);
                if (!list.length) {
                    return { action, ok: true, text: `Belum ada unduhan. File dari tab agent disimpan ke ${this.show(this.agentDownloadDir())}.${note}` };
                }
                return {
                    action,
                    ok: true,
                    text: `Unduhan (folder: ${this.show(this.agentDownloadDir())}):\n${list.map((e) => this.downloadLine(e)).join("\n")}${note}`,
                    count: list.length,
                };
            }
            case "download": {
                const filename = args.filename ? String(args.filename) : undefined;
                const hasEl = (args.ref !== undefined && String(args.ref).trim() !== "") || Boolean(String(args.selector ?? "").trim());
                if (!hasEl) {
                    if (!args.url)
                        return fail("Butuh ref/selector (gambar, link, atau tombol unduh) atau url file.");
                    const t = (await this.target(browser, args.tab, true));
                    const why = this.blocked(t.page);
                    if (why)
                        return fail(why);
                    if (!/^(blob|data):/i.test(String(args.url))) {
                        try {
                            toUrl(args.url);
                        }
                        catch (e) {
                            return fail(e.message);
                        }
                    }
                    const e = await this.fetchToFile(t.page, String(args.url), filename);
                    return { action, ok: true, text: `Tersimpan: ${this.show(e.file)} (${kb(e.bytes ?? 0)}).`, path: e.file, bytes: e.bytes };
                }
                const t = await this.element(browser, args, true);
                if (typeof t === "string")
                    return fail(t);
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                this.current = t.page;
                const sel = t.selector;
                const info = await t.scope
                    .$eval(sel, (el) => {
                    const e = el;
                    const tag = el.tagName.toLowerCase();
                    const inner = tag === "picture" || tag === "figure" ? el.querySelector("img,video") : null;
                    const media = (inner ?? el);
                    const src = media.currentSrc || media.src || media.getAttribute?.("src") || "";
                    const bg = getComputedStyle(el).backgroundImage.match(/url\("?(.*?)"?\)/)?.[1] ?? "";
                    return { tag: (inner ?? el).tagName.toLowerCase(), src, href: e.href || "", bg };
                })
                    .catch(() => null);
                const media = info && ["img", "video", "audio", "source", "canvas"].includes(info.tag) ? info.src : "";
                if (info?.tag === "canvas") {
                    const data = await t.scope.$eval(sel, (c) => c.toDataURL("image/png")).catch(() => "");
                    if (!data)
                        return fail("Canvas ini tidak bisa disimpan (dilindungi website).");
                    const e = await this.fetchToFile(t.page, data, filename ?? "gambar.png");
                    return { action, ok: true, text: `Tersimpan: ${this.show(e.file)} (${kb(e.bytes ?? 0)}).`, path: e.file, bytes: e.bytes };
                }
                if (media || (info && !info.href && info.bg)) {
                    const e = await this.fetchToFile(t.page, media || info.bg, filename);
                    return { action, ok: true, text: `Tersimpan: ${this.show(e.file)} (${kb(e.bytes ?? 0)}).`, path: e.file, bytes: e.bytes };
                }
                // A link or button: click it and catch the download the site starts
                const waitDl = t.page.waitForEvent("download", { timeout: Math.min(timeout, 15_000) }).catch(() => null);
                await t.scope.click(sel, { timeout: Math.min(timeout, 10_000) });
                const dl = await waitDl;
                if (dl) {
                    const entry = this.onDownload(this.current && this.agentPages.has(this.current) ? this.current : t.page, dl);
                    await entry.done;
                    if (entry.status === "failed")
                        return fail(`Unduhan gagal: ${entry.error ?? "?"}`);
                    if (filename)
                        await this.renameEntry(entry, filename).catch(() => undefined);
                    return { action, ok: true, text: `Tersimpan: ${this.show(entry.file)} (${kb(entry.bytes ?? 0)}).`, path: entry.file, bytes: entry.bytes };
                }
                if (info?.href && /^(https?|blob|data):/i.test(info.href)) {
                    const e = await this.fetchToFile(t.page, info.href, filename);
                    return { action, ok: true, text: `Tersimpan: ${this.show(e.file)} (${kb(e.bytes ?? 0)}).`, path: e.file, bytes: e.bytes };
                }
                return fail(`Setelah klik ${t.label} tidak ada unduhan yang dimulai. Jalankan snapshot: mungkin perlu memilih format dulu atau menunggu.`);
            }
            case "upload": {
                let files;
                try {
                    files = await resolveUploads(args.files, this.uploadRoots());
                }
                catch (e) {
                    return fail(e.message);
                }
                const names = files.map((f) => path.basename(f)).join(", ");
                const hasEl = (args.ref !== undefined && String(args.ref).trim() !== "") || Boolean(String(args.selector ?? "").trim());
                if (!hasEl) {
                    const t = await this.target(browser, args.tab);
                    if (!t)
                        return fail("Tidak ada tab terbuka.");
                    const why = this.blocked(t.page);
                    if (why)
                        return fail(why);
                    this.current = t.page;
                    const inputs = t.page.locator("input[type=file]");
                    const n = await inputs.count().catch(() => 0);
                    if (!n)
                        return fail("Tidak ada kolom unggah file di halaman ini. Jalankan snapshot lalu beri ref tombol Unggah/Lampirkan.");
                    await inputs.first().setInputFiles(files, { timeout: Math.min(timeout, 10_000) });
                    return { action, ok: true, text: `Mengunggah ${files.length} file (${names}) ke tab [${t.index}].`, tab: t.index };
                }
                const t = await this.element(browser, args, true);
                if (typeof t === "string")
                    return fail(t);
                const why = this.blocked(t.page);
                if (why)
                    return fail(why);
                this.current = t.page;
                const sel = t.selector;
                const isInput = await t.scope
                    .$eval(sel, (el) => el.tagName === "INPUT" && el.type === "file")
                    .catch(() => false);
                if (isInput) {
                    await t.scope.setInputFiles(sel, files, { timeout: Math.min(timeout, 10_000) });
                }
                else {
                    // A button that opens the "choose file" window: catch it and pick the files directly (no OS dialog)
                    const chooser = t.page.waitForEvent("filechooser", { timeout: 8000 });
                    await t.scope.click(sel, { timeout: Math.min(timeout, 10_000) });
                    const fc = await chooser.catch(() => null);
                    if (!fc)
                        return fail(`Klik ${t.label} tidak membuka jendela pilih file. Coba upload tanpa ref (kolom file di halaman) atau ref lain.`);
                    await fc.setFiles(files);
                }
                return { action, ok: true, text: `Mengunggah ${files.length} file (${names}) lewat ${t.label} di tab [${t.index}].`, tab: t.index };
            }
            case "dialog": {
                const entries = [...this.pendingDialogs.entries()];
                const found = entries.find(([p]) => p === this.current) ?? entries[0];
                if (!found)
                    return fail("Tidak ada pop-up yang menunggu jawaban.");
                const [page, pd] = found;
                const accept = args.accept === true;
                this.pendingDialogs.delete(page);
                let note = "";
                try {
                    if (accept)
                        await pd.dialog.accept(pd.type === "prompt" ? String(args.text ?? pd.dialog.defaultValue()) : undefined);
                    else
                        await pd.dialog.dismiss();
                }
                catch {
                    note = " (ternyata sudah dijawab, mungkin oleh pengguna)";
                }
                this.current = page;
                // "Yakin mau keluar?" answered OK: the page now leaves, wait for the next one
                if (accept && pd.type === "beforeunload")
                    await page.waitForEvent("load", { timeout: 8000 }).catch(() => undefined);
                else
                    await sleep(250);
                await page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => undefined);
                const index = this.pages(browser).indexOf(page);
                if (page.isClosed())
                    return { action, ok: true, text: `Pop-up dijawab ${accept ? "OK" : "Batal"}${note}; tabnya tertutup.` };
                const d = await this.describe(page);
                return {
                    action,
                    ok: true,
                    text: `Pop-up ${dialogKind(pd.type)} dijawab ${accept ? "OK" : "Batal"}${note} di tab [${index}] · sekarang di ${d.title ? `${d.title} — ` : ""}${d.url}`,
                    ...d,
                    tab: index,
                };
            }
            case "extract_table": {
                const fmt = String(args.format ?? "xlsx").toLowerCase() === "csv" ? "csv" : "xlsx";
                const maxRows = 5000;
                const hasEl = (args.ref !== undefined && String(args.ref).trim() !== "") || Boolean(String(args.selector ?? "").trim());
                let page;
                let index;
                let cands = [];
                if (hasEl) {
                    const t = await this.element(browser, args, true);
                    if (typeof t === "string")
                        return fail(t);
                    const why = this.blocked(t.page);
                    if (why)
                        return fail(why);
                    ({ page, index } = t);
                    cands = await t.scope.$eval(t.selector, tablesIn, maxRows).catch(() => []);
                    if (!Array.isArray(cands) || !cands.length) {
                        return fail(`Di ${t.label} tidak ada tabel atau daftar berulang. Jalankan extract_table tanpa ref untuk melihat tabel yang ada.`);
                    }
                }
                else {
                    const t = await this.target(browser, args.tab);
                    if (!t)
                        return fail("Tidak ada tab terbuka. Buka dulu dengan open_url.");
                    const why = this.blocked(t.page);
                    if (why)
                        return fail(why);
                    ({ page, index } = t);
                    const found = await withTimeout(page.evaluate(tablesIn, { maxRows }), 8000).catch(() => []);
                    cands = Array.isArray(found) ? found : [];
                    for (const { frame, label } of await this.childFrames(page)) {
                        const sub = await withTimeout(frame.evaluate(tablesIn, { maxRows }), 4000).catch(() => []);
                        if (Array.isArray(sub))
                            cands.push(...sub.map((c) => ({ ...c, label: c.label || `iframe ${label}` })));
                    }
                    if (!cands.length) {
                        return fail("Tidak ada tabel atau daftar berulang di halaman ini. Kalau datanya baru muncul setelah scroll / klik, lakukan itu dulu; atau beri ref bagian halamannya.");
                    }
                    const choice = Number(args.table);
                    if (Number.isInteger(choice) && choice >= 1) {
                        if (!cands[choice - 1])
                            return fail(`Tabel ${choice} tidak ada (ada ${cands.length}).`);
                        cands = [cands[choice - 1]];
                    }
                    else if (cands.length > 1) {
                        this.current = page;
                        return {
                            action,
                            ok: true,
                            text: maskCards(`Ada ${cands.length} tabel di halaman — jalankan extract_table lagi dengan table=<nomor>:\n${cands.map((c, i) => describeTable(c, i + 1)).join("\n")}`),
                            tables: cands.length,
                            tab: index,
                        };
                    }
                }
                this.current = page;
                const c = cands[0];
                const rows = tableRows(c, o.lang).map((r) => r.map((x) => maskCards(x)));
                const hasHead = c.header || c.kind === "list";
                const host = siteName(hostOf(page.url())) || "halaman";
                const base = safeFileName(String(args.filename || c.label || `tabel ${host}`).slice(0, 80), "tabel").replace(/\.(xlsx|csv)$/i, "");
                const dir = await this.readyDownloadDir(this.agentDownloadDir());
                const file = uniquePath(dir, `${base}.${fmt}`, this.reserved);
                const idPage = (await page.evaluate(() => /^id\b/i.test(document.documentElement.lang || "")).catch(() => false)) === true;
                const data = fmt === "csv"
                    ? Buffer.from(toCsv(rows), "utf8")
                    : writeXlsx(rows, { header: hasHead, sheet: c.label || host, decimalComma: idPage || /\.id$/.test(host) });
                await writeFile(file, data);
                this.downloadsList.push({ file, url: page.url(), status: "done", bytes: data.length, agent: true, page, done: Promise.resolve() });
                const dataRows = rows.length - (hasHead ? 1 : 0);
                const cut = c.totalRows > c.rows.length ? ` (halaman punya ${c.totalRows}; maks ${maxRows})` : "";
                const listNote = c.kind === "list" ? "\nIni daftar berulang (kartu): kolomnya mengikuti urutan teks di tiap kartu, ditambah kolom Link." : "";
                return {
                    action,
                    ok: true,
                    text: `Tabel disimpan: ${this.show(file)} · ${dataRows} baris × ${rows[0]?.length ?? 0} kolom${cut}.\nPratinjau:\n${previewTable(rows)}${listNote}`,
                    path: file,
                    rows: dataRows,
                    tab: index,
                };
            }
            case "handoff": {
                const reason = String(args.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || "langkah yang butuh kamu (login / captcha / kode)";
                const t = await this.target(browser, args.tab).catch(() => null);
                if (t)
                    await t.page.bringToFront().catch(() => undefined);
                const where = t ? ` (tab [${t.index}])` : "";
                // The user sees the page title, not the internal tab number
                const title = t ? ((await t.page.title().catch(() => "")) || hostOf(t.page.url())).replace(/\s+/g, " ").slice(0, 60) : "";
                const shown = title ? ` (“${title}”)` : "";
                if (!o.ask) {
                    return fail(`Tidak bisa menunggu pengguna di sini. Minta pengguna menyelesaikan ini di browser${where}: ${reason}. Setelah itu berhenti dan tunggu balasan pengguna.`);
                }
                const en = o.lang === "en";
                const go = en ? "Continue" : "Lanjutkan";
                const answers = await o.ask([
                    {
                        id: "q1",
                        question: en
                            ? `Please finish this in the browser yourself${shown}: ${reason}. Click Continue when you're done.`
                            : `Selesaikan dulu di browser${shown}: ${reason}. Klik Lanjutkan kalau sudah.`,
                        options: [
                            { label: go, description: en ? "Done, the agent can go on" : "Sudah selesai, agent boleh lanjut" },
                            { label: en ? "Cancel" : "Batalkan", description: en ? "Stop this browser task" : "Hentikan tugas browser ini" },
                        ],
                        allowCustom: false,
                    },
                ]);
                if (answers?.[0]?.selected?.includes(go)) {
                    return { action, ok: true, text: "Pengguna sudah menyelesaikannya. Jalankan snapshot untuk melihat halaman sekarang, lalu lanjutkan tugas." };
                }
                return fail("Pengguna membatalkan atau tidak menjawab. Jangan coba lagi; laporkan ke pengguna dan berhenti di sini.");
            }
        }
        return fail(`Aksi ${action} tidak ditangani.`);
    }
}
