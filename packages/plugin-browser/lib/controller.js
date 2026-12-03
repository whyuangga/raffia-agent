/**
 * Drives the user's own desktop browser through the Chrome DevTools Protocol.
 * Raffia connects to a browser that is already running (or launches one with a
 * dedicated profile) — it never downloads its own Chromium.
 */
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_PROFILE_DIR, launchBrowser, probeCdp } from "./launcher.js";
import { collectSnapshot, formatSnapshot, refSelector } from "./snapshot.js";
export const READ_ONLY_ACTIONS = ["status", "list_tabs", "snapshot", "get_text", "screenshot", "scroll"];
export const RISKY_ACTIONS = ["launch", "open_url", "navigate", "click", "type", "press", "close_tab"];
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
        browserPath: str(c.browserPath, ""),
        userDataDir: str(c.userDataDir, DEFAULT_PROFILE_DIR),
        screenshotDir: str(c.screenshotDir, path.join(os.homedir(), ".raffia", "screenshots")),
        maxTextChars: num(c.maxTextChars, 8000, 500, 100_000),
        timeoutMs: num(c.timeoutMs, 20_000, 1000, 120_000),
        maxSnapshotElements: num(c.maxSnapshotElements, 150, 20, 1000),
        screenshotToModel: c.screenshotToModel !== false,
        allowHosts: Array.isArray(c.allowHosts)
            ? c.allowHosts.filter((h) => typeof h === "string" && Boolean(h.trim())).map((h) => h.trim().toLowerCase())
            : [],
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
export function normalizeUrl(raw, allowHosts = []) {
    let s = String(raw ?? "").trim();
    if (!s)
        throw new Error("Parameter url wajib diisi.");
    if (s === "about:blank")
        return s;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s))
        s = `https://${s}`;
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
    if (allowHosts.length) {
        const host = u.hostname.toLowerCase();
        if (!allowHosts.some((h) => host === h || host.endsWith(`.${h}`))) {
            throw new Error(`Host ${host} tidak ada di daftar allowHosts plugin.`);
        }
    }
    return u.href;
}
function tidy(text) {
    return text
        .replace(/[ \t\f\v\u00a0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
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
    constructor(config, connectFn = defaultConnect) {
        this.config = config;
        this.connectFn = connectFn;
    }
    /** Disconnect (never closes the user's browser or their tabs). */
    async dispose() {
        const b = this.browser;
        this.browser = null;
        this.current = null;
        if (b)
            await b.close().catch(() => undefined);
    }
    /** Run one action; actions are serialised so tab bookkeeping stays consistent. */
    run(args, opts = {}) {
        const o = opts instanceof AbortSignal ? { signal: opts } : opts;
        const next = this.queue.then(() => this.exec(args, o.signal, o.withImage === true));
        this.queue = next.catch(() => undefined);
        return next;
    }
    help(reason) {
        return (`Browser tidak terhubung ke ${this.config.cdpUrl}: ${reason}\n` +
            "Cara menyambungkan:\n" +
            "• Minta aku menjalankan aksi browser \"launch\" (membuka Chrome/Edge/Brave dengan profil khusus Raffia), atau\n" +
            "• Jalankan sendiri: scripts/launch-chrome.sh (macOS/Linux) atau scripts/launch-chrome.ps1 (Windows), atau\n" +
            "  chrome --remote-debugging-port=9222 --user-data-dir=~/.raffia-chrome-profile\n" +
            "• Atau aktifkan autoLaunch di Settings → Plugins → Raffia Browser → Konfigurasi.");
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
            await launchBrowser({
                cdpUrl: this.config.cdpUrl,
                browserPath: this.config.browserPath || undefined,
                userDataDir: this.config.userDataDir,
            });
            this.browser = await connectOnce();
        }
        return this.browser;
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
    async exec(args, signal, withImage = false) {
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
        // Actions that do not need an existing connection.
        if (action === "status") {
            const version = await probeCdp(this.config.cdpUrl);
            if (!version)
                return fail(this.help("tidak ada yang menjawab di port CDP"));
            const b = await this.connect().catch(() => null);
            const n = b ? this.pages(b).length : 0;
            return { action, ok: true, text: `Terhubung ke ${version} di ${this.config.cdpUrl} · ${n} tab terbuka.`, tabs: n };
        }
        if (action === "launch") {
            const url = args.url ? normalizeUrl(args.url, this.config.allowHosts) : undefined;
            const already = await probeCdp(this.config.cdpUrl);
            if (already) {
                if (url)
                    return this.exec({ ...args, action: "open_url" }, signal);
                return { action, ok: true, text: `Browser sudah berjalan (${already}) di ${this.config.cdpUrl}.` };
            }
            try {
                const r = await launchBrowser({
                    cdpUrl: this.config.cdpUrl,
                    browserPath: this.config.browserPath || undefined,
                    userDataDir: this.config.userDataDir,
                    url,
                });
                return {
                    action,
                    ok: true,
                    text: `Membuka ${path.basename(r.executable)} (${r.version}) dengan profil ${this.config.userDataDir}${url ? ` → ${url}` : ""}.`,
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
            switch (action) {
                case "list_tabs": {
                    const pages = this.pages(browser);
                    if (!pages.length)
                        return { action, ok: true, text: "(tidak ada tab terbuka)", tabs: 0 };
                    const cur = this.current;
                    const lines = await Promise.all(pages.map(async (p, i) => {
                        const { title, url } = await this.describe(p);
                        return `${p === cur ? "*" : " "}${i}: ${title ? `${title} — ` : ""}${url}`;
                    }));
                    return { action, ok: true, text: lines.join("\n"), tabs: pages.length };
                }
                case "open_url": {
                    const url = normalizeUrl(args.url, this.config.allowHosts);
                    const page = await (await this.context(browser)).newPage();
                    this.current = page;
                    await page.goto(url, { timeout, waitUntil: "domcontentloaded" });
                    await page.bringToFront().catch(() => undefined);
                    const d = await this.describe(page);
                    const index = this.pages(browser).indexOf(page);
                    return { action, ok: true, text: `Membuka tab baru [${index}]: ${d.title ? `${d.title} — ` : ""}${d.url}`, ...d, tab: index };
                }
                case "navigate": {
                    const url = normalizeUrl(args.url, this.config.allowHosts);
                    const t = (await this.target(browser, args.tab, true));
                    this.current = t.page;
                    await t.page.goto(url, { timeout, waitUntil: "domcontentloaded" });
                    const d = await this.describe(t.page);
                    return { action, ok: true, text: `Tab [${t.index}] → ${d.title ? `${d.title} — ` : ""}${d.url}`, ...d, tab: t.index };
                }
                case "click": {
                    const t = await this.element(browser, args, true);
                    if (typeof t === "string")
                        return fail(t);
                    this.current = t.page;
                    const before = t.page.url();
                    await t.page.click(t.selector, { timeout: Math.min(timeout, 10_000) });
                    await t.page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => undefined);
                    const d = await this.describe(t.page);
                    const moved = d.url !== before ? ` · pindah ke ${d.title ? `${d.title} — ` : ""}${d.url}` : ` · masih di ${d.url}`;
                    return { action, ok: true, text: `Klik ${t.label} di tab [${t.index}]${moved}`, ...d, tab: t.index };
                }
                case "scroll": {
                    const t = await this.element(browser, args, false);
                    if (typeof t === "string")
                        return fail(t);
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
                    this.current = t.page;
                    const d = await this.describe(t.page);
                    const data = await t.page.evaluate(collectSnapshot, this.config.maxSnapshotElements);
                    this.refPage = t.page;
                    this.refLabels = new Map(data.items.map((i) => [i.ref, `${i.role}${i.name ? ` "${i.name.slice(0, 40)}"` : ""}`]));
                    return {
                        action,
                        ok: true,
                        text: formatSnapshot(data, { ...d, tab: t.index }),
                        ...d,
                        tab: t.index,
                        elements: data.items.length,
                    };
                }
                case "type": {
                    const t = await this.element(browser, args, true);
                    if (typeof t === "string")
                        return fail(t);
                    const selector = t.selector;
                    const text = String(args.text ?? "");
                    this.current = t.page;
                    const tag = await Promise.resolve()
                        .then(() => t.page.$eval(selector, (el) => el.tagName.toLowerCase(), undefined))
                        .catch(() => "");
                    let how = `Mengetik ${text.length} karakter ke ${t.label}`;
                    if (tag === "select") {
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
                    this.current = t.page;
                    if (t.selector)
                        await t.page.press(t.selector, key, { timeout: 5000 });
                    else
                        await t.page.keyboard.press(key);
                    return { action, ok: true, text: `Menekan ${key} di tab [${t.index}].`, tab: t.index };
                }
                case "close_tab": {
                    const t = await this.target(browser, args.tab);
                    if (!t)
                        return fail("Tidak ada tab terbuka.");
                    const d = await this.describe(t.page);
                    await t.page.close();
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
                    const d = await this.describe(t.page);
                    const sel = args.ref !== undefined && args.ref !== "" ? refSelector(Number(args.ref)) : args.selector ? String(args.selector) : "body";
                    const raw = await t.page
                        .innerText(sel, { timeout: 5000 })
                        .catch(async () => (await t.page.textContent(sel, { timeout: 3000 }).catch(() => "")) ?? "");
                    let body = tidy(raw);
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
                            links = `\n\nLink:\n${list.map(([txt, href]) => `- ${txt.replace(/\s+/g, " ").slice(0, 80)} → ${href}`).join("\n")}`;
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
            }
        }
        catch (e) {
            const msg = e?.message ?? String(e);
            if (!browser.isConnected()) {
                this.browser = null;
                return fail(this.help(msg.split("\n")[0]));
            }
            if (/Timeout .*exceeded/i.test(msg) && (action === "click" || action === "type" || action === "press")) {
                const what = args.ref !== undefined ? `ref ${args.ref}` : `"${args.selector}"`;
                return fail(`Elemen ${what} tidak ditemukan/tidak bisa diklik dalam batas waktu. Jalankan snapshot lalu pakai ref yang baru.`);
            }
            return fail(`Aksi ${action} gagal: ${msg.split("\n")[0]}`);
        }
        return fail(`Aksi ${action} tidak ditangani.`);
    }
}
