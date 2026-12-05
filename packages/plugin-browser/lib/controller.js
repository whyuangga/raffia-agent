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
import { DOWNLOAD_SUBDIR, displayPath, ensureDir, extForMime, nameFromDisposition, nameFromUrl, resolveUploads, safeFileName, uniquePath, } from "./files.js";
import { launchBrowser, probeCdp } from "./launcher.js";
import { DEFAULT_BLOCKED_HOSTS, blockedBy, cleanHosts, hostOf, maskCards, secretFieldReason } from "./safety.js";
import { collectSnapshot, formatSnapshot, refSelector } from "./snapshot.js";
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
];
export const RISKY_ACTIONS = ["launch", "open_url", "navigate", "click", "type", "press", "close_tab", "download", "upload"];
export const ACTIONS = [...READ_ONLY_ACTIONS, ...RISKY_ACTIONS];
export function isRiskyAction(action) {
    return RISKY_ACTIONS.includes(String(action));
}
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
    };
}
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
    /** Agent replies that used the browser and are still running */
    activeTurns = new Set();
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
            if (this.current === p)
                this.current = null;
        });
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
            const s = await p.context().newCDPSession(p);
            await s.send("Emulation.setFocusEmulationEnabled", { enabled: true });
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
    /** Close an agent tab unless it is downloading; a "leave site?" prompt keeps it open (Playwright dismisses it). */
    async closeAgentPage(p) {
        if (p.isClosed())
            return false;
        if (this.downloadsList.some((d) => d.page === p && d.status === "downloading"))
            return false;
        const pages = this.browser ? this.pages(this.browser) : [];
        if (pages.length <= 1)
            return false; // never close the last tab: that would quit the browser
        await p.close({ runBeforeUnload: true }).catch(() => undefined);
        await sleep(300);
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
            const exists = await page.$(selector).catch(() => null);
            if (!exists)
                return `ref ${n} sudah tidak ada di halaman (halaman berubah). Jalankan snapshot lagi.`;
            return { page, index, selector, label: `ref ${n}${this.refLabels.get(n) ? ` (${this.refLabels.get(n)})` : ""}` };
        }
        const selector = String(args.selector ?? "").trim();
        if (!selector && required) {
            return 'Butuh ref (dari snapshot) atau selector (CSS, text=Masuk, role=button[name="Kirim"]).';
        }
        const t = await this.target(browser, args.tab);
        if (!t)
            return "Tidak ada tab terbuka.";
        return { ...t, selector: selector || null, label: selector ? `"${selector}"` : "" };
    }
    // ---------- downloads ----------
    agentDownloadDir() {
        return this.workspaceDir ? path.join(this.workspaceDir, DOWNLOAD_SUBDIR) : this.config.downloadDir;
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
        const dir = agent ? this.agentDownloadDir() : path.join(os.homedir(), "Downloads");
        const name = safeFileName(d.suggestedFilename?.() || nameFromUrl(d.url()) || "unduhan");
        const file = uniquePath(dir, name, this.reserved);
        this.reserved.add(file);
        const entry = { file, url: d.url(), status: "downloading", agent, page, done: Promise.resolve() };
        entry.done = (async () => {
            try {
                await ensureDir(dir);
                await d.saveAs(file);
                entry.bytes = (await stat(file)).size;
                entry.status = "done";
            }
            catch (e) {
                entry.status = "failed";
                entry.error = (await d.failure().catch(() => null)) || (e?.message ?? String(e)).split("\n")[0];
            }
            finally {
                this.reserved.delete(file);
            }
        })();
        this.byDownload.set(d, entry);
        this.downloadsList.push(entry);
        if (this.downloadsList.length > 30)
            this.downloadsList.splice(0, this.downloadsList.length - 30);
        return entry;
    }
    downloadLine(e) {
        const where = e.agent ? "" : " (dari tab pengguna, ke folder Downloads)";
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
        const dir = await ensureDir(this.agentDownloadDir());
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
    // ---------- actions ----------
    async exec(args, o) {
        const { signal } = o;
        const withImage = o.withImage === true;
        const action = String(args.action ?? "");
        const fail = (text, extra = {}) => ({ action, ok: false, text, ...extra });
        if (!ACTIONS.includes(action)) {
            return fail(`Aksi tidak dikenal: "${args.action}". Pilihan: ${ACTIONS.join(", ")}.`);
        }
        if (this.config.readOnly && isRiskyAction(action)) {
            return fail(`Plugin browser dalam mode read-only; aksi "${action}" dimatikan.`);
        }
        if (signal?.aborted)
            return fail("Dibatalkan.");
        const timeout = this.config.timeoutMs;
        const toUrl = (raw) => normalizeUrl(raw, this.config.allowHosts, this.config.blockHosts);
        // Actions that do not need an existing connection.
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
            return await this.act(browser, action, args, o, fail, timeout, toUrl, withImage);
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
                const d = await this.describe(t.page);
                return { action, ok: true, text: `Tab [${t.index}] → ${d.title ? `${d.title} — ` : ""}${d.url}`, ...d, tab: t.index };
            }
            case "click": {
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
                await t.page.click(t.selector, { timeout: Math.min(timeout, 10_000) });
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
                return { action, ok: true, text: `Klik ${t.label} di tab [${t.index}]${moved}`, ...d, tab: index };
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
                    await t.page.locator(t.selector).first().scrollIntoViewIfNeeded({ timeout: 5000 });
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
                const d = await this.describe(t.page);
                const data = await t.page.evaluate(collectSnapshot, this.config.maxSnapshotElements);
                this.refPage = t.page;
                this.refLabels = new Map(data.items.map((i) => [i.ref, maskCards(`${i.role}${i.name ? ` "${i.name.slice(0, 40)}"` : ""}`)]));
                return {
                    action,
                    ok: true,
                    text: maskCards(formatSnapshot(data, { ...d, tab: t.index })),
                    ...d,
                    tab: t.index,
                    elements: data.items.length,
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
                const info = await Promise.resolve()
                    .then(() => t.page.$eval(selector, (el) => {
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
                    const picked = await t.page
                        .selectOption(selector, { label: text }, { timeout: 5000 })
                        .catch(() => t.page.selectOption(selector, text, { timeout: 5000 }));
                    how = `Memilih "${text}" di ${t.label}${picked.length ? "" : " (opsi tidak ditemukan)"}`;
                }
                else {
                    await t.page.fill(selector, text, { timeout: Math.min(timeout, 10_000) });
                }
                if (args.submit) {
                    await t.page.press(selector, "Enter", { timeout: 5000 });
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
                    await t.page.press(t.selector, key, { timeout: 5000 });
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
                const sel = args.ref !== undefined && args.ref !== "" ? refSelector(Number(args.ref)) : args.selector ? String(args.selector) : "body";
                const raw = await t.page
                    .innerText(sel, { timeout: 5000 })
                    .catch(async () => (await t.page.textContent(sel, { timeout: 3000 }).catch(() => "")) ?? "");
                let body = maskCards(tidy(raw));
                const max = this.config.maxTextChars;
                const truncated = body.length > max;
                if (truncated)
                    body = `${body.slice(0, max)}\n…[dipotong, ${body.length - max} karakter lagi]`;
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
                    text: `# ${d.title || "(tanpa judul)"}\n${d.url} · tab [${t.index}]\n\n${body || "(halaman kosong)"}${links}`,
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
                const buf = await t.page.screenshot({ type: "png", fullPage: Boolean(args.full_page), timeout });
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
                    const jpg = await t.page.screenshot({ type: "jpeg", quality: 60, timeout }).catch(() => null);
                    if (jpg && jpg.length < 4_000_000)
                        image = jpg.toString("base64");
                }
                return {
                    action,
                    ok: true,
                    text: `Screenshot tab [${t.index}] (${d.title || d.url}) disimpan: ${file} (${Math.round(buf.length / 1024)} KB).` +
                        (image ? " Gambar layar dilampirkan untuk model." : ""),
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
                let label = "";
                if (hasEl) {
                    // Wait for an element to become visible (a ref may not exist yet on a selector-based wait)
                    const t = await this.element(browser, args, false);
                    if (typeof t === "string")
                        return fail(t);
                    ({ page, index, selector, label } = t);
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
                        return page.isVisible(selector).catch(() => false);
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
                const list = this.downloadsList.slice(-15);
                if (!list.length) {
                    return { action, ok: true, text: `Belum ada unduhan. File dari tab agent disimpan ke ${this.show(this.agentDownloadDir())}.` };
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
                const info = await t.page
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
                    const data = await t.page.$eval(sel, (c) => c.toDataURL("image/png")).catch(() => "");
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
                await t.page.click(sel, { timeout: Math.min(timeout, 10_000) });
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
                    files = await resolveUploads(args.files, this.workspaceDir ? [this.workspaceDir] : []);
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
                const isInput = await t.page
                    .$eval(sel, (el) => el.tagName === "INPUT" && el.type === "file")
                    .catch(() => false);
                if (isInput) {
                    await t.page.setInputFiles(sel, files, { timeout: Math.min(timeout, 10_000) });
                }
                else {
                    // A button that opens the "choose file" window: catch it and pick the files directly (no OS dialog)
                    const chooser = t.page.waitForEvent("filechooser", { timeout: 8000 });
                    await t.page.click(sel, { timeout: Math.min(timeout, 10_000) });
                    const fc = await chooser.catch(() => null);
                    if (!fc)
                        return fail(`Klik ${t.label} tidak membuka jendela pilih file. Coba upload tanpa ref (kolom file di halaman) atau ref lain.`);
                    await fc.setFiles(files);
                }
                return { action, ok: true, text: `Mengunggah ${files.length} file (${names}) lewat ${t.label} di tab [${t.index}].`, tab: t.index };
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
