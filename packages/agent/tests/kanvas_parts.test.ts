// Kanvas stage 3a: free elements, ready-made sections, Bingkai (new empty boards) and picture uploads
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { listKanvasProjects } from "../src/kanvas.js";
import { applyBoardEdit, boardElements, sanitizeBoardEdit } from "../src/kanvas_edit.js";
import { KANVAS_EDITOR } from "../src/kanvas_editor.js";
import { DEFAULT_THEME, FrameError, blockHtml, createFrame, freePartHtml, headLinks, isDark, nextDirection, sanitizeTheme, slugify } from "../src/kanvas_parts.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-kparts-"));
  process.env.RAFFIA_WORKSPACE = ws;
  delete process.env.RAFFIA_AUTH_TOKEN;
});
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
  rmSync(ws, { recursive: true, force: true });
  if (savedEnv.ws === undefined) delete process.env.RAFFIA_WORKSPACE;
  else process.env.RAFFIA_WORKSPACE = savedEnv.ws;
  if (savedEnv.token === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedEnv.token;
});

const put = (rel: string, text: string) => {
  const abs = path.join(ws, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
};

const PAGE = `<!doctype html>
<html><head><title>x</title></head>
<body>
  <header data-section="Navbar"><a href="#">Kopi</a></header>
  <section data-section="Hero">
    <h1>Kopi</h1>
  </section>
  <section data-section="Ruang kosong" data-kv-space style="height: 400px"></section>
</body></html>`;

const THEME = sanitizeTheme({ font: '"Inter", sans-serif', headFont: '"Playfair Display", serif', fg: "rgb(20, 20, 20)", bg: "rgb(255, 250, 240)", accent: "rgb(180, 105, 46)", accentFg: "rgb(255, 255, 255)", radius: "12px" });
const tags = (html: string) => boardElements(html).map((e) => e.el.tagName);

describe("theme of the spot a part lands in", () => {
  it("keeps safe colours, fonts and radius only", () => {
    expect(THEME).toEqual({ font: '"Inter", sans-serif', headFont: '"Playfair Display", serif', fg: "rgb(20, 20, 20)", bg: "rgb(255, 250, 240)", accent: "rgb(180, 105, 46)", accentFg: "rgb(255, 255, 255)", radius: "12px" });
    const bad = sanitizeTheme({ font: "x;}</style><script>", fg: "red; background:url(x)", bg: "transparent", accent: "expression(alert(1))", radius: "999px" });
    expect(bad.font).toBe(DEFAULT_THEME.font);
    expect(bad.fg).toBe(DEFAULT_THEME.fg);
    expect(bad.bg).toBe(DEFAULT_THEME.bg);
    // No accent from the page: the text colour
    expect(bad.accent).toBe(DEFAULT_THEME.fg);
    // A pill button does not turn cards into pills
    expect(bad.radius).toBe("24px");
    expect(sanitizeTheme(null)).toEqual(DEFAULT_THEME);
    expect(isDark("rgb(10, 10, 10)")).toBe(true);
    expect(isDark("#fff")).toBe(false);
    expect(isDark("oklch(0.2 0 0)")).toBe(false);
  });
});

describe("free elements and ready-made sections", () => {
  it("makes absolute elements in the design's look", () => {
    const btn = freePartHtml({ kind: "button", x: 40.4, y: 80, theme: THEME, lang: "id" });
    expect(btn).toContain("data-kv-free");
    expect(btn).toContain("position: absolute; left: 40px; top: 80px");
    expect(btn).toContain("background: rgb(180, 105, 46)");
    expect(btn).toContain(">Tombol</a>");
    expect(freePartHtml({ kind: "heading", x: 0, y: 0, theme: THEME, lang: "en" })).toContain("font-family: &quot;Playfair Display&quot;, serif");
    expect(freePartHtml({ kind: "image", x: 0, y: 0, theme: THEME, src: "img/foto.png" })).toMatch(/^<img data-kv-free src="img\/foto.png"/);
    expect(freePartHtml({ kind: "image", x: 0, y: 0, theme: THEME })).toMatch(/^<div data-kv-free role="img"/);
    expect(freePartHtml({ kind: "card", x: 0, y: 0, theme: THEME, lang: "en" })).toContain("Card title");
  });

  it("makes responsive sections with their own scoped styles", () => {
    const nav = blockHtml("navbar", THEME, "id", "ab12");
    expect(nav).toMatch(/^<header data-section="Navbar" class="kv-navbar-ab12">/);
    expect(nav).toContain("@media (max-width:720px)");
    expect(nav).toContain("Beranda");
    for (const k of ["gallery", "form", "testimonials", "footer"] as const) {
      const html = blockHtml(k, THEME, "en", "zz99", "  ");
      expect(html).toContain(`kv-${k}-zz99`);
      expect(html).toContain("<style>");
      expect(html).not.toMatch(/<script/i);
    }
  });

  it("puts a free element inside the clicked section (and turns an empty space into a normal section)", () => {
    const into = tags(PAGE).indexOf("section", 3);
    const out = applyBoardEdit(PAGE, { op: "insert", kind: "text", into, intoTag: "section", x: 100, y: 50, relative: true, theme: THEME }, "en");
    expect(out.html).not.toContain("data-kv-space");
    expect(out.html).toContain('<section data-section="Ruang kosong" style="height: 400px; position: relative">');
    expect(out.html).toMatch(/\n    <p data-kv-free style="position: absolute; left: 100px; top: 50px;[^"]*">New text\. Double-click to change it\.<\/p>\n  <\/section>/);
    expect(out.select).toBe(tags(out.html).indexOf("p"));
    // Everything else stays byte for byte
    expect(out.html.slice(0, out.html.indexOf('<section data-section="Ruang'))).toBe(PAGE.slice(0, PAGE.indexOf('<section data-section="Ruang')));
  });

  it("puts a free element on the page itself for graphics (into = -1)", () => {
    const g = `<html><body>\n</body></html>`;
    const out = applyBoardEdit(g, { op: "insert", kind: "box", into: -1, x: 10, y: 20, theme: THEME });
    expect(out.html).toMatch(/^<html><body>\n  <div data-kv-free style="position: absolute; left: 10px; top: 20px; width: 240px; height: 160px/);
    expect(out.select).toBe(0);
  });

  it("puts a ready-made section above or below a section", () => {
    const hero = tags(PAGE).indexOf("section");
    const below = applyBoardEdit(PAGE, { op: "block", kind: "footer", after: hero, theme: THEME }, "id");
    expect(tags(below.html).filter((t) => ["header", "section", "footer"].includes(t))).toEqual(["header", "section", "footer", "section"]);
    expect(below.select).toBe(tags(below.html).indexOf("footer"));
    const above = applyBoardEdit(PAGE, { op: "block", kind: "navbar", before: 0, theme: THEME }, "id");
    expect(above.html).toMatch(/<body>\n  <header data-section="Navbar" class="kv-navbar-[a-z0-9]{4}">/);
    expect(above.select).toBe(0);
    const end = applyBoardEdit(PAGE, { op: "block", kind: "gallery", theme: THEME }, "en");
    expect(end.html).toMatch(/<section data-section="Gallery" class="kv-gallery-[a-z0-9]{4}">[\s\S]*<\/section>\n<\/body>/);
    expect(() => applyBoardEdit(PAGE, { op: "block", kind: "form", after: 999, theme: THEME })).toThrow(/stale/);
  });

  it("moves and resizes free elements only, and duplicates them a little lower right", () => {
    const into = tags(PAGE).indexOf("section", 3);
    const one = applyBoardEdit(PAGE, { op: "insert", kind: "box", into, intoTag: "section", x: 10, y: 10, theme: THEME });
    const id = one.select!;
    const moved = applyBoardEdit(one.html, { op: "place", id, tag: "div", x: 300.6, y: -20, w: 500, h: 90 });
    expect(moved.html).toMatch(/<div data-kv-free style="position: absolute; left: 301px; top: -20px; width: 500px; height: 90px;/);
    expect(() => applyBoardEdit(PAGE, { op: "place", id: 3, tag: "h1", x: 0, y: 0 })).toThrow(/invalid/);
    const dup = applyBoardEdit(moved.html, { op: "duplicate", id, tag: "div" });
    expect(dup.html).toContain("left: 325px; top: 4px");
    expect(dup.html).toContain("left: 301px; top: -20px");
  });

  it("checks requests", () => {
    expect(sanitizeBoardEdit({ op: "insert", kind: "text", into: 2, intoTag: "section", x: 1, y: 2, theme: {} })).toMatchObject({ op: "insert", kind: "text", into: 2, relative: false });
    expect(sanitizeBoardEdit({ op: "insert", kind: "script", into: 2, intoTag: "section", x: 1, y: 2 })).toBeNull();
    expect(sanitizeBoardEdit({ op: "insert", kind: "text", into: 2, x: 1, y: 2 })).toBeNull();
    expect(sanitizeBoardEdit({ op: "insert", kind: "image", into: -1, x: 1, y: 2, src: "../../secret.png" })).not.toHaveProperty("src");
    expect(sanitizeBoardEdit({ op: "insert", kind: "image", into: -1, x: 1, y: 2, src: "img/a.png" })).toHaveProperty("src", "img/a.png");
    expect(sanitizeBoardEdit({ op: "block", kind: "footer", before: 1, after: 2 })).toBeNull();
    expect(sanitizeBoardEdit({ op: "block", kind: "footer", after: 2 })).toMatchObject({ op: "block", kind: "footer", after: 2 });
    expect(sanitizeBoardEdit({ op: "place", id: 1, tag: "div", x: "a", y: 0 })).toBeNull();
    expect(sanitizeBoardEdit({ op: "place", id: 1, tag: "div", x: 5, y: 6, w: -1 })).toEqual({ op: "place", id: 1, tag: "div", x: 5, y: 6 });
  });

  it("ships drag, snap, resize and place mode in the board script", () => {
    for (const s of ["data-kv-free", '"drop"', '"moved"', '"place"', '"zoom"', "nwse-resize", "altKey"]) expect(KANVAS_EDITOR).toContain(s);
    expect(() => new Function(KANVAS_EDITOR.slice("<script>".length, -"</script>".length))).not.toThrow();
  });
});

describe("Bingkai (new empty boards)", () => {
  it("names and folders", () => {
    expect(slugify("Kopi Senjá!", "x")).toBe("kopi-senja");
    expect(slugify("!!!", "halaman")).toBe("halaman");
    expect(nextDirection(["arah-a", "arah-b", "img"])).toBe("arah-c");
    expect(nextDirection(Array.from({ length: 26 }, (_, i) => `arah-${String.fromCharCode(97 + i)}`))).toBe("arah-27");
    expect(headLinks('<head><link rel="stylesheet" href="style.css"><link rel="icon" href="x.ico"><link rel=preconnect href="https://fonts.gstatic.com"></head>')).toEqual([
      '<link rel="stylesheet" href="style.css">',
      '<link rel=preconnect href="https://fonts.gstatic.com">',
    ]);
  });

  it("makes a new project with one empty board", async () => {
    const out = await createFrame(ws, { newProject: { name: "Toko Bunga", kind: "web" }, target: "page", name: "", w: 1440, h: 700, lang: "id" });
    expect(out).toEqual({ path: "desain/toko-bunga/arah-a/index.html", slug: "toko-bunga" });
    const html = readFileSync(path.join(ws, out.path), "utf8");
    expect(html).toContain('<section data-section="Ruang kosong" data-kv-space style="height: 700px"></section>');
    expect(JSON.parse(readFileSync(path.join(ws, "desain/toko-bunga/kanvas.json"), "utf8"))).toMatchObject({ name: "Toko Bunga", kind: "web", pages: [{ file: "index.html", name: "Beranda" }] });
    // The same name again gets its own folder
    const again = await createFrame(ws, { newProject: { name: "Toko Bunga", kind: "graphic" }, target: "page", name: "Promo", w: 1080, h: 1350, lang: "en" });
    expect(again.slug).toBe("toko-bunga-2");
    expect(readFileSync(path.join(ws, again.path), "utf8")).toContain("width: 1080px; height: 1350px");
    const list = await listKanvasProjects(ws);
    const g = list.find((p) => p.slug === "toko-bunga-2")!;
    expect(g.kind).toBe("graphic");
    expect(g.pages[0]!.boards[0]).toMatchObject({ w: 1080, h: 1350 });
  });

  it("adds a page (with the direction's styles) and keeps the AI's page list", async () => {
    put("desain/kopi/kanvas.json", JSON.stringify({ name: "Kopi", kind: "web", pages: [{ file: "index.html", name: "Beranda" }], extra: 1 }));
    put("desain/kopi/arah-a/index.html", '<html><head><link rel="stylesheet" href="style.css"></head><body></body></html>');
    put("desain/kopi/arah-b/index.html", "<html><body></body></html>");
    const out = await createFrame(ws, { project: "kopi", target: "page", dir: "arah-a", name: "Harga Paket", w: 1440, h: 900 });
    expect(out.path).toBe("desain/kopi/arah-a/harga-paket.html");
    expect(readFileSync(path.join(ws, out.path), "utf8")).toContain('<link rel="stylesheet" href="style.css">');
    const m = JSON.parse(readFileSync(path.join(ws, "desain/kopi/kanvas.json"), "utf8"));
    expect(m.extra).toBe(1);
    expect(m.pages).toEqual([
      { file: "index.html", name: "Beranda" },
      { file: "harga-paket.html", name: "Harga Paket" },
    ]);
    // Same name again: a new file
    expect((await createFrame(ws, { project: "kopi", target: "page", dir: "arah-a", name: "Harga Paket", w: 1, h: 900 })).path).toBe("desain/kopi/arah-a/harga-paket-2.html");
    // A new direction of a page
    const dir = await createFrame(ws, { project: "kopi", target: "direction", page: "index.html", name: "", w: 0, h: 900 });
    expect(dir.path).toBe("desain/kopi/arah-c/index.html");
    const pages = (await listKanvasProjects(ws))[0]!.pages;
    expect(pages[0]!.boards.map((b) => b.title)).toEqual(["arah-a", "arah-b", "arah-c"]);
    expect(pages.map((p) => p.name)).toEqual(["Beranda", "Harga Paket", "Harga Paket"]);
  });

  it("gives a graphic page its own size when it differs from the project", async () => {
    put("desain/ig/kanvas.json", JSON.stringify({ name: "IG", kind: "graphic", size: { w: 1080, h: 1080 }, pages: [{ file: "slide-1.html", name: "Slide 1" }] }));
    put("desain/ig/arah-a/slide-1.html", "<html><body></body></html>");
    await createFrame(ws, { project: "ig", target: "page", dir: "arah-a", name: "Story", w: 1080, h: 1920 });
    await createFrame(ws, { project: "ig", target: "page", dir: "arah-a", name: "Slide 2", w: 1080, h: 1080 });
    const m = JSON.parse(readFileSync(path.join(ws, "desain/ig/kanvas.json"), "utf8"));
    expect(m.pages[1]).toEqual({ file: "story.html", name: "Story", size: { w: 1080, h: 1920 } });
    expect(m.pages[2]).toEqual({ file: "slide-2.html", name: "Slide 2" });
    const pages = (await listKanvasProjects(ws))[0]!.pages;
    expect(pages.map((p) => [p.name, p.boards[0]!.w, p.boards[0]!.h])).toEqual([
      ["Slide 1", 1080, 1080],
      ["Story", 1080, 1920],
      ["Slide 2", 1080, 1080],
    ]);
  });

  it("refuses unknown or unsafe places", async () => {
    put("desain/kopi/arah-a/index.html", "<html><body></body></html>");
    await expect(createFrame(ws, { project: "../x", target: "page", name: "a", w: 1, h: 1 })).rejects.toBeInstanceOf(FrameError);
    await expect(createFrame(ws, { project: "_lib", target: "page", name: "a", w: 1, h: 1 })).rejects.toBeInstanceOf(FrameError);
    await expect(createFrame(ws, { project: "kopi", target: "page", dir: "../..", name: "a", w: 1, h: 1 })).rejects.toThrow(/dir/);
    await expect(createFrame(ws, { project: "kopi", target: "direction", page: "nope.html", name: "a", w: 1, h: 1 })).rejects.toThrow(/page/);
  });
});

// ---------------------------------------------------------------- over HTTP

async function startServer() {
  const store = createRaffiaDb(":memory:");
  const stream: StreamChatFn = async function* () {
    yield { type: "done", text: "" };
  };
  const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  disposers.push(() => server.close());
  return base;
}

describe("stage 3a over HTTP", () => {
  it("makes frames, saves pictures and places parts", async () => {
    const base = await startServer();
    const post = (url: string, body: unknown) => fetch(`${base}${url}`, { method: "POST", headers: { "Content-Type": "application/json", "Accept-Language": "en" }, body: JSON.stringify(body) });
    const f = await post("/api/kanvas/frame", { newProject: { name: "Studio", kind: "web" }, target: "page", name: "Home", w: 1440, h: 600 });
    expect(f.status).toBe(200);
    const { path: board } = (await f.json()) as { path: string };
    expect(board).toBe("desain/studio/arah-a/index.html");
    expect((await post("/api/kanvas/frame", { project: "nope", target: "page", name: "x", w: 1, h: 1 })).status).toBe(400);

    // A picture: real image bytes only, saved in img/ next to the board
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
    const up = await fetch(`${base}/api/kanvas/asset?path=${encodeURIComponent(board)}&name=Foto%20Saya.PNG`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: png });
    expect(up.status).toBe(200);
    expect(await up.json()).toEqual({ ok: true, src: "img/foto-saya.png" });
    expect(existsSync(path.join(ws, "desain/studio/arah-a/img/foto-saya.png"))).toBe(true);
    const bad = await fetch(`${base}/api/kanvas/asset?path=${encodeURIComponent(board)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "<svg onload=alert(1)>" });
    expect(bad.status).toBe(400);
    expect((await fetch(`${base}/api/kanvas/asset?path=src%2Fx.html`, { method: "POST", body: png })).status).toBe(400);

    // Place the picture into the empty space, then drag it
    const html = readFileSync(path.join(ws, board), "utf8");
    const into = boardElements(html).findIndex((e) => e.el.tagName === "section");
    const ins = await post("/api/kanvas/edit", { path: board, edit: { op: "insert", kind: "image", into, intoTag: "section", x: 20, y: 30, w: 360, h: 200, relative: true, theme: {}, src: "img/foto-saya.png" } });
    const r1 = (await ins.json()) as { select: number; undo: number };
    expect(r1.undo).toBe(1);
    const mv = await post("/api/kanvas/edit", { path: board, edit: { op: "place", id: r1.select, tag: "img", x: 200, y: 40 } });
    expect(mv.status).toBe(200);
    expect(readFileSync(path.join(ws, board), "utf8")).toMatch(/<img data-kv-free src="img\/foto-saya.png" alt="" style="position: absolute; left: 200px; top: 40px; width: 360px; height: 200px/);
    const blk = await post("/api/kanvas/edit", { path: board, edit: { op: "block", kind: "testimonials", after: into, theme: {} } });
    expect(blk.status).toBe(200);
    expect(readFileSync(path.join(ws, board), "utf8")).toContain("What people say");
  });
});
