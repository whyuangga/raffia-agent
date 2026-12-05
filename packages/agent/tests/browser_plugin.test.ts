import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import {
  BrowserController,
  normalizeConfig,
  preExecuteGate,
  isRiskyAction,
  createBrowserTool,
} from "@raffia/dsh-browser";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { PluginManager, defaultBuiltins, checkDownloadFolder } from "../src/plugins.js";
import { getToolSchemas, runTool } from "../src/tools.js";
import { externalTools } from "../src/external_tools.js";

/** Minimal fake of Playwright's CDP Browser with tabs. */
function fakeBrowser(tabs: { title: string; url: string; text?: string }[] = []) {
  const log: string[] = [];
  const makePage = (t: { title: string; url: string; text?: string }) => {
    let url = t.url;
    let closed = false;
    const page = {
      title: async () => t.title,
      url: () => url,
      isClosed: () => closed,
      evaluate: async () => false,
      goto: async (u: string) => {
        log.push(`goto ${u}`);
        url = u;
      },
      bringToFront: async () => undefined,
      click: async (sel: string) => void log.push(`click ${sel}`),
      fill: async (sel: string, v: string) => void log.push(`fill ${sel}=${v}`),
      press: async (sel: string, k: string) => void log.push(`press ${sel} ${k}`),
      keyboard: { press: async (k: string) => void log.push(`key ${k}`) },
      waitForLoadState: async () => undefined,
      innerText: async () => t.text ?? "",
      textContent: async () => t.text ?? "",
      $$eval: async () => [["Docs", "https://example.com/docs"]],
      screenshot: async () => Buffer.from("png-bytes"),
      close: async () => {
        closed = true;
        const i = pages.indexOf(page);
        if (i >= 0) pages.splice(i, 1);
      },
    };
    return page;
  };
  const pages = tabs.map(makePage);
  const context = {
    pages: () => pages,
    newPage: async () => {
      const p = makePage({ title: "New", url: "about:blank" });
      pages.push(p);
      return p;
    },
  };
  const browser = {
    isConnected: () => true,
    on: () => undefined,
    close: async () => undefined,
    contexts: () => [context],
    newContext: async () => context,
  } as unknown as Browser;
  return { browser, log, pages };
}

describe("@raffia/dsh-browser controller", () => {
  let shots: string;
  beforeEach(() => {
    shots = mkdtempSync(path.join(os.tmpdir(), "raffia-shots-"));
  });
  afterEach(() => rmSync(shots, { recursive: true, force: true }));

  const ctl = (b: Browser, extra: Record<string, unknown> = {}) =>
    new BrowserController(normalizeConfig({ screenshotDir: shots, ...extra }), async () => b);

  it("classifies risky vs read-only actions", () => {
    for (const a of ["launch", "open_url", "navigate", "click", "type", "press", "close_tab"]) expect(isRiskyAction(a)).toBe(true);
    for (const a of ["status", "list_tabs", "get_text", "screenshot"]) expect(isRiskyAction(a)).toBe(false);
  });

  it("lists tabs, opens a URL in a new tab and tracks it as current", async () => {
    const { browser, log } = fakeBrowser([{ title: "Raffia Docs", url: "https://example.com" }]);
    const c = ctl(browser);
    expect((await c.run({ action: "list_tabs" })).text).toContain("0: Raffia Docs — https://example.com");
    const r = await c.run({ action: "open_url", url: "github.com" });
    expect(r.ok).toBe(true);
    expect(log).toContain("goto https://github.com/");
    expect(r.tab).toBe(1);
    const tabs = await c.run({ action: "list_tabs" });
    expect(tabs.text).toContain("*1:");
  });

  it("clicks, types with submit, and reads page text with links", async () => {
    const { browser, log } = fakeBrowser([{ title: "Login", url: "https://example.com/login", text: "Masuk   ke\n\n\n\nakun" }]);
    const c = ctl(browser);
    await c.run({ action: "type", selector: "#user", text: "wahyu", submit: true, tab: 0 });
    await c.run({ action: "click", selector: "text=Masuk" });
    expect(log).toEqual(["fill #user=wahyu", "press #user Enter", "click text=Masuk"]);
    const t = await c.run({ action: "get_text", include_links: true });
    expect(t.text).toContain("# Login");
    expect(t.text).toContain("Masuk ke\n\nakun");
    expect(t.text).toContain("Docs → https://example.com/docs");
  });

  it("caps get_text and saves screenshots to disk", async () => {
    const { browser } = fakeBrowser([{ title: "Big", url: "https://example.com/big", text: "x".repeat(3000) }]);
    const c = ctl(browser, { maxTextChars: 1000 });
    const t = await c.run({ action: "get_text" });
    expect(t.truncated).toBe(true);
    expect(t.text).toContain("dipotong, 2000 karakter lagi");
    const s = await c.run({ action: "screenshot" });
    expect(s.ok).toBe(true);
    expect(existsSync(String(s.path))).toBe(true);
    expect(readFileSync(String(s.path), "utf8")).toBe("png-bytes");
  });

  it("validates URLs, tab indexes and allowHosts", async () => {
    const { browser } = fakeBrowser([{ title: "A", url: "https://a.test" }]);
    const c = ctl(browser, { allowHosts: ["example.com"] });
    expect((await c.run({ action: "open_url", url: "javascript:alert(1)" })).text).toContain("http/https");
    expect((await c.run({ action: "open_url", url: "evil.test" })).text).toContain("allowHosts");
    expect((await c.run({ action: "navigate", url: "docs.example.com" })).ok).toBe(true);
    expect((await c.run({ action: "get_text", tab: 7 })).text).toContain("Tab 7 tidak ada");
    expect((await c.run({ action: "fly" })).text).toContain("Aksi tidak dikenal");
  });

  it("returns a setup hint instead of throwing when the browser is unreachable", async () => {
    const c = new BrowserController(normalizeConfig({ cdpUrl: "http://127.0.0.1:9" }), async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:9");
    });
    const r = await c.run({ action: "list_tabs" });
    expect(r.ok).toBe(false);
    expect(r.text).toContain("remote-debugging-port=9222");
    expect(r.text).toContain('"launch"');
  });

  it("blocks risky actions in read-only mode", async () => {
    const { browser, log } = fakeBrowser([{ title: "A", url: "https://a.test" }]);
    const r = await ctl(browser, { readOnly: true }).run({ action: "click", selector: "a" });
    expect(r.text).toContain("read-only");
    expect(log).toEqual([]);
  });

  it("asks via tools/pre-execute for risky actions only", async () => {
    const gate = preExecuteGate(normalizeConfig({}));
    const allow = async () => ({ kind: "allow" as const });
    expect(await gate({ name: "browser", arguments: { action: "list_tabs" } }, allow)).toEqual({ kind: "allow" });
    expect(await gate({ name: "other", arguments: { action: "click" } }, allow)).toEqual({ kind: "allow" });
    const ask = await gate({ name: "browser", arguments: { action: "open_url", url: "https://x.test" } }, allow);
    expect(ask.kind).toBe("ask");
    expect(ask).toMatchObject({ displayReason: { id: expect.stringContaining("https://x.test") } });
    const ro = preExecuteGate(normalizeConfig({ readOnly: true }));
    expect((await ro({ name: "browser", arguments: { action: "type" } }, allow)).kind).toBe("deny");
  });

  it("renders the result as a text content block", async () => {
    const { browser } = fakeBrowser([{ title: "A", url: "https://a.test" }]);
    const tool = createBrowserTool(ctl(browser));
    const v = await tool.execute({ action: "list_tabs" });
    expect(tool.output.render({}, v)).toEqual([{ type: "text", text: " 0: A — https://a.test" }]);
  });
});

describe("@raffia/dsh-browser as a pre-built Raffia plugin", () => {
  let store: RaffiaStore;
  let dir: string;
  let pm: PluginManager;

  beforeEach(() => {
    store = createRaffiaDb(":memory:");
    dir = mkdtempSync(path.join(os.tmpdir(), "raffia-plugins-"));
    pm = new PluginManager({ store, dir });
  });

  afterEach(async () => {
    for (const row of store.listPluginRows()) await pm.unload(row.name);
    externalTools.clear();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is discovered, enabled by default and registers the browser tool", async () => {
    expect(defaultBuiltins().map((b) => b.name)).toContain("@raffia/dsh-browser");
    await pm.loadAll();
    const [p] = await pm.list();
    expect(p).toMatchObject({ name: "@raffia/dsh-browser", source: "builtin", enabled: true, state: "active" });
    expect(p.config).toMatchObject({ cdpUrl: "", autoLaunch: false, readOnly: false });
    expect(p.tools.map((t) => t.name)).toEqual(["browser"]);
    expect(getToolSchemas().map((s) => s.function.name)).toContain("browser");
  });

  it("routes risky actions through the confirm card (ask → confirm) and skips it for read-only ones", async () => {
    // Point at a closed port: the tool then answers with the setup hint, which is enough to see it ran.
    store.upsertPluginRow({
      name: "@raffia/dsh-browser",
      version: "0.1.0",
      enabled: 1,
      config: JSON.stringify({ cdpUrl: "http://127.0.0.1:9" }),
      installed_at: Date.now(),
      source: "builtin",
      spec: "@raffia/dsh-browser",
      ref: null,
    });
    await pm.loadAll();
    const asked: { tool: string; action: string; reason?: string }[] = [];
    const confirm = async (tool: string, action: string, _a: Record<string, unknown>, reason?: string) => {
      asked.push({ tool, action, reason });
      return false;
    };

    const denied = await runTool("browser", { action: "open_url", url: "https://example.org" }, { trusted: true, confirm });
    expect(denied.output).toContain("ditolak oleh pengguna");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ tool: "browser", action: "open_url" });
    expect(asked[0].reason).toContain("https://example.org");

    const read = await runTool("browser", { action: "list_tabs" }, { trusted: false, confirm });
    expect(asked).toHaveLength(1);
    expect(read.output).toContain("tidak terhubung");

    // No confirm channel (e.g. API without UI): only a trusted workspace may run risky actions.
    const blocked = await runTool("browser", { action: "click", selector: "a" }, { trusted: false });
    expect(blocked.output).toContain("butuh persetujuan");
  });

  it("Folder unduhan: checked and created when saved, cleared with an empty value", async () => {
    await pm.loadAll();
    const target = path.join(dir, "Unduhan", "agent");
    const p = await pm.update("@raffia/dsh-browser", { config: { downloadFolder: `  ${target}  `, userDownloadsToFolder: true } });
    expect(p?.config.downloadFolder).toBe(target);
    expect(statSync(target).isDirectory()).toBe(true);
    await expect(pm.update("@raffia/dsh-browser", { config: { downloadFolder: "relatif/dl" } })).rejects.toThrow("path lengkap");
    writeFileSync(path.join(dir, "file.txt"), "x");
    await expect(pm.update("@raffia/dsh-browser", { config: { downloadFolder: path.join(dir, "file.txt") } })).rejects.toThrow("bukan folder");
    await expect(pm.update("@raffia/dsh-browser", { config: { downloadFolder: path.join(dir, "file.txt", "sub") } })).rejects.toThrow("tidak bisa dibuat");
    // The failed saves kept the folder that was saved before
    expect((await pm.get("@raffia/dsh-browser"))?.config.downloadFolder).toBe(target);
    const cleared = await pm.update("@raffia/dsh-browser", { config: { downloadFolder: "" } });
    expect(cleared?.config).not.toHaveProperty("downloadFolder");
    expect(await checkDownloadFolder("~")).toBe(os.homedir());
    await expect(checkDownloadFolder(5)).rejects.toThrow("tidak valid");
  });

  it("cannot be uninstalled but can be toggled off", async () => {
    await pm.loadAll();
    await expect(pm.uninstall("@raffia/dsh-browser")).rejects.toThrow(/tidak bisa dicopot/);
    const off = await pm.update("@raffia/dsh-browser", { enabled: false });
    expect(off?.state).toBe("disabled");
    expect(externalTools.has("browser")).toBe(false);
    // Reloading on next start keeps the user's choice.
    await pm.loadAll();
    expect((await pm.get("@raffia/dsh-browser"))?.enabled).toBe(false);
  });
});

describe("@raffia/dsh-browser render + concurrency", () => {
  it("returns an image block for screenshots and marks only pure reads as concurrency-safe", () => {
    const c = new BrowserController(normalizeConfig({}), async () => {
      throw new Error("not used");
    });
    const tool = createBrowserTool(c) as unknown as {
      output: { render: (a: unknown, v: unknown) => { type: string; data?: string; mimeType?: string }[] };
      isConcurrencySafe: (a: unknown) => boolean;
    };
    const blocks = tool.output.render({}, { action: "screenshot", ok: true, text: "saved", image: "AAAA", imageMime: "image/jpeg" });
    expect(blocks).toEqual([
      { type: "text", text: "saved" },
      { type: "image", data: "AAAA", mimeType: "image/jpeg" },
    ]);
    expect(tool.isConcurrencySafe({ action: "get_text" })).toBe(true);
    expect(tool.isConcurrencySafe({ action: "list_tabs" })).toBe(true);
    for (const a of ["snapshot", "scroll", "screenshot", "click", "type"]) expect(tool.isConcurrencySafe({ action: a })).toBe(false);
  });
});

// Real-browser check of snapshot refs. Needs a Chromium with --remote-debugging-port, e.g.
//   RAFFIA_TEST_CDP=http://127.0.0.1:9222 npx vitest run tests/browser_plugin.test.ts
describe.skipIf(!process.env.RAFFIA_TEST_CDP)("@raffia/dsh-browser snapshot refs (real Chromium)", () => {
  it("numbers interactive elements and acts on them by ref", async () => {
    const { createServer } = await import("node:http");
    const html = `<!doctype html><title>Form</title><h1>Daftar</h1>
      <form onsubmit="event.preventDefault();out.textContent=nama.value+'/'+kota.value+'/'+setuju.checked">
      <label for="nama">Nama</label><input id="nama">
      <select id="kota"><option>Jakarta</option><option>Bandung</option></select>
      <label><input type="checkbox" id="setuju"> Setuju</label>
      <button aria-label="Kirim">➤</button></form><div id="out"></div>
      <a href="#" style="display:none">tersembunyi</a>`;
    const srv = createServer((_q, r) => r.end(html));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    const c = new BrowserController(normalizeConfig({ cdpUrl: process.env.RAFFIA_TEST_CDP, screenshotDir: os.tmpdir() }));
    try {
      await c.run({ action: "open_url", url: `http://127.0.0.1:${port}/` });
      const snap = await c.run({ action: "snapshot" });
      expect(snap.ok).toBe(true);
      expect(snap.text).toContain('[1] textbox "Nama"');
      expect(snap.text).toMatch(/\[2\] combobox dipilih="Jakarta"/);
      expect(snap.text).toContain('[3] checkbox "Setuju"');
      expect(snap.text).toContain('[4] button "Kirim"');
      expect(snap.text).not.toContain("tersembunyi");
      expect(c.describeRef(4)).toBe('button "Kirim"');

      await c.run({ action: "type", ref: 1, text: "Wahyu" });
      await c.run({ action: "type", ref: 2, text: "Bandung" });
      await c.run({ action: "click", ref: 3 });
      await c.run({ action: "click", ref: 4 });
      expect((await c.run({ action: "get_text", selector: "#out" })).text).toContain("Wahyu/Bandung/true");
      expect((await c.run({ action: "click", ref: 99 })).ok).toBe(false);

      const shot = await c.run({ action: "screenshot" }, { withImage: true });
      expect(shot.imageMime).toBe("image/jpeg");
      expect(shot.image!.length).toBeGreaterThan(100);
      expect((await c.run({ action: "screenshot" })).image).toBeUndefined();
      await c.run({ action: "close_tab" });
    } finally {
      await c.dispose();
      srv.close();
    }
  }, 30_000);
});
