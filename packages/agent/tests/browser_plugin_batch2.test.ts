/**
 * Browser plugin, part 3: "Selalu izinkan di <situs>", pop-ups (confirm / prompt / alert / "Yakin mau keluar?"),
 * cookie banners, the live picture for the right panel, tables → Excel/CSV, iframes + shadow DOM, and fake buttons.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import {
  BrowserController,
  normalizeConfig,
  preExecuteGate,
  isRiskyCall,
  siteName,
  createBrowserTool,
  toCsv,
  tableRows,
  describeTable,
  previewTable,
  writeXlsx,
  cellNumber,
  columnName,
  formatSnapshot,
  type TableCandidate,
} from "@raffia/dsh-browser";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { PluginManager, renderToolResult } from "../src/plugins.js";
import { runTool } from "../src/tools.js";
import { externalTools } from "../src/external_tools.js";

/** Read the files of a zip (enough for the .xlsx we write: deflate, no data descriptors). */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8);
    const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extra = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString("utf8");
    const start = i + 30 + nameLen + extra;
    const data = buf.subarray(start, start + size);
    out[name] = (method === 8 ? inflateRawSync(data) : data).toString("utf8");
    i = start + size;
  }
  return out;
}

let tmp: string;
let ws: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "raffia-br3-"));
  ws = path.join(tmp, "ws");
  mkdirSync(ws);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("Selalu izinkan di <situs>", () => {
  it("names sites without www and treats an answer of Cancel as harmless", () => {
    expect(siteName("www.chatgpt.com")).toBe("chatgpt.com");
    expect(siteName("Tokopedia.COM")).toBe("tokopedia.com");
    expect(isRiskyCall({ action: "click" })).toBe(true);
    expect(isRiskyCall({ action: "dialog", accept: true })).toBe(true);
    expect(isRiskyCall({ action: "dialog", accept: false })).toBe(false);
    expect(isRiskyCall({ action: "extract_table" })).toBe(false);
  });

  it("asks with a remember offer, then skips the question on that site and its subdomains", async () => {
    const config = normalizeConfig({});
    const gate = preExecuteGate(config, { siteFor: (a) => (a.url ? siteName(new URL(String(a.url)).hostname) : "chatgpt.com") });
    const next = async () => ({ kind: "allow" as const });
    const first = await gate({ name: "browser", arguments: { action: "click", ref: 3 } }, next);
    expect(first.kind).toBe("ask");
    if (first.kind !== "ask") throw new Error("expected ask");
    expect(first.remember).toMatchObject({ site: "chatgpt.com", configKey: "trustedHosts", value: "chatgpt.com" });
    expect(first.remember?.label.id).toBe("Selalu izinkan di chatgpt.com");
    first.remember?.apply();
    expect(config.trustedHosts).toEqual(["chatgpt.com"]);
    expect((await gate({ name: "browser", arguments: { action: "click", ref: 3 } }, next)).kind).toBe("allow");
    expect((await gate({ name: "browser", arguments: { action: "open_url", url: "https://auth.chatgpt.com/x" } }, next)).kind).toBe("allow");
    // Other sites still ask; the Read-only access mode always asks
    expect((await gate({ name: "browser", arguments: { action: "open_url", url: "https://evil.test" } }, next)).kind).toBe("ask");
    const ro = await gate({ name: "browser", arguments: { action: "click" }, agent: { id: "raffia", mode: "read-only" } }, next);
    expect(ro.kind).toBe("ask");
    // Saving a table is free, but writes a file: the Read-only access mode asks (no "always allow" there)
    expect((await gate({ name: "browser", arguments: { action: "extract_table" } }, next)).kind).toBe("allow");
    const table = await gate({ name: "browser", arguments: { action: "extract_table" }, agent: { id: "raffia", mode: "read-only" } }, next);
    expect(table.kind).toBe("ask");
    expect(table.kind === "ask" && table.remember).toBeFalsy();
    // Answering a pop-up with Cancel never asks
    expect((await gate({ name: "browser", arguments: { action: "dialog", accept: false } }, next)).kind).toBe("allow");
  });

  it("the host saves the trusted site in the plugin settings and stops asking", async () => {
    const store: RaffiaStore = createRaffiaDb(":memory:");
    const dir = mkdtempSync(path.join(os.tmpdir(), "raffia-plugins-"));
    const pm = new PluginManager({ store, dir });
    try {
      store.upsertPluginRow({
        name: "@raffia/dsh-browser",
        version: "0.3.0",
        enabled: 1,
        config: JSON.stringify({ cdpUrl: "http://127.0.0.1:9" }),
        installed_at: Date.now(),
        source: "builtin",
        spec: "@raffia/dsh-browser",
        ref: null,
      });
      await pm.loadAll();
      const offers: (string | undefined)[] = [];
      const confirm = async (_t: string, _a: string, _args: Record<string, unknown>, _r?: string, extra?: { remember?: { site: string; onRemember: () => void } }) => {
        offers.push(extra?.remember?.site);
        extra?.remember?.onRemember();
        return true;
      };
      await runTool("browser", { action: "open_url", url: "https://www.example.org/a" }, { trusted: true, confirm });
      expect(offers).toEqual(["example.org"]);
      expect(JSON.parse(store.getPluginRow("@raffia/dsh-browser")!.config).trustedHosts).toEqual(["example.org"]);
      await runTool("browser", { action: "open_url", url: "https://example.org/b" }, { trusted: true, confirm });
      expect(offers).toHaveLength(1);
      // After a restart the saved list still applies
      await pm.loadAll();
      await runTool("browser", { action: "navigate", url: "https://shop.example.org" }, { trusted: true, confirm });
      expect(offers).toHaveLength(1);
      await runTool("browser", { action: "open_url", url: "https://other.test" }, { trusted: true, confirm });
      expect(offers).toEqual(["example.org", "other.test"]);
    } finally {
      for (const row of store.listPluginRows()) await pm.unload(row.name);
      externalTools.clear();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Tonton langsung (live picture)", () => {
  it("goes to the right panel, not to the model", () => {
    const def = createBrowserTool(new BrowserController(normalizeConfig({})));
    const r = renderToolResult(def as never, { action: "click" }, { ok: true, text: "Diklik", view: "AAAA", viewCaption: "di chatgpt.com · klik “Kirim”", viewUrl: "https://chatgpt.com/" });
    expect(r.output).toBe("Diklik");
    expect(r.images).toBeUndefined();
    expect(r.view).toEqual({ data: "AAAA", mimeType: "image/jpeg", caption: "di chatgpt.com · klik “Kirim”", url: "https://chatgpt.com/" });
  });
});

describe("tables → Excel / CSV", () => {
  it("reads numbers the way the page writes them, keeping codes and phone numbers as text", () => {
    expect(cellNumber("Rp 1.250.000")).toBe(1250000);
    expect(cellNumber("Rp12.500,50")).toBe(12500.5);
    expect(cellNumber("1.250", true)).toBe(1250);
    expect(cellNumber("1,250.75")).toBe(1250.75);
    expect(cellNumber("$3.99")).toBe(3.99);
    expect(cellNumber("-12")).toBe(-12);
    expect(cellNumber("08123456789")).toBeNull();
    expect(cellNumber("1234567890123456")).toBeNull();
    expect(cellNumber("12 pcs")).toBeNull();
    expect(columnName(0)).toBe("A");
    expect(columnName(27)).toBe("AB");
  });

  it("writes CSV that Excel opens with accents and quotes intact", () => {
    expect(toCsv([["Nama", "Harga"], ['Sepatu "Lari", hitam', "Rp 100.000"]])).toBe('\ufeffNama,Harga\r\n"Sepatu ""Lari"", hitam",Rp 100.000\r\n');
  });

  it("writes a real .xlsx: bold frozen header, numbers as numbers, text escaped", () => {
    const files = unzip(writeXlsx([["Produk", "Harga", "Telp"], ["Kopi <Aceh> & teh", "Rp 25.000", "0812"]], { sheet: "Harga: toko/1" }));
    expect(Object.keys(files)).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml", "xl/styles.xml"]);
    const sheet = files["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<c r="A1" t="inlineStr" s="1">');
    expect(sheet).toContain("Kopi &lt;Aceh&gt; &amp; teh");
    expect(sheet).toContain('<c r="B2"><v>25000</v></c>');
    expect(sheet).toContain('<c r="C2" t="inlineStr"><is><t xml:space="preserve">0812</t>');
    expect(files["xl/workbook.xml"]).toContain('name="Harga toko 1"');
  });

  it("turns card lists into columns with a Link column and previews them", () => {
    const c: TableCandidate = { kind: "list", rows: [["Sepatu", "Rp 100.000"], ["Tas", "Rp 50.000"]], header: false, totalRows: 2, links: ["https://t.test/1", "https://t.test/2"], label: "Hasil" };
    expect(tableRows(c, "en")[0]).toEqual(["Column 1", "Column 2", "Link"]);
    expect(tableRows(c)[1]).toEqual(["Sepatu", "Rp 100.000", "https://t.test/1"]);
    expect(describeTable(c, 2)).toBe("[2] daftar berulang (kartu) 2 item × 2 · “Hasil” · contoh: Sepatu | Rp 100.000");
    expect(previewTable(tableRows(c))).toContain("| Sepatu | Rp 100.000 | https://t.test/1 |");
  });

  it("shows which box (iframe) a snapshot element is in", () => {
    const text = formatSnapshot(
      { items: [{ ref: 1, role: "button", name: "Cari", extra: "" }, { ref: 2, role: "button", name: "Bayar", extra: "", frame: "pay.test" }], headings: [], omitted: 0, total: 2, scrollY: 0, height: 100, viewport: 100 } as never,
      { title: "Toko", url: "https://t.test", tab: 0 }
    );
    expect(text).toContain("— halaman utama —\n[1] button \"Cari\"\n— di dalam kotak (iframe) pay.test —\n[2] button \"Bayar\"");
  });
});

// Real browser: RAFFIA_TEST_CDP=http://127.0.0.1:9222 npx vitest run tests/browser_plugin_batch2.test.ts
describe.skipIf(!process.env.RAFFIA_TEST_CDP)("browser plugin part 3 (real Chromium)", () => {
  const serve = async (routes: Record<string, string>) => {
    const { createServer } = await import("node:http");
    const srv = createServer((q, r) => {
      const body = routes[(q.url ?? "/").split("?")[0]];
      if (body === undefined) return r.writeHead(404), r.end("nope");
      r.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      r.end(body);
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    return { srv, base: `http://127.0.0.1:${(srv.address() as { port: number }).port}` };
  };
  const make = (extra: Record<string, unknown> = {}) =>
    new BrowserController(normalizeConfig({ cdpUrl: process.env.RAFFIA_TEST_CDP, screenshotDir: path.join(tmp, "shots"), ...extra }));

  it("reads iframes, shadow DOM and fake buttons, closes cookie banners and shows a live picture", async () => {
    const inner = `<!doctype html><button onclick="document.body.insertAdjacentHTML('beforeend','<p>Dibayar</p>')">Bayar sekarang</button>`;
    const { srv, base } = await serve({
      "/": `<!doctype html><html lang="id"><title>Toko</title>
        <div id="banner" style="position:fixed;bottom:0;left:0;right:0;padding:10px;background:#eee">Kami memakai cookie untuk pengalaman terbaik.
          <button onclick="banner.remove()">Terima semua</button><button onclick="banner.remove();window.ditolak=1">Tolak semua</button></div>
        <nav><a href="/a">Beranda</a> <a href="/b">Promo</a></nav>
        <main><h1>Sepatu lari</h1><p>${"Sepatu ringan untuk lari pagi. ".repeat(20)}</p></main>
        <div id="palsu" style="cursor:pointer;padding:4px" onclick="this.textContent='Terbuka'">Lihat semua ulasan</div>
        <x-kartu></x-kartu>
        <iframe src="/inner" style="width:300px;height:80px"></iframe>
        <script>customElements.define('x-kartu', class extends HTMLElement { constructor(){ super(); this.attachShadow({mode:'open'}).innerHTML='<button onclick="this.textContent=\\'Masuk keranjang\\'">Tambah ke keranjang</button>'; } });</script>`,
      "/inner": inner,
    });
    const c = make();
    const o = { workspaceDir: ws, turnId: "t3", live: true };
    try {
      const open = await c.run({ action: "open_url", url: base }, o);
      expect(open.text).toContain("Banner cookie ditutup otomatis (klik “Tolak semua”)");
      // The live picture: a small JPEG with a caption
      expect(typeof open.view).toBe("string");
      expect(Buffer.from(String(open.view), "base64").subarray(0, 2).toString("hex")).toBe("ffd8");
      expect(open.viewCaption).toBe("di 127.0.0.1 · membuka 127.0.0.1");

      const snap = await c.run({ action: "snapshot" }, o);
      const ref = (label: string) => Number(new RegExp(`\\[(\\d+)\\][^\\n]*${label}`).exec(snap.text)?.[1]);
      expect(snap.text).toContain('item "Lihat semua ulasan" (bisa diklik)');
      expect(snap.text).not.toContain("Tolak semua");
      expect(snap.text).toContain("Tambah ke keranjang");
      expect(snap.text).toContain("— di dalam kotak (iframe) 127.0.0.1 —");
      expect(ref("Bayar sekarang")).toBeGreaterThan(ref("Tambah ke keranjang"));

      expect((await c.run({ action: "click", ref: ref("Lihat semua ulasan") }, o)).ok).toBe(true);
      expect((await c.run({ action: "click", ref: ref("Tambah ke keranjang") }, o)).ok).toBe(true);
      const pay = await c.run({ action: "click", ref: ref("Bayar sekarang") }, o);
      expect(pay.ok).toBe(true);
      expect(pay.viewCaption).toBe("di 127.0.0.1 · klik “Bayar sekarang”");

      const text = await c.run({ action: "get_text" }, o);
      expect(text.text).toContain("bagian utama halaman");
      expect(text.text).toContain("Sepatu lari");
      expect(text.text).not.toContain("Promo");
      expect(text.text).toContain("isi kotak (iframe) 127.0.0.1 ---\nBayar sekarang\n\nDibayar");
      const all = await c.run({ action: "get_text", selector: "body" }, o);
      expect(all.text).toContain("Terbuka");
      expect(all.text).toContain("Promo");
      // Without live (scheduled runs, other hosts) there is no picture
      expect((await c.run({ action: "scroll", direction: "down" }, { workspaceDir: ws })).view).toBeUndefined();
    } finally {
      await c.run({ action: "close_tab" }).catch(() => undefined);
      await c.dispose();
      srv.close();
    }
  }, 60_000);

  it("freezes on confirm / prompt until the agent answers, OKs alerts, and handles 'Yakin mau keluar?'", async () => {
    const { srv, base } = await serve({
      "/": `<!doctype html><title>Pesanan</title><p id="hasil">-</p>
        <button id="hapus" onclick="hasil.textContent = confirm('Yakin hapus pesanan?') ? 'dihapus' : 'batal'">Hapus</button>
        <button id="nama" onclick="hasil.textContent = 'nama=' + prompt('Nama penerima?', 'Budi')">Ganti nama</button>
        <button id="info" onclick="alert('Tersimpan'); hasil.textContent='info'">Simpan</button>
        <input id="isi" oninput="window.onbeforeunload = e => { e.preventDefault(); e.returnValue = '' }">`,
      "/lain": `<title>Lain</title><p>Halaman lain</p>`,
    });
    const c = make();
    const o = { workspaceDir: ws, turnId: "d1" };
    try {
      await c.run({ action: "open_url", url: base }, o);
      const click = await c.run({ action: "click", selector: "#hapus" }, o);
      expect(click.ok).toBe(true);
      expect(click.text).toContain("Yakin hapus pesanan?");
      expect(click.text).toContain("lalu muncul pop-up konfirmasi “Yakin hapus pesanan?”");
      expect(click.text).toContain("aksi dialog dengan accept=true");
      // The page is frozen: other actions wait for the answer
      const blocked = await c.run({ action: "click", selector: "#info" }, o);
      expect(blocked.ok).toBe(false);
      expect(blocked.text).toContain("Yakin hapus pesanan?");
      expect(c.pendingDialogInfo()).toEqual({ type: "confirm", message: "Yakin hapus pesanan?" });
      const ans = await c.run({ action: "dialog", accept: true }, o);
      expect(ans.text).toContain("dijawab OK");
      expect((await c.run({ action: "get_text", selector: "#hasil" }, o)).text).toContain("dihapus");
      expect((await c.run({ action: "dialog", accept: true }, o)).text).toContain("Tidak ada pop-up");

      await c.run({ action: "click", selector: "#nama" }, o);
      await c.run({ action: "dialog", accept: true, text: "Siti" }, o);
      expect((await c.run({ action: "get_text", selector: "#hasil" }, o)).text).toContain("nama=Siti");

      const info = await c.run({ action: "click", selector: "#info" }, o);
      expect(info.text).toContain("Pop-up pemberitahuan");
      expect(info.text).toContain("Tersimpan");
      expect((await c.run({ action: "get_text", selector: "#hasil" }, o)).text).toContain("info");

      // "Yakin mau keluar?" when leaving a half-filled form
      await c.run({ action: "type", selector: "#isi", text: "draf" }, o);
      const nav = await c.run({ action: "navigate", url: `${base}/lain` }, o);
      expect(nav.text).toContain("keluar dari halaman");
      expect((await c.run({ action: "dialog", accept: true }, o)).text).toContain("Lain");
    } finally {
      await c.run({ action: "close_tab" }).catch(() => undefined);
      await c.dispose();
      srv.close();
    }
  }, 60_000);

  it("answers by itself with dialogPolicy accept / dismiss and reports it", async () => {
    const { srv, base } = await serve({
      "/": `<!doctype html><title>P</title><p id="hasil">-</p><button id="b" onclick="hasil.textContent = confirm('Lanjut?') ? 'ya' : 'tidak'">Go</button>`,
    });
    for (const [policy, want] of [["accept", "ya"], ["dismiss", "tidak"]] as const) {
      const c = make({ dialogPolicy: policy });
      try {
        await c.run({ action: "open_url", url: base }, { workspaceDir: ws });
        const r = await c.run({ action: "click", selector: "#b" }, { workspaceDir: ws });
        expect(r.text).toContain("Lanjut?");
        expect(r.text).toContain(policy === "accept" ? "OK" : "Batal");
        expect((await c.run({ action: "get_text", selector: "#hasil" })).text).toContain(want);
      } finally {
        await c.run({ action: "close_tab" }).catch(() => undefined);
        await c.dispose();
      }
    }
    srv.close();
  }, 60_000);

  it("saves tables and product lists as Excel / CSV in the work folder", async () => {
    const card = (n: string, p: string, i: number) => `<li class="produk"><a href="/p/${i}"><b>${n}</b></a><span>${p}</span><small>Jakarta</small></li>`;
    const { srv, base } = await serve({
      "/": `<!doctype html><html lang="id"><title>Harga</title>
        <table><caption>Harga kopi</caption><tr><th>Produk</th><th>Harga</th></tr>
          <tr><td>Kopi Aceh</td><td>Rp 25.000</td></tr><tr><td>Kopi Toraja</td><td>Rp 1.250.000</td></tr><tr><td>Kopi Bali</td><td>30.000,50</td></tr></table>
        <h2>Hasil pencarian</h2><ul>${["Sepatu", "Tas", "Topi", "Kaos"].map((n, i) => card(n, `Rp ${i + 1}0.000`, i)).join("")}</ul>`,
    });
    const c = make();
    const o = { workspaceDir: ws, turnId: "x1" };
    try {
      await c.run({ action: "open_url", url: base }, o);
      const list = await c.run({ action: "extract_table" }, o);
      expect(list.tables).toBe(2);
      expect(list.text).toContain("[1] tabel 4 baris × 2 kolom · “Harga kopi” · kolom: Produk | Harga");
      expect(list.text).toContain("daftar berulang (kartu) 4 item");

      const x = await c.run({ action: "extract_table", table: 1 }, o);
      expect(x.text).toContain("downloads/Harga kopi.xlsx");
      expect(x.rows).toBe(3);
      const sheet = unzip(readFileSync(path.join(ws, "downloads", "Harga kopi.xlsx")))["xl/worksheets/sheet1.xml"];
      expect(sheet).toContain("<v>1250000</v>");
      expect(sheet).toContain("<v>30000.5</v>");

      const csv = await c.run({ action: "extract_table", table: 2, format: "csv", filename: "produk" }, o);
      expect(csv.text).toContain("downloads/produk.csv");
      const rows = readFileSync(path.join(ws, "downloads", "produk.csv"), "utf8").split("\r\n");
      expect(rows[0]).toBe("\ufeffKolom 1,Kolom 2,Kolom 3,Link");
      expect(rows[1]).toBe(`Sepatu,Rp 10.000,Jakarta,${base}/p/0`);
      expect((await c.run({ action: "downloads" }, o)).text).toContain("produk.csv");
    } finally {
      await c.run({ action: "close_tab" }).catch(() => undefined);
      await c.dispose();
      srv.close();
    }
  }, 60_000);
});
