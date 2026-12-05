/**
 * Browser plugin, part 4: fill a form in one step, hover / double-click / right-click / drag, back / forward / reload,
 * the fresh snapshot after each step, long text in parts, vision mode (numbered boxes + grid, click x/y), and
 * browser recipes saved as skills.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import {
  ACTIONS,
  BrowserController,
  PARAMETERS,
  normalizeConfig,
  preExecuteGate,
  isRiskyCall,
  splitParts,
  formatSnapshot,
} from "@raffia/dsh-browser";
import { SkillManager, setSkills, parseSkillMd, skillMarkdown } from "../src/skills.js";
import { getToolSchemas, runTool } from "../src/tools.js";

let tmp: string;
let ws: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "raffia-b3-"));
  ws = path.join(tmp, "ws");
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** Minimal fake of Playwright's CDP Browser (selectors only; snapshots can't be read). */
function fakeBrowser() {
  const log: string[] = [];
  let url = "about:blank";
  const page = {
    title: async () => "Toko",
    url: () => url,
    isClosed: () => false,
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
    innerText: async () => "",
    textContent: async () => "",
    screenshot: async () => Buffer.from("png"),
    close: async () => undefined,
  };
  const pages = [page];
  const context = { pages: () => pages, newPage: async () => page };
  const browser = {
    isConnected: () => true,
    on: () => undefined,
    close: async () => undefined,
    contexts: () => [context],
    newContext: async () => context,
  } as unknown as Browser;
  return { browser, log };
}

describe("browser plugin part 4 (no browser needed)", () => {
  it("cuts long text at paragraphs, then lines, sentences or spaces, never losing text", () => {
    const paras = Array.from({ length: 12 }, (_, i) => `Paragraf ${i + 1}. ${"kata ".repeat(40).trim()}`).join("\n\n");
    const parts = splitParts(paras, 600);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(600);
    // Every cut is between paragraphs
    for (const p of parts.slice(1)) expect(p.startsWith("Paragraf")).toBe(true);
    expect(parts.join("").replace(/\s+/g, "")).toBe(paras.replace(/\s+/g, ""));
    // One long line without breaks: cut at a sentence or a space
    const line = "Ini kalimat yang cukup panjang untuk dibagi. ".repeat(40);
    const lp = splitParts(line, 300);
    expect(lp.every((p) => p.length <= 300)).toBe(true);
    expect(lp.slice(0, -1).every((p) => /[.\s]$/.test(p) || /\.$/.test(p.trimEnd()))).toBe(true);
    expect(splitParts("pendek", 1000)).toEqual(["pendek"]);
    expect(splitParts("", 1000)).toHaveLength(1);
  });

  it("knows which new actions ask first", () => {
    for (const a of ["fill_form", "drag", "back", "forward", "reload", "hover", "recipe"]) expect(ACTIONS).toContain(a);
    for (const a of ["fill_form", "drag", "back", "forward", "reload"]) expect(isRiskyCall({ action: a })).toBe(true);
    for (const a of ["hover", "recipe"]) expect(isRiskyCall({ action: a })).toBe(false);
    const props = PARAMETERS.properties as Record<string, unknown>;
    for (const k of ["fields", "double", "button", "x", "y", "to_ref", "to_x", "part", "marks", "with_snapshot"]) expect(props).toHaveProperty(k);
  });

  it("shows the form fields, the drag target and the click kind in the approval card", async () => {
    const gate = preExecuteGate(normalizeConfig({}), { describeRef: (r) => (Number(r) === 3 ? 'textbox "Nama"' : Number(r) === 9 ? 'item "Selesai"' : undefined) });
    const next = async () => ({ kind: "allow" as const });
    const ask = async (args: Record<string, unknown>) => {
      const d = await gate({ name: "browser", arguments: args }, next);
      if (d.kind !== "ask") throw new Error(d.kind);
      return d;
    };
    const form = await ask({ action: "fill_form", fields: [{ ref: 3, value: "Budi" }, { selector: "#kota", value: "Bandung" }], submit: true });
    expect(form.displayReason?.id).toBe('Izinkan agent mengisi formulir di browser kamu (2 kolom: textbox "Nama" = "Budi", "#kota" = "Bandung" · lalu Enter)?');
    expect(form.displayReason?.en).toContain("Allow the agent to fill in a form");
    const drag = await ask({ action: "drag", ref: 3, to_ref: 9 });
    expect(drag.displayReason?.id).toContain('textbox "Nama" [ref 3] · → item "Selesai" [ref 9]');
    expect((await ask({ action: "click", ref: 3, double: true })).displayReason?.id).toContain("klik dua kali");
    expect((await ask({ action: "click", x: 120, y: 40 })).displayReason?.id).toContain("titik (120, 40)");
    expect((await ask({ action: "back" })).displayReason?.id).toBe("Izinkan agent kembali ke halaman sebelumnya di browser kamu?");
    expect((await gate({ name: "browser", arguments: { action: "hover", ref: 3 } }, next)).kind).toBe("allow");
  });

  it("the automatic snapshot points to the full one instead of the config", () => {
    const d = { headings: [], items: [{ ref: 1, role: "button", name: "Kirim" }], total: 80, omitted: 79 };
    const meta = { title: "X", url: "http://x.test/", tab: 0 };
    expect(formatSnapshot(d as never, meta, { auto: true })).toContain("jalankan snapshot untuk daftar lengkap");
    expect(formatSnapshot(d as never, meta)).toContain("naikkan maxSnapshotElements");
  });

  it("remembers the steps that worked and hands them over as a recipe", async () => {
    const { browser } = fakeBrowser();
    const c = new BrowserController(normalizeConfig({ screenshotDir: path.join(tmp, "shots") }), async () => browser);
    const o = { turnId: "t1" };
    expect((await c.run({ action: "recipe" }, o)).ok).toBe(false);
    await c.run({ action: "open_url", url: "toko.test/cari" }, o);
    await c.run({ action: "type", selector: "#q", text: "sepatu lari", submit: true }, o);
    await c.run({ action: "click", selector: "text=Urutkan" }, { turnId: "t2" });
    // A step that failed is not remembered
    expect((await c.run({ action: "click", ref: 4 }, { turnId: "t2" })).ok).toBe(false);
    const r = await c.run({ action: "recipe" }, { turnId: "t2" });
    expect(r.ok).toBe(true);
    expect(r.text).toContain("Pesan 1:\n  1. buka toko.test/cari\n  2. [toko.test] ketik \"sepatu lari\" di \"#q\" lalu Enter");
    expect(r.text).toContain('Pesan 2 (pesan ini):\n  1. [toko.test] klik "text=Urutkan"');
    expect(r.text).not.toContain("ref 4");
    expect(r.text).toContain("save_skill");
    expect(r.text).toContain('requires=["browser"]');
    await c.dispose();
  });
});

describe("save_skill", () => {
  let m: SkillManager;
  beforeEach(() => {
    m = new SkillManager({ dir: path.join(tmp, "skills") });
    setSkills(m);
  });
  afterEach(() => setSkills(null));

  const body = "1. Buka jne.co.id\n2. Ketik {nomor resi} di kolom \"Lacak\"\n3. Baca statusnya";

  it("is offered to the agent and writes SKILL.md with requires", async () => {
    expect(getToolSchemas().map((t) => t.function.name)).toContain("save_skill");
    const r = await runTool("save_skill", { name: "Cek Resi JNE", description: "Pakai saat cek resi JNE", body, requires: ["browser"] }, { mode: "danger-full-access" });
    expect(r.output).toContain("user/cek-resi-jne tersimpan");
    const md = readFileSync(path.join(tmp, "skills", "user", "cek-resi-jne", "SKILL.md"), "utf8");
    expect(parseSkillMd(md).meta).toMatchObject({ name: "cek-resi-jne", description: "Pakai saat cek resi JNE", requires: ["browser"] });
    expect(md).toContain("2. Ketik {nomor resi}");
    // It is hidden while the browser tool is missing, and active when it is there
    expect((await m.list([])).find((s) => s.id === "user/cek-resi-jne")?.active).toBe(false);
    expect((await m.list(["browser"])).find((s) => s.id === "user/cek-resi-jne")?.active).toBe(true);
  });

  it("asks outside Full access, refuses to overwrite silently, and can replace with overwrite", async () => {
    const reasons: string[] = [];
    const confirm = async (_t: string, _a: string, _args: unknown, reason?: string) => {
      reasons.push(String(reason));
      return true;
    };
    await runTool("save_skill", { name: "resep", description: "Pakai saat A", body }, { mode: "workspace-write", confirm });
    expect(reasons[0]).toBe("Simpan skill baru user/resep (3 langkah): Pakai saat A?");
    const again = await runTool("save_skill", { name: "resep", description: "Pakai saat B", body }, { mode: "workspace-write", confirm });
    expect(again.output).toContain("sudah ada");
    expect(reasons).toHaveLength(1);
    const over = await runTool("save_skill", { name: "resep", description: "Pakai saat B", body: "1. Langkah baru", overwrite: true }, { mode: "workspace-write", confirm });
    expect(reasons[1]).toContain("Timpa skill user/resep");
    expect(over.output).toContain("tersimpan");
    expect(readFileSync(path.join(tmp, "skills", "user", "resep", "SKILL.md"), "utf8")).toContain("Pakai saat B");
    const no = await runTool("save_skill", { name: "lain", description: "x", body }, { mode: "workspace-write", confirm: async () => false });
    expect(no.output).toContain("menolak");
    expect((await runTool("save_skill", { name: "", description: "x", body }, { mode: "danger-full-access" })).output).toContain("name wajib");
    expect((await runTool("save_skill", { name: "a", description: "x", body: "" }, { mode: "danger-full-access", lang: "en" })).output).toContain("body is required");
  });

  it("writes requires only when given", () => {
    expect(skillMarkdown("a", "b", "c")).toBe('---\nname: a\ndescription: "b"\n---\n\nc\n');
    expect(skillMarkdown("a", "b", "c", ["browser", "browser", "bad name"])).toContain("requires: [browser]\n");
  });
});

// Real browser: RAFFIA_TEST_CDP=http://127.0.0.1:9222 npx vitest run tests/browser_plugin_batch3.test.ts
describe.skipIf(!process.env.RAFFIA_TEST_CDP)("browser plugin part 4 (real Chromium)", () => {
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
  const refIn = (text: string, label: string) => Number(new RegExp(`\\[(\\d+)\\][^\\n]*${label}`).exec(text)?.[1]);
  /** refs from the last "Halaman sekarang" block, or the whole text */
  const latest = (text: string) => text.slice(Math.max(0, text.lastIndexOf("Halaman sekarang")));

  it("fills a whole form in one step, refuses password fields, and sends the fresh page after each step", async () => {
    const { srv, base } = await serve({
      "/": `<!doctype html><title>Daftar</title>
        <form action="/ok" onsubmit="event.preventDefault(); location.href='/ok?n=' + encodeURIComponent(nama.value) + '&k=' + kota.value + '&s=' + (setuju.checked ? 1 : 0) + '&p=' + document.querySelector('[name=paket]:checked')?.value">
          <label>Nama <input id="nama"></label>
          <label>Kota <select id="kota"><option value="jkt">Jakarta</option><option value="bdg">Bandung</option></select></label>
          <label><input type="checkbox" id="setuju"> Setuju syarat</label>
          <label><input type="radio" name="paket" value="hemat" id="hemat"> Hemat</label>
          <label><input type="radio" name="paket" value="pro" id="pro"> Pro</label>
          <label>Sandi <input type="password" id="sandi"></label>
          <label>Catatan <input id="catatan"></label>
          <button>Daftar</button>
        </form>`,
      "/ok": `<!doctype html><title>Berhasil</title><p id="hasil">ok</p><script>hasil.textContent = location.search</script>`,
    });
    const c = make();
    const o = { workspaceDir: ws, turnId: "f1" };
    try {
      const open = await c.run({ action: "open_url", url: base }, o);
      // The page comes along: no separate snapshot needed
      expect(open.text).toContain("Halaman sekarang (snapshot otomatis");
      const snap = latest(open.text);
      const r = (l: string) => refIn(snap, l);
      expect(r('textbox "Nama"')).toBeGreaterThan(0);
      // A dropdown inside its label is named by the label only
      expect(snap).toMatch(/combobox "Kota" dipilih="Jakarta" opsi: Jakarta \| Bandung/);

      // A password field among them: nothing is filled
      const pw = await c.run({ action: "fill_form", fields: [{ ref: r('"Nama"'), value: "Budi" }, { ref: r('"Sandi"'), value: "rahasia" }] }, o);
      expect(pw.ok).toBe(false);
      expect(pw.text).toContain("Tidak ada yang diisi");
      expect(pw.text).toContain("handoff");
      expect((await c.run({ action: "get_text", selector: "body" }, o)).text).not.toContain("Budi");

      const fill = await c.run(
        {
          action: "fill_form",
          fields: [
            { ref: r('"Nama"'), value: "Budi Santoso" },
            { ref: r('"Kota"'), value: "Bandung" },
            { ref: r('"Setuju syarat"'), value: true },
            { selector: "#pro", value: "ya" },
          ],
        },
        o
      );
      expect(fill.ok).toBe(true);
      expect(fill.text).toContain("Mengisi 4 dari 4 kolom");
      expect(fill.text).toContain('pilih "Bandung"');
      expect(fill.text).toContain("dicentang");
      expect(fill.text).toContain("Halaman sekarang");
      // An option that doesn't exist: reported per field, Enter not pressed
      const bad = await c.run({ action: "fill_form", fields: [{ selector: "#kota", value: "Medan" }, { selector: "#catatan", value: "x" }], submit: true }, o);
      expect(bad.ok).toBe(false);
      expect(bad.text).toContain("Mengisi 1 dari 2 kolom");
      expect(bad.text).toContain("✗");
      expect(bad.text).toContain("Enter tidak ditekan");

      const send = await c.run({ action: "fill_form", fields: [{ selector: "#catatan", value: "kirim pagi" }], submit: true }, o);
      expect(send.ok).toBe(true);
      expect(send.text).toContain("lalu Enter");
      await c.run({ action: "wait", text: "Budi", timeout_s: 10 }, o);
      const res = await c.run({ action: "get_text", selector: "#hasil", with_snapshot: false }, o);
      expect(res.text).toContain("?n=Budi%20Santoso&k=bdg&s=1&p=pro");

      // with_snapshot=false and the setting off: no page attached
      expect((await c.run({ action: "scroll", direction: "down", with_snapshot: false }, o)).text).not.toContain("Halaman sekarang");
      const off = make({ snapshotAfterAction: false });
      try {
        expect((await off.run({ action: "navigate", url: base }, o)).text).not.toContain("Halaman sekarang");
      } finally {
        await off.dispose();
      }
    } finally {
      await c.run({ action: "close_tab" }).catch(() => undefined);
      await c.dispose();
      srv.close();
    }
  }, 60_000);

  it("hovers to open menus, double-clicks, right-clicks and drags", async () => {
    const { srv, base } = await serve({
      "/": `<!doctype html><title>Papan</title>
        <style>#sub{display:none} #menu:hover #sub{display:block} .kartu{width:120px;padding:8px;background:#ddd;margin:4px}
          .kolom{width:200px;min-height:80px;border:2px dashed #999;margin:6px;display:inline-block;vertical-align:top}</style>
        <div id="menu" style="display:inline-block;padding:6px"><button aria-haspopup="true">Akun</button>
          <div id="sub"><a href="#keluar" onclick="hasil.textContent='keluar'">Keluar</a></div></div>
        <p id="hasil">-</p>
        <div id="nama" ondblclick="this.textContent='mode ubah'">Klik dua kali untuk ubah</div>
        <div id="area" style="padding:10px;background:#eef" oncontextmenu="event.preventDefault(); hasil.textContent='menu konteks'">Klik kanan di sini</div>
        <div class="kolom" id="todo" ondragover="event.preventDefault()" ondrop="event.preventDefault(); this.appendChild(document.getElementById(event.dataTransfer.getData('text')))">Belum
          <div class="kartu" id="k1" draggable="true" ondragstart="event.dataTransfer.setData('text', this.id)">Tugas A</div></div>
        <div class="kolom" id="done" ondragover="event.preventDefault()" ondrop="event.preventDefault(); this.appendChild(document.getElementById(event.dataTransfer.getData('text')))">Selesai</div>`,
    });
    const c = make();
    const o = { workspaceDir: ws, turnId: "h1" };
    try {
      await c.run({ action: "open_url", url: base, with_snapshot: false }, o);
      const snap = (await c.run({ action: "snapshot" }, o)).text;
      expect(snap).toMatch(/button "Akun" \(menu\)/);
      expect(snap).not.toContain("Keluar");
      expect(snap).toMatch(/"Tugas A"[^\n]*\(bisa diseret\)/);
      expect(snap).toMatch(/"Selesai"[^\n]*\(tempat taruh\)/);
      expect(snap).toMatch(/"Belum[^\n]*\(tempat taruh\)/);

      const hover = await c.run({ action: "hover", ref: refIn(snap, 'button "Akun"') }, o);
      expect(hover.ok).toBe(true);
      expect(hover.text).toContain("Kursor di atas");
      // The menu that opened is in the fresh page list
      expect(latest(hover.text)).toContain('link "Keluar"');
      await c.run({ action: "click", ref: refIn(latest(hover.text), 'link "Keluar"') }, o);
      expect((await c.run({ action: "get_text", selector: "#hasil" }, o)).text).toContain("keluar");

      const dbl = await c.run({ action: "click", selector: "#nama", double: true }, o);
      expect(dbl.text).toContain("Klik dua kali");
      expect((await c.run({ action: "get_text", selector: "#nama" }, o)).text).toContain("mode ubah");
      const right = await c.run({ action: "click", selector: "#area", button: "right" }, o);
      expect(right.text).toContain("Klik kanan");
      expect((await c.run({ action: "get_text", selector: "#hasil" }, o)).text).toContain("menu konteks");

      const s2 = (await c.run({ action: "snapshot" }, o)).text;
      const drag = await c.run({ action: "drag", ref: refIn(s2, '"Tugas A"'), to_ref: refIn(s2, '"Selesai"') }, o);
      expect(drag.ok).toBe(true);
      expect(drag.text).toContain("Menyeret");
      expect((await c.run({ action: "get_text", selector: "#done" }, o)).text).toContain("Tugas A");
      expect((await c.run({ action: "get_text", selector: "#todo" }, o)).text).not.toContain("Tugas A");
      expect((await c.run({ action: "drag", ref: refIn(s2, '"Tugas A"') }, o)).text).toContain("Butuh tujuan");
    } finally {
      await c.run({ action: "close_tab" }).catch(() => undefined);
      await c.dispose();
      srv.close();
    }
  }, 60_000);

  it("goes back, forward and reloads", async () => {
    const { srv, base } = await serve({
      "/a": `<!doctype html><title>Halaman A</title><a href="/b">ke B</a><p id="n">0</p><button onclick="n.textContent=+n.textContent+1">Tambah</button>`,
      "/b": `<!doctype html><title>Halaman B</title><p>B</p>`,
    });
    const c = make();
    const o = { workspaceDir: ws, turnId: "n1" };
    try {
      await c.run({ action: "open_url", url: `${base}/a`, new_tab: true }, o);
      await c.run({ action: "click", selector: "text=ke B" }, o);
      const back = await c.run({ action: "back" }, o);
      expect(back.ok).toBe(true);
      expect(back.text).toContain("Kembali ke Halaman A");
      expect(back.text).toContain("Halaman sekarang");
      const fwd = await c.run({ action: "forward" }, o);
      expect(fwd.text).toContain("Maju ke Halaman B");
      const none = await c.run({ action: "forward" }, o);
      expect(none.ok).toBe(false);
      expect(none.text).toContain("Tidak ada halaman berikutnya");
      await c.run({ action: "back" }, o);
      await c.run({ action: "click", selector: "text=Tambah" }, o);
      expect((await c.run({ action: "get_text", selector: "#n" }, o)).text).toContain("1");
      const reload = await c.run({ action: "reload" }, o);
      expect(reload.text).toContain("Memuat ulang Halaman A");
      expect((await c.run({ action: "get_text", selector: "#n" }, o)).text).toContain("0");
      // The first page of a new tab: there is nothing before it (not the tab's empty start page)
      const first = await c.run({ action: "back" }, o);
      expect(first.ok).toBe(false);
      expect(first.text).toContain("Tidak ada halaman sebelumnya");
      expect((await c.run({ action: "snapshot" }, o)).text).toContain("Halaman A");
    } finally {
      await c.run({ action: "close_tab" }).catch(() => undefined);
      await c.dispose();
      srv.close();
    }
  }, 60_000);

  it("reads a long article in parts", async () => {
    const paras = Array.from({ length: 30 }, (_, i) => `<p>Paragraf ${i + 1}: ${"isi artikel yang panjang ".repeat(6)}</p>`).join("");
    const { srv, base } = await serve({ "/": `<!doctype html><title>Artikel</title><main><h1>Judul artikel</h1>${paras}</main>` });
    const c = make({ maxTextChars: 1000 });
    const o = { workspaceDir: ws };
    try {
      await c.run({ action: "open_url", url: base }, o);
      const p1 = await c.run({ action: "get_text" }, o);
      const total = Number(/bagian 1 dari (\d+)/.exec(p1.text)?.[1]);
      expect(total).toBeGreaterThan(2);
      expect(p1.text).toContain("Judul artikel");
      expect(p1.text).toContain("lanjutkan dengan get_text part=2");
      const p2 = await c.run({ action: "get_text", part: 2 }, o);
      expect(p2.text).toContain(`bagian 2 dari ${total}`);
      expect(p2.text).not.toContain("Judul artikel");
      const last = await c.run({ action: "get_text", part: total }, o);
      expect(last.text).toContain("Paragraf 30");
      expect(last.text).not.toContain("dipotong");
      const over = await c.run({ action: "get_text", part: total + 1 }, o);
      expect(over.ok).toBe(false);
      expect(over.text).toContain(`hanya ${total} bagian`);
      // Every paragraph appears once across the parts
      let all = "";
      for (let i = 1; i <= total; i++) all += (await c.run({ action: "get_text", part: i }, o)).text;
      for (let i = 1; i <= 30; i++) expect(all.split(`Paragraf ${i}:`).length - 1).toBe(1);
    } finally {
      await c.run({ action: "close_tab" }).catch(() => undefined);
      await c.dispose();
      srv.close();
    }
  }, 60_000);

  it("vision mode: numbered boxes and a grid for one picture, then click at x/y", async () => {
    const { srv, base } = await serve({
      "/": `<!doctype html><title>Peta</title><style>body{margin:0}</style>
        <button style="position:absolute;left:20px;top:20px">Cari</button>
        <canvas id="peta" width="400" height="200" style="position:absolute;left:0;top:100px;background:#cde"></canvas>
        <p id="hasil" style="position:absolute;top:320px">-</p>
        <script>peta.onclick = e => { const r = peta.getBoundingClientRect(); hasil.textContent = 'titik ' + Math.round(e.clientX - r.left) + ',' + Math.round(e.clientY - r.top) }</script>`,
    });
    const c = make();
    const o = { workspaceDir: ws, turnId: "v1" };
    try {
      await c.run({ action: "open_url", url: base, with_snapshot: false }, o);
      const shot = await c.run({ action: "screenshot", marks: true }, o);
      expect(shot.ok).toBe(true);
      expect(shot.text).toContain("Kotak bernomor = nomor ref");
      expect(shot.text).toMatch(/\[1\] button "Cari"/);
      expect(readFileSync(String(shot.path)).subarray(1, 4).toString()).toBe("PNG");
      // The boxes are only there for the picture
      expect((await c.run({ action: "wait", selector: "#__raffia_marks", timeout_s: 1 }, o)).ok).toBe(false);
      // The refs from the picture work right away
      expect((await c.run({ action: "click", ref: 1 }, o)).text).toContain('button "Cari"');

      const at = await c.run({ action: "click", x: 150, y: 160 }, o);
      expect(at.ok).toBe(true);
      expect(at.text).toContain("Klik di titik (150, 160)");
      expect((await c.run({ action: "get_text", selector: "#hasil" }, o)).text).toContain("titik 150,60");
      const out = await c.run({ action: "click", x: 99999, y: 10 }, o);
      expect(out.ok).toBe(false);
      expect(out.text).toContain("di luar layar");

      // Every step above (except the failed one) is in the recipe, the x/y click with a warning
      const recipe = await c.run({ action: "recipe" }, o);
      expect(recipe.text).toContain('klik button "Cari"');
      expect(recipe.text).toContain("klik di titik (150, 160) — posisi bisa berubah");
      expect(recipe.text).not.toContain("99999");
    } finally {
      await c.run({ action: "close_tab" }).catch(() => undefined);
      await c.dispose();
      srv.close();
    }
  }, 60_000);
});
