/**
 * Browser plugin, part 2: downloads into the work folder, wait, upload, "Ambil alih sebentar" (handoff),
 * tidy tabs, browser choice (Helium), card masking, blocked sites and keep-working-in-background.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import {
  BrowserController,
  normalizeConfig,
  preExecuteGate,
  isRiskyAction,
  createBrowserTool,
  candidatesFor,
  kindOfExecutable,
  profileDirFor,
  findBrowser,
  KEEP_ACTIVE_FLAGS,
  DEFAULT_BLOCKED_HOSTS,
  blockedBy,
  hostOf,
  maskCards,
  secretFieldReason,
  safeFileName,
  uniquePath,
  nameFromDisposition,
  resolveUploads,
  folderSetting,
  type AskFn,
} from "@raffia/dsh-browser";
import { externalTools } from "../src/external_tools.js";

type Listener = (...a: any[]) => unknown;

/** Fake CDP browser with events (new tabs, downloads), openers and file inputs. */
function fakeBrowser(tabs: { title: string; url: string; text?: string; field?: Record<string, string> }[] = []) {
  const log: string[] = [];
  const ctxListeners: Record<string, Listener[]> = {};
  const makePage = (t: { title: string; url: string; text?: string; field?: Record<string, string> }, opener: unknown = null) => {
    let url = t.url;
    let text = t.text ?? "";
    let closed = false;
    const listeners: Record<string, Listener[]> = {};
    const page: any = {
      title: async () => t.title,
      url: () => url,
      isClosed: () => closed,
      opener: async () => opener,
      on: (ev: string, fn: Listener) => void (listeners[ev] ??= []).push(fn),
      emit: (ev: string, ...a: unknown[]) => (listeners[ev] ?? []).forEach((f) => f(...a)),
      setText: (s: string) => void (text = s),
      evaluate: async (fn: unknown) => (String(fn).includes("innerText") ? text : false),
      goto: async (u: string) => {
        log.push(`goto ${u}`);
        url = u;
      },
      goBack: async () => {
        log.push("back");
        url = "https://example.com/";
      },
      bringToFront: async () => void log.push("front"),
      click: async (sel: string) => void log.push(`click ${sel}`),
      fill: async (sel: string, v: string) => void log.push(`fill ${sel}=${v}`),
      press: async (sel: string, k: string) => void log.push(`press ${sel} ${k}`),
      keyboard: { press: async (k: string) => void log.push(`key ${k}`) },
      waitForLoadState: async () => undefined,
      innerText: async () => text,
      textContent: async () => text,
      isVisible: async () => false,
      $eval: async () => {
        if (t.field) return { tag: "input", type: "", autocomplete: "", name: "", id: "", label: "", ...t.field };
        throw new Error("no element");
      },
      $$eval: async () => [],
      screenshot: async () => Buffer.from("png-bytes"),
      locator: () => ({
        count: async () => 1,
        first: () => ({ setInputFiles: async (f: string[]) => void log.push(`files ${f.map((x) => path.basename(x)).join(",")}`) }),
      }),
      context: () => context,
      close: async () => {
        closed = true;
        log.push(`close ${url}`);
        const i = pages.indexOf(page);
        if (i >= 0) pages.splice(i, 1);
        (listeners.close ?? []).forEach((f) => f());
      },
    };
    return page;
  };
  const pages: any[] = tabs.map((t) => makePage(t));
  const context: any = {
    pages: () => pages,
    on: (ev: string, fn: Listener) => void (ctxListeners[ev] ??= []).push(fn),
    newPage: async () => {
      const p = makePage({ title: "New", url: "about:blank" });
      pages.push(p);
      (ctxListeners.page ?? []).forEach((f) => f(p));
      return p;
    },
    newCDPSession: async () => ({ send: async (m: string) => void log.push(`cdp ${m}`) }),
    request: { get: async () => ({ ok: () => true }) },
  };
  /** A link in `from` opened a new tab (target=_blank). */
  const popup = async (from: unknown, url: string) => {
    const p = makePage({ title: "Popup", url }, from);
    pages.push(p);
    (ctxListeners.page ?? []).forEach((f) => f(p));
    await new Promise((r) => setTimeout(r, 5));
    return p;
  };
  const browser = {
    isConnected: () => true,
    on: () => undefined,
    close: async () => undefined,
    contexts: () => [context],
    newContext: async () => context,
  } as unknown as Browser;
  return { browser, log, pages, popup };
}

/** A fake Playwright Download that writes `body` on saveAs. */
function fakeDownload(name: string, body = "isi file", fail = false) {
  return {
    suggestedFilename: () => name,
    url: () => `https://example.com/${name}`,
    saveAs: async (p: string) => {
      if (fail) throw new Error("canceled");
      writeFileSync(p, body);
    },
    failure: async () => (fail ? "canceled" : null),
  };
}

let tmp: string;
let ws: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "raffia-br2-"));
  ws = path.join(tmp, "ws");
  mkdirSync(ws);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const ctl = (b: Browser, extra: Record<string, unknown> = {}) =>
  new BrowserController(normalizeConfig({ screenshotDir: path.join(tmp, "shots"), downloadDir: path.join(tmp, "dl"), ...extra }), async () => b);

describe("browser choice (Helium) and keep-active flags", () => {
  const win = { platform: "win32" as const, home: "C:\\Users\\w", env: { PROGRAMFILES: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\w\\AppData\\Local" } };
  const lin = { platform: "linux" as const, home: "/home/w", env: { PATH: "/usr/bin" } };

  it("knows where Helium is installed on Windows and Linux", () => {
    expect(candidatesFor("helium", win)).toEqual([
      "C:\\Program Files\\imput\\Helium\\Application\\chrome.exe",
      "C:\\Users\\w\\AppData\\Local\\imput\\Helium\\Application\\chrome.exe",
    ]);
    const l = candidatesFor("helium", lin);
    expect(l).toContain("/usr/bin/helium");
    expect(l).toContain("/opt/helium/helium-wrapper");
    expect(l).toContain("/var/lib/flatpak/exports/bin/net.imput.helium");
  });

  it("finds the chosen browser; auto prefers Chrome, then Edge, Brave, Helium; a custom path wins", () => {
    const have = new Set(["/usr/bin/helium", "/usr/bin/brave-browser"]);
    const exists = (p: string) => have.has(p);
    expect(findBrowser("auto", undefined, exists, lin)).toBe("/usr/bin/brave-browser");
    expect(findBrowser("helium", undefined, exists, lin)).toBe("/usr/bin/helium");
    expect(findBrowser("edge", undefined, exists, lin)).toBeNull();
    have.add("/opt/my/chrome");
    expect(findBrowser("helium", "/opt/my/chrome", exists, lin)).toBe("/opt/my/chrome");
    // Helium's Windows binary is called chrome.exe: the folder tells it apart
    expect(kindOfExecutable("C:\\Users\\w\\AppData\\Local\\imput\\Helium\\Application\\chrome.exe")).toBe("helium");
    expect(kindOfExecutable("/usr/bin/microsoft-edge")).toBe("edge");
    expect(kindOfExecutable("/usr/bin/chromium")).toBe("chrome");
  });

  it("keeps a separate Raffia profile per browser (Chrome keeps the old folder)", () => {
    expect(profileDirFor("chrome", "/h")).toBe(path.join("/h", ".raffia-chrome-profile"));
    expect(profileDirFor("helium", "/h")).toBe(path.join("/h", ".raffia-helium-profile"));
    expect(normalizeConfig({ browser: "Helium" }).browser).toBe("helium");
    expect(normalizeConfig({ browser: "firefox" }).browser).toBe("auto");
  });

  it("starts the browser with flags that keep pages running in the background", () => {
    expect(KEEP_ACTIVE_FLAGS).toEqual([
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
    ]);
    expect(normalizeConfig({}).keepActiveInBackground).toBe(true);
  });

  it("tells agent tabs they have focus (works while minimized)", async () => {
    const { browser, log } = fakeBrowser([{ title: "A", url: "https://a.test" }]);
    const c = ctl(browser);
    await c.run({ action: "open_url", url: "example.com" });
    await new Promise((r) => setTimeout(r, 5));
    expect(log).toContain("cdp Emulation.setFocusEmulationEnabled");
  });
});

describe("safety: blocked sites, card numbers, password/OTP fields", () => {
  it("blocks Indonesian internet banking by default, subdomains included", () => {
    expect(DEFAULT_BLOCKED_HOSTS).toContain("klikbca.com");
    expect(blockedBy("ibank.klikbca.com", DEFAULT_BLOCKED_HOSTS)).toBe("klikbca.com");
    expect(blockedBy("notklikbca.com", DEFAULT_BLOCKED_HOSTS)).toBeNull();
    expect(hostOf("https://IB.Bank.co.id:443/x")).toBe("ib.bank.co.id");
    expect(normalizeConfig({ blockHosts: [] }).blockHosts).toEqual([]);
    expect(normalizeConfig({ blockHosts: ["https://www.Example.com/path", " "] }).blockHosts).toEqual(["example.com"]);
  });

  it("Settings shows the same default blocked list as the plugin", () => {
    const ui = readFileSync(path.join(__dirname, "../../web/src/components/settings/BuiltinSettings.tsx"), "utf8");
    const list = [...ui.split("BROWSER_BLOCKED_DEFAULT = [")[1].split("]")[0].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(list).toEqual(DEFAULT_BLOCKED_HOSTS);
  });

  it("masks real card numbers only (Luhn), leaving phone numbers and order ids", () => {
    expect(maskCards("Kartu 4111 1111 1111 1111 exp 12/29")).toBe("Kartu •••• exp 12/29");
    expect(maskCards("5500-0000-0000-0004")).toBe("••••");
    expect(maskCards("HP 0812 3456 7890 · pesanan 1234567890123")).toBe("HP 0812 3456 7890 · pesanan 1234567890123");
  });

  it("recognises password and OTP fields", () => {
    const f = (x: Record<string, string>) => ({ tag: "input", type: "text", autocomplete: "", name: "", id: "", label: "", ...x });
    expect(secretFieldReason(f({ type: "password" }))).toBe("password");
    expect(secretFieldReason(f({ autocomplete: "one-time-code" }))).toBe("otp");
    expect(secretFieldReason(f({ name: "otp_code" }))).toBe("otp");
    expect(secretFieldReason(f({ label: "Masukkan kode verifikasi" }))).toBe("otp");
    expect(secretFieldReason(f({ name: "email", label: "Email" }))).toBeNull();
    expect(secretFieldReason(f({ name: "hotpot" }))).toBeNull();
  });

  it("refuses blocked sites on open, read and act — and leaves a blocked page it was sent to", async () => {
    const { browser, log, pages } = fakeBrowser([{ title: "BCA", url: "https://ibank.klikbca.com/login", text: "saldo" }]);
    const c = ctl(browser);
    const o = await c.run({ action: "open_url", url: "klikbca.com" });
    expect(o.ok).toBe(false);
    expect(o.text).toContain("daftar situs terlarang");
    for (const action of ["get_text", "snapshot", "screenshot"]) {
      const r = await c.run({ action, tab: 0 });
      expect(r.ok).toBe(false);
      expect(r.text).toContain("terlarang");
    }
    expect((await c.run({ action: "click", selector: "#x", tab: 0 })).ok).toBe(false);
    expect(log.filter((l) => l.startsWith("click"))).toEqual([]);

    // A click on an allowed page that lands on a bank: back off
    pages[0].goto("https://shop.test/");
    const orig = pages[0].click;
    pages[0].click = async (s: string) => {
      await orig(s);
      await pages[0].goto("https://www.bri.co.id/");
    };
    const r = await c.run({ action: "click", selector: "#pay", tab: 0 });
    expect(r.ok).toBe(false);
    expect(log).toContain("back");
  });

  it("masks card numbers in page text", async () => {
    const { browser } = fakeBrowser([{ title: "Bayar", url: "https://shop.test", text: "Kartu tersimpan 4111111111111111" }]);
    const r = await ctl(browser).run({ action: "get_text" });
    expect(r.text).toContain("Kartu tersimpan ••••");
    expect(r.text).not.toContain("4111");
  });

  it("never types into password/OTP fields: tells the agent to hand over instead", async () => {
    const pw = fakeBrowser([{ title: "Login", url: "https://shop.test/login", field: { type: "password" } }]);
    const r = await ctl(pw.browser).run({ action: "type", selector: "#pw", text: "rahasia", tab: 0 });
    expect(r.ok).toBe(false);
    expect(r.text).toContain("handoff");
    expect(pw.log.some((l) => l.startsWith("fill"))).toBe(false);

    const otp = fakeBrowser([{ title: "Verifikasi", url: "https://shop.test/otp", field: { autocomplete: "one-time-code" } }]);
    const r2 = await ctl(otp.browser).run({ action: "type", selector: "#otp", text: "123456", tab: 0 });
    expect(r2.ok).toBe(false);
    expect(r2.text).toContain("Jangan membuka Gmail");
  });
});

describe("Ambil alih sebentar (handoff)", () => {
  it("brings the tab forward, asks the user and waits for Lanjutkan", async () => {
    const { browser, log } = fakeBrowser([{ title: "Login", url: "https://shop.test/login" }]);
    const c = ctl(browser);
    let asked = "";
    const ask: AskFn = async (q) => {
      asked = q[0].question;
      expect(q[0].options.map((o) => o.label)).toEqual(["Lanjutkan", "Batalkan"]);
      return [{ id: q[0].id, selected: ["Lanjutkan"] }];
    };
    const r = await c.run({ action: "handoff", reason: "isi kode OTP dari SMS", tab: 0 }, { ask, lang: "id" });
    expect(r.ok).toBe(true);
    expect(asked).toContain("isi kode OTP dari SMS");
    expect(log).toContain("front");

    const en = await c.run({ action: "handoff", reason: "log in" }, { ask: async (q) => [{ id: q[0].id, selected: [q[0].options[1].label] }], lang: "en" });
    expect(en.ok).toBe(false);
    expect(en.text).toContain("membatalkan");
  });

  it("without anyone to ask (scheduled run) tells the agent to stop and wait", async () => {
    const { browser } = fakeBrowser([{ title: "Login", url: "https://shop.test/login" }]);
    const r = await ctl(browser).run({ action: "handoff", reason: "captcha" });
    expect(r.ok).toBe(false);
    expect(r.text).toContain("berhenti");
  });
});

describe("wait", () => {
  it("waits for text to appear or disappear, and gives up after timeout_s", async () => {
    const { browser, pages } = fakeBrowser([{ title: "Cari", url: "https://shop.test", text: "Memuat…" }]);
    const c = ctl(browser);
    setTimeout(() => pages[0].setText("Hasil: 12 produk"), 300);
    const r = await c.run({ action: "wait", text_gone: "memuat", tab: 0, timeout_s: 5 });
    expect(r.ok).toBe(true);
    expect((await c.run({ action: "wait", text: "12 produk" })).ok).toBe(true);
    const t0 = Date.now();
    const late = await c.run({ action: "wait", text: "tidak akan muncul", timeout_s: 1 });
    expect(late.ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(2500);
    const pause = await c.run({ action: "wait", seconds: 0.5 });
    expect(pause.text).toContain("0.5 detik");
  });

  it("stops waiting when the chat is stopped", async () => {
    const { browser } = fakeBrowser([{ title: "Cari", url: "https://shop.test", text: "x" }]);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const r = await ctl(browser).run({ action: "wait", text: "never", timeout_s: 30 }, { signal: ac.signal });
    expect(r.text).toBe("Dibatalkan.");
  });
});

describe("downloads into the work folder", () => {
  it("saves downloads from agent tabs into <workspace>/downloads with unique names", async () => {
    const { browser } = fakeBrowser([]);
    const c = ctl(browser);
    await c.run({ action: "open_url", url: "shop.test" }, { workspaceDir: ws });
    const p = (await c.run({ action: "list_tabs" }), (browser.contexts()[0].pages()[0] as any));
    p.emit("download", fakeDownload("faktur.pdf", "satu"));
    p.emit("download", fakeDownload("faktur.pdf", "dua"));
    p.emit("download", fakeDownload("../../jahat.sh", "x"));
    const r = await c.run({ action: "downloads", wait: true, timeout_s: 5 }, { workspaceDir: ws });
    expect(r.ok).toBe(true);
    expect(readFileSync(path.join(ws, "downloads", "faktur.pdf"), "utf8")).toBe("satu");
    expect(readFileSync(path.join(ws, "downloads", "faktur (1).pdf"), "utf8")).toBe("dua");
    expect(existsSync(path.join(ws, "downloads", "jahat.sh"))).toBe(true);
    expect(r.text).toContain("downloads/faktur (1).pdf");
  });

  it("puts downloads the user starts in their own tabs into ~/Downloads, and reports failures", async () => {
    const { browser, pages } = fakeBrowser([{ title: "User", url: "https://user.test" }]);
    const c = ctl(browser);
    await c.run({ action: "status" }).catch(() => undefined);
    await c.run({ action: "list_tabs" }, { workspaceDir: ws });
    pages[0].emit("download", fakeDownload("gagal.zip", "", true));
    const r = await c.run({ action: "downloads", wait: true, timeout_s: 5 });
    expect(r.text).toContain("gagal.zip gagal: canceled");
    expect(existsSync(path.join(ws, "downloads"))).toBe(false);
  });

  it("Folder unduhan: the agent's downloads and saved tables go to the chosen folder; upload may take files from it", async () => {
    const folder = path.join(tmp, "Unduhan saya");
    const { browser, pages, log } = fakeBrowser([{ title: "User", url: "https://user.test" }]);
    const c = ctl(browser, { downloadFolder: folder });
    await c.run({ action: "open_url", url: "shop.test" }, { workspaceDir: ws });
    pages[1].emit("download", fakeDownload("faktur.pdf", "satu"));
    const r = await c.run({ action: "downloads", wait: true, timeout_s: 5 }, { workspaceDir: ws });
    expect(readFileSync(path.join(folder, "faktur.pdf"), "utf8")).toBe("satu");
    expect(existsSync(path.join(ws, "downloads"))).toBe(false);
    expect(r.text).toContain(path.join(folder, "faktur.pdf"));
    const up = await c.run({ action: "upload", files: [path.join(folder, "faktur.pdf")], tab: 0 }, { workspaceDir: ws });
    expect(up.ok).toBe(true);
    expect(log).toContain("files faktur.pdf");
  });

  it("Folder unduhan: the user's own downloads follow it only when asked to", async () => {
    const folder = path.join(tmp, "semua");
    const { browser, pages } = fakeBrowser([{ title: "User", url: "https://user.test" }]);
    const c = ctl(browser, { downloadFolder: folder, userDownloadsToFolder: true });
    await c.run({ action: "list_tabs" }, { workspaceDir: ws });
    pages[0].emit("download", fakeDownload("tiket.pdf", "punyaku"));
    const r = await c.run({ action: "downloads", wait: true, timeout_s: 5 });
    expect(readFileSync(path.join(folder, "tiket.pdf"), "utf8")).toBe("punyaku");
    expect(r.text).toContain("(dari tab pengguna)");
    expect(r.text).not.toContain("ke folder Downloads");
  });

  it("Folder unduhan that cannot be created: falls back to the work folder and says why", async () => {
    writeFileSync(path.join(tmp, "bukan-folder"), "x");
    const { browser, pages } = fakeBrowser([]);
    const c = ctl(browser, { downloadFolder: path.join(tmp, "bukan-folder", "dl") });
    await c.run({ action: "open_url", url: "shop.test" }, { workspaceDir: ws });
    pages[0].emit("download", fakeDownload("data.csv", "a,b"));
    const r = await c.run({ action: "downloads", wait: true, timeout_s: 5 }, { workspaceDir: ws });
    expect(readFileSync(path.join(ws, "downloads", "data.csv"), "utf8")).toBe("a,b");
    expect(r.text).toContain("downloads/data.csv");
    expect(r.text).toContain("tidak bisa dipakai");
  });

  it("only takes a full path as the download folder", () => {
    expect(folderSetting("", "/home/u")).toBe("");
    expect(folderSetting("~/Unduhan", "/home/u")).toBe(path.join("/home/u", "Unduhan"));
    expect(folderSetting("relatif/dl", "/home/u")).toBe("");
    expect(folderSetting(42, "/home/u")).toBe("");
    expect(folderSetting(`"${path.join(tmp, "a b")}"`, "/home/u")).toBe(path.join(tmp, "a b"));
    expect(normalizeConfig({ downloadFolder: "dl" }).downloadFolder).toBe("");
    expect(normalizeConfig({}).userDownloadsToFolder).toBe(false);
  });

  it("names files safely", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName('a<b>:"c|d?.txt')).not.toMatch(/[<>:"|?]/);
    expect(safeFileName("CON.txt")).not.toBe("CON.txt");
    expect(nameFromDisposition(`attachment; filename*=UTF-8''laporan%20Q1.xlsx`)).toBe("laporan Q1.xlsx");
    const taken = new Set([path.join("/d", "a.txt")]);
    expect(uniquePath("/d", "a.txt", taken, () => false)).toBe(path.join("/d", "a (1).txt"));
  });
});

describe("upload from the work folder", () => {
  it("accepts files inside the workspace only (no ../, file://, symlinks, folders)", async () => {
    writeFileSync(path.join(ws, "foto.png"), "png");
    mkdirSync(path.join(ws, "sub"));
    writeFileSync(path.join(tmp, "luar.txt"), "x");
    symlinkSync(path.join(tmp, "luar.txt"), path.join(ws, "tautan.txt"));
    const ok = await resolveUploads(["foto.png"], [ws]);
    expect(ok).toHaveLength(1);
    await expect(resolveUploads(["../luar.txt"], [ws])).rejects.toThrow("di luar folder kerja");
    await expect(resolveUploads([path.join(tmp, "luar.txt")], [ws])).rejects.toThrow("di luar folder kerja");
    await expect(resolveUploads(["file:///etc/passwd"], [ws])).rejects.toThrow("file://");
    await expect(resolveUploads(["tautan.txt"], [ws])).rejects.toThrow("Symlink");
    await expect(resolveUploads(["sub"], [ws])).rejects.toThrow("Bukan file");
    await expect(resolveUploads(["x.png"], [ws])).rejects.toThrow("tidak ditemukan");
    await expect(resolveUploads(Array(11).fill("foto.png"), [ws])).rejects.toThrow("Maksimal 10");
  });

  it("fills the page's file field with workspace files", async () => {
    writeFileSync(path.join(ws, "cv.pdf"), "pdf");
    const { browser, log } = fakeBrowser([{ title: "Lamar", url: "https://jobs.test" }]);
    const c = ctl(browser);
    const r = await c.run({ action: "upload", files: ["cv.pdf"], tab: 0 }, { workspaceDir: ws });
    expect(r.ok).toBe(true);
    expect(log).toContain("files cv.pdf");
    const bad = await c.run({ action: "upload", files: ["/etc/hosts"], tab: 0 }, { workspaceDir: ws });
    expect(bad.ok).toBe(false);
  });
});

describe("Rapikan tab otomatis", () => {
  it("reuses the agent's work tab, follows new tabs it opens, and closes them when the reply ends (last one stays)", async () => {
    const { browser, pages, popup, log } = fakeBrowser([{ title: "Punya pengguna", url: "https://mail.test" }]);
    const c = ctl(browser);
    const a = await c.run({ action: "open_url", url: "shop.test" }, { turnId: "t1" });
    expect(a.tab).toBe(1);
    const b = await c.run({ action: "open_url", url: "shop.test/cari" }, { turnId: "t1" });
    expect(b.tab).toBe(1); // same work tab
    expect(b.text).toContain("tab kerja agent");
    await popup(pages[1], "https://shop.test/produk"); // link with target=_blank
    expect((await c.run({ action: "list_tabs" }, { turnId: "t1" })).text).toMatch(/\*2: Popup .* \(agent\)/);
    const n = await c.endTurn("t1");
    expect(n).toBe(1);
    expect(pages.map((p) => p.url())).toEqual(["https://mail.test", "https://shop.test/produk"]);
    expect(log).not.toContain("close https://mail.test");
  });

  it("waits until every reply using the browser is done, and never closes the user's tabs", async () => {
    const { browser, pages } = fakeBrowser([{ title: "Pengguna", url: "https://mail.test" }]);
    const c = ctl(browser);
    await c.run({ action: "open_url", url: "a.test" }, { turnId: "t1" });
    await c.run({ action: "open_url", url: "b.test", new_tab: true }, { turnId: "t2" });
    expect(await c.endTurn("t1")).toBe(0); // t2 still running
    expect(pages).toHaveLength(3);
    expect(await c.endTurn("t2")).toBe(1);
    expect(pages.map((p) => p.url())).toEqual(["https://mail.test", "https://b.test/"]);
    // close_tab on a user tab needs the tab number (the user asked)
    const r = await c.run({ action: "close_tab", tab: 0 });
    expect(r.ok).toBe(true);
  });

  it("does not reuse a work tab the user took over (different site), and caps agent tabs", async () => {
    const { browser, pages } = fakeBrowser([]);
    const c = ctl(browser, { maxAgentTabs: 2 });
    await c.run({ action: "open_url", url: "a.test" });
    await pages[0].goto("https://user-took-over.test/"); // the user typed another address there
    const r = await c.run({ action: "open_url", url: "b.test" });
    expect(r.tab).toBe(1);
    await c.run({ action: "open_url", url: "c.test", new_tab: true });
    await c.run({ action: "open_url", url: "d.test", new_tab: true });
    expect(pages.map((p) => p.url())).toEqual(["https://user-took-over.test/", "https://c.test/", "https://d.test/"]);
  });

  it("the host tells plugins when a reply ends", async () => {
    const seen: string[] = [];
    const off = externalTools.register({
      name: "probe_turn",
      description: "",
      parameters: {},
      owner: "test",
      run: async () => ({ output: "" }),
      onTurnEnd: (id) => void seen.push(id),
    });
    externalTools.endTurn("abc");
    off();
    expect(seen).toEqual(["abc"]);
  });
});

describe("tool definition and approval", () => {
  it("download/upload ask for approval; wait/downloads/handoff do not", async () => {
    for (const a of ["download", "upload"]) expect(isRiskyAction(a)).toBe(true);
    for (const a of ["wait", "downloads", "handoff"]) expect(isRiskyAction(a)).toBe(false);
    const gate = preExecuteGate(normalizeConfig({}));
    const d = await gate({ name: "browser", arguments: { action: "upload", files: ["a/b/cv.pdf", "foto.png"] } }, async () => ({ kind: "allow" }));
    expect(d.kind).toBe("ask");
    expect((d as { displayReason: { id: string } }).displayReason.id).toContain("file cv.pdf, foto.png");
  });

  it("passes the work folder, question card, language and reply id from the Raffia host", async () => {
    let got: Record<string, unknown> = {};
    const fakeCtl = { run: async (_a: unknown, o: Record<string, unknown>) => ((got = o), { action: "x", ok: true, text: "" }), endTurn: async () => 0 };
    const tool = createBrowserTool(fakeCtl as unknown as BrowserController);
    const ask: AskFn = async () => null;
    await tool.execute({ action: "status" }, { agent: { id: "raffia", workspaceDir: "/w", ask, lang: "en", turnId: "t9" } as never });
    expect(got).toMatchObject({ workspaceDir: "/w", ask, lang: "en", turnId: "t9", withImage: true });
    expect(typeof tool.onTurnEnd).toBe("function");
  });
});

// Real browser: RAFFIA_TEST_CDP=http://127.0.0.1:9222 npx vitest run tests/browser_plugin_more.test.ts
describe.skipIf(!process.env.RAFFIA_TEST_CDP)("browser plugin part 2 (real Chromium)", () => {
  it("downloads, uploads, waits, follows new tabs, masks cards and tidies up", async () => {
    const { createServer } = await import("node:http");
    const page = `<!doctype html><title>Toko</title>
      <p id="kartu">Kartu: 4111 1111 1111 1111</p>
      <a id="unduh" href="/file">Unduh faktur</a>
      <img id="logo" src="/logo.png" alt="logo">
      <a id="baru" href="/produk" target="_blank">Buka produk</a>
      <input type="file" id="berkas" multiple onchange="hasil.textContent=[...this.files].map(f=>f.name).join(',')">
      <button id="pilih" onclick="berkas.click()">Lampirkan</button>
      <div id="hasil"></div><div id="status">Memuat…</div>
      <input type="password" id="pw"><input id="kode" autocomplete="one-time-code">
      <script>setTimeout(()=>document.getElementById('status').textContent='Siap',800)</script>`;
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c50000000049454e44ae426082", "hex");
    const srv = createServer((q, r) => {
      if (q.url === "/file") {
        r.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="faktur.pdf"' });
        return r.end("%PDF-1.4 faktur");
      }
      if (q.url === "/logo.png") return r.writeHead(200, { "content-type": "image/png" }), r.end(png);
      if (q.url === "/produk") return r.end("<title>Produk</title><h1>Sepatu</h1>");
      r.writeHead(200, { "content-type": "text/html" });
      r.end(page);
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    writeFileSync(path.join(ws, "cv.pdf"), "cv");
    writeFileSync(path.join(ws, "foto.png"), png);
    const c = new BrowserController(
      normalizeConfig({ cdpUrl: process.env.RAFFIA_TEST_CDP, screenshotDir: path.join(tmp, "shots"), blockHosts: ["localhost"] }),
    );
    const o = { workspaceDir: ws, turnId: "real" };
    try {
      expect((await c.run({ action: "open_url", url: base }, o)).ok).toBe(true);
      expect((await c.run({ action: "wait", text: "Siap", timeout_s: 10 }, o)).ok).toBe(true);
      expect((await c.run({ action: "get_text", selector: "#kartu" }, o)).text).toContain("Kartu: ••••");

      const dl = await c.run({ action: "download", selector: "#unduh" }, o);
      expect(dl.text).toContain("downloads/faktur.pdf");
      expect(readFileSync(path.join(ws, "downloads", "faktur.pdf"), "utf8")).toBe("%PDF-1.4 faktur");
      // A plain click on a download link also lands in the work folder
      await c.run({ action: "click", selector: "#unduh" }, o);
      const list = await c.run({ action: "downloads", wait: true, timeout_s: 10 }, o);
      expect(list.text).toContain("downloads/faktur (1).pdf");
      expect(existsSync(path.join(ws, "downloads", "faktur (1).pdf"))).toBe(true);
      const img = await c.run({ action: "download", selector: "#logo", filename: "logo-toko" }, o);
      expect(img.text).toContain("downloads/logo-toko.png");

      expect((await c.run({ action: "upload", selector: "#berkas", files: ["cv.pdf"] }, o)).ok).toBe(true);
      expect((await c.run({ action: "get_text", selector: "#hasil" }, o)).text).toContain("cv.pdf");
      expect((await c.run({ action: "upload", selector: "#pilih", files: ["cv.pdf", "foto.png"] }, o)).ok).toBe(true);
      expect((await c.run({ action: "get_text", selector: "#hasil" }, o)).text).toContain("cv.pdf,foto.png");

      expect((await c.run({ action: "type", selector: "#pw", text: "x" }, o)).text).toContain("handoff");
      expect((await c.run({ action: "type", selector: "#kode", text: "1" }, o)).text).toContain("handoff");
      expect((await c.run({ action: "open_url", url: `localhost:${base.split(":")[2]}` }, o)).text).toContain("terlarang");

      const click = await c.run({ action: "click", selector: "#baru" }, o);
      expect(click.text).toContain("membuka tab baru");
      expect((await c.run({ action: "get_text" }, o)).text).toContain("Sepatu");
      const before = (await c.run({ action: "list_tabs" }, o)).tabs as number;
      expect(await c.endTurn("real")).toBe(1);
      const after = await c.run({ action: "list_tabs" });
      expect(after.tabs).toBe(before - 1);
      expect(after.text).toContain("Produk");
      await c.run({ action: "close_tab" });
    } finally {
      await c.dispose();
      srv.close();
    }
  }, 60_000);
});
