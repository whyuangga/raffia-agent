// Kanvas stage 3b: motion presets, continuous background, elements over section edges, Tweaks (recolour)
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { KANVAS_SHIM, designModePrompt } from "../src/kanvas.js";
import { applyBoardEdit, boardElements, sanitizeBoardEdit, tagBoardIds } from "../src/kanvas_edit.js";
import { KANVAS_EDITOR } from "../src/kanvas_editor.js";
import { MOTION_CSS, MOTION_JS, localStylesheets, parseColor, readFlow, recolorCss, recolorHtml, usesMotion, withFlow, withMotionRuntime } from "../src/kanvas_motion.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-kmotion-"));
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
<html lang="id">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="style.css">
  <style>
    .btn { background: #D08A4A; color: #fff; }
    a:hover, #cafe { color: #d08a4a; }
    .glow { box-shadow: 0 0 20px rgba(208, 138, 74, 0.4); }
  </style>
</head>
<body>
  <header data-section="Navbar"><a href="#cafe">Kopi</a></header>
  <section data-section="Hero" style="position: relative; overflow: hidden">
    <h1>Kopi sore</h1>
    <a data-kv-free href="#" style="position: absolute; left: 40px; top: 300px; z-index: 5">Pesan</a>
  </section>
  <section data-section="Menu" style="background: #1f1611"><p>Menu</p></section>
</body>
</html>
`;

const idOf = (html: string, pick: (tag: string, attrs: string[]) => boolean) => boardElements(html).findIndex((e) => pick(e.el.tagName, e.el.attrs.map((a) => a.name)));

describe("motion presets", () => {
  it("adds the runtime with the first preset, keeps body numbers and removes it with the last", () => {
    const h1 = idOf(PAGE, (t) => t === "h1");
    const before = boardElements(PAGE).length;
    const a = applyBoardEdit(PAGE, { op: "anim", id: h1, tag: "h1", value: "rise" });
    expect(a.select).toBe(h1);
    expect(a.html).toContain('<h1 data-kv-anim="rise">');
    expect(a.html).toMatch(/<style data-kv-motion="1">[\s\S]*<\/style>\s*<script data-kv-motion="1">[\s\S]*<\/script>\s*<\/head>/);
    expect(boardElements(a.html)).toHaveLength(before);
    expect(usesMotion(a.html)).toBe(true);

    // Change the preset: still one runtime; a section effect next to it
    const hero = boardElements(a.html).findIndex((e) => e.el.attrs.some((x) => x.name === "data-section" && x.value === "Hero"));
    const b = applyBoardEdit(a.html, { op: "anim", id: h1, tag: "h1", value: "float" });
    const c = applyBoardEdit(b.html, { op: "scroll", id: hero, tag: "section", value: "pin" });
    expect(c.html.match(/<script data-kv-motion/g)).toHaveLength(1);
    expect(c.html).toContain('data-kv-anim="float"');
    expect(c.html).toMatch(/<section data-kv-scroll="pin" data-section="Hero"/);

    // Remove both: the page is as it was
    const d = applyBoardEdit(c.html, { op: "anim", id: h1, tag: "h1", value: null });
    const e = applyBoardEdit(d.html, { op: "scroll", id: hero, tag: "section", value: null });
    expect(e.html).toBe(PAGE);
  });

  it("refreshes an old runtime copy and works without a head", () => {
    const old = PAGE.replace("</head>", '  <script data-kv-motion="0">old()</script>\n</head>').replace("<h1>", '<h1 data-kv-anim="fade">');
    const out = withMotionRuntime(old);
    expect(out).not.toContain("old()");
    expect(out).toContain('data-kv-motion="1"');
    const bare = withMotionRuntime('<p data-kv-anim="zoom">x</p>');
    expect(bare.indexOf("data-kv-motion")).toBeLessThan(bare.indexOf("<p "));
  });

  it("checks presets and the runtime is valid script", () => {
    expect(sanitizeBoardEdit({ op: "anim", id: 1, tag: "h1", value: "spin" })).toBeNull();
    expect(sanitizeBoardEdit({ op: "anim", id: 1, tag: "h1", value: null })).toEqual({ op: "anim", id: 1, tag: "h1", value: null });
    expect(sanitizeBoardEdit({ op: "scroll", id: 2, tag: "section", value: "color" })).toEqual({ op: "scroll", id: 2, tag: "section", value: "color" });
    expect(sanitizeBoardEdit({ op: "scroll", id: 2, tag: "section", value: "rise" })).toBeNull();
    expect(() => new Function(MOTION_JS)).not.toThrow();
    expect(MOTION_JS).toContain("prefers-reduced-motion");
    expect(MOTION_JS).toContain("__kvBoard");
    // Pinning only on a real scrolling page: on the canvas, parts that cross the edge stay above the next section
    expect(MOTION_JS).toContain('if(!board)root.classList.add("kv-live")');
    expect(MOTION_CSS).toContain('.kv-live [data-kv-scroll~="pin"]{position:sticky!important');
    expect(MOTION_CSS).not.toMatch(/(^|\n)\[data-kv-scroll~="pin"\]/);
    expect(KANVAS_SHIM).toContain("window.__kvBoard=1");
    expect(KANVAS_SHIM).toContain('scroll:el.getAttribute("data-kv-scroll")');
  });

  it("the board editor pauses, reads the colours and reports parts that stick out", () => {
    for (const s of ['"motion"', '"look"', "requestAnimationFrame", "getAnimations", "data-kv-cross", "m.out = true", "data-kv-anim"]) expect(KANVAS_EDITOR).toContain(s);
    expect(() => new Function(KANVAS_EDITOR.slice("<script>".length, -"</script>".length))).not.toThrow();
  });

  it("the design prompt explains presets, the accent variable and the managed blocks", () => {
    const p = designModePrompt({ options: { kind: "web", tech: "html", libs: [], variants: 1 }, libs: {}, projects: [], vision: false });
    for (const s of ["data-kv-anim", "data-kv-scroll", "data-kv-motion", "data-kv-flow", "--accent", "data-kv-cross"]) expect(p).toContain(s);
  });
});

describe("elements over section edges", () => {
  it("lets a free element out of its section and back", () => {
    const free = idOf(PAGE, (_t, at) => at.includes("data-kv-free"));
    const on = applyBoardEdit(PAGE, { op: "cross", id: free, tag: "a", on: true });
    expect(on.html).toContain('<section data-section="Hero" style="position: relative; overflow: visible; z-index: 2">');
    expect(on.html).toMatch(/<a data-kv-cross data-kv-free href="#" style="position: absolute; left: 40px; top: 300px; z-index: 30">/);
    const off = applyBoardEdit(on.html, { op: "cross", id: free, tag: "a", on: false });
    expect(off.html).toContain('<section data-section="Hero" style="position: relative; overflow: visible">');
    expect(off.html).toContain('<a data-kv-free href="#" style="position: absolute; left: 40px; top: 300px; z-index: 5">');
    // Only free elements
    expect(() => applyBoardEdit(PAGE, { op: "cross", id: idOf(PAGE, (t) => t === "h1"), tag: "h1", on: true })).toThrow();
  });

  it("a drag out of the section turns it on once", () => {
    const free = idOf(PAGE, (_t, at) => at.includes("data-kv-free"));
    const e = sanitizeBoardEdit({ op: "place", id: free, tag: "a", x: 40, y: -30, cross: true })!;
    expect(e).toMatchObject({ op: "place", cross: true });
    const out = applyBoardEdit(PAGE, e);
    expect(out.html).toContain("top: -30px; z-index: 30");
    expect(out.html).toContain("data-kv-cross");
    const again = applyBoardEdit(out.html, { op: "place", id: free, tag: "a", x: 50, y: -40, cross: true });
    expect(again.html.match(/data-kv-cross/g)).toHaveLength(1);
  });
});

describe("continuous background", () => {
  it("writes, reads and removes one background for the page", () => {
    const g = applyBoardEdit(PAGE, sanitizeBoardEdit({ op: "flow", mode: "gradient", a: "#1F1611", b: "#3a2a20" })!);
    expect(g.html).toContain('<style data-kv-flow="gradient">');
    expect(g.html).toContain("linear-gradient(180deg, #1f1611 0%, #3a2a20 100%)");
    expect(g.html).toContain("body > [data-section], body > main > [data-section] { background-color: transparent !important;");
    expect(readFlow(g.html)).toEqual({ mode: "gradient", a: "#1f1611", b: "#3a2a20" });
    const s = withFlow(g.html, { mode: "solid", a: "#fff" });
    expect(s.match(/data-kv-flow/g)).toHaveLength(1);
    expect(readFlow(s)).toEqual({ mode: "solid", a: "#ffffff" });
    expect(withFlow(s, { mode: "off" })).toBe(PAGE);
    expect(readFlow(PAGE)).toEqual({ mode: "off" });
    expect(sanitizeBoardEdit({ op: "flow", mode: "gradient", a: "#fff" })).toBeNull();
    expect(sanitizeBoardEdit({ op: "flow", mode: "solid", a: "red;}</style><script>" })).toBeNull();
  });
});

describe("Tweaks recolour", () => {
  it("parses colours", () => {
    expect(parseColor("#abc")).toEqual({ r: 170, g: 187, b: 204, a: 1 });
    expect(parseColor("#d08a4a80")!.a).toBeCloseTo(0.502, 2);
    expect(parseColor("rgb(208 138 74 / 50%)")).toEqual({ r: 208, g: 138, b: 74, a: 0.5 });
    expect(parseColor("rgba(208,138,74,.4)")).toEqual({ r: 208, g: 138, b: 74, a: 0.4 });
    expect(parseColor("#12345")).toBeNull();
    expect(parseColor("tomato")).toBeNull();
  });

  it("changes values only, keeps transparency and leaves selectors and links alone", () => {
    const from = parseColor("#d08a4a")!;
    const to = parseColor("#2f5d50")!;
    const css = recolorCss("#cafe .x, a:hover { color: #D08A4A; border: 1px solid rgb(208, 138, 74) } .y{background:rgba(208,138,74,.3)}", from, to);
    expect(css.text).toBe("#cafe .x, a:hover { color: #2f5d50; border: 1px solid #2f5d50 } .y{background:rgba(47, 93, 80, 0.3)}");
    expect(css.n).toBe(3);
    const r = recolorHtml(PAGE.replace("<h1>", '<h1 style="color:#d08a4a">').replace("</section>\n  <section", '<svg><path fill="#d08a4a" /></svg></section>\n  <section'), from, to);
    expect(r.n).toBe(5);
    expect(r.text).toContain('<a href="#cafe">');
    expect(r.text).toContain("rgba(47, 93, 80, 0.4)");
    expect(r.text).toContain('fill="#2f5d50"');
    expect(r.text).not.toMatch(/d08a4a/i);
  });

  it("finds the board's own stylesheets", () => {
    const html = `<head><link rel="stylesheet" href="style.css?v=2"><link rel=stylesheet href="../shared/base.css"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><link rel="stylesheet" href="../../_lib/lenis/lenis.css"><link rel="icon" href="a.css"></head>`;
    expect(localStylesheets(html)).toEqual(["style.css", "../shared/base.css"]);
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

describe("stage 3b over HTTP", () => {
  it("recolours the board and its stylesheet together, and undo restores both", async () => {
    const board = "desain/kopi/arah-a/index.html";
    put(board, PAGE);
    put("desain/kopi/arah-a/style.css", "body { color: #d08a4a; }\n#d08a4a { }\n");
    put("src/outside.css", "a { color: #d08a4a }");
    const base = await startServer();
    const post = (body: unknown) => fetch(`${base}/api/kanvas/edit`, { method: "POST", headers: { "Content-Type": "application/json", "Accept-Language": "en" }, body: JSON.stringify(body) });
    const r = await post({ path: board, edit: { op: "recolor", from: "#d08a4a", to: "#2f5d50" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, changed: true, undo: 1 });
    expect(readFileSync(path.join(ws, board), "utf8")).not.toMatch(/#d08a4a/i);
    expect(readFileSync(path.join(ws, "desain/kopi/arah-a/style.css"), "utf8")).toBe("body { color: #2f5d50; }\n#d08a4a { }\n");
    expect(readFileSync(path.join(ws, "src/outside.css"), "utf8")).toContain("#d08a4a");

    // Nothing of that colour left: nothing changes
    const none = await post({ path: board, edit: { op: "recolor", from: "#d08a4a", to: "#000000" } });
    expect(await none.json()).toMatchObject({ changed: false });

    const u = await post({ path: board, undo: true });
    expect(u.status).toBe(200);
    expect(readFileSync(path.join(ws, board), "utf8")).toBe(PAGE);
    expect(readFileSync(path.join(ws, "desain/kopi/arah-a/style.css"), "utf8")).toBe("body { color: #d08a4a; }\n#d08a4a { }\n");
  });

  it("serves boards with numbers that ignore the head blocks", async () => {
    const withAll = withFlow(withMotionRuntime(PAGE.replace("<h1>", '<h1 data-kv-anim="fade">')), { mode: "solid", a: "#000000" });
    const ids = (h: string) => [...tagBoardIds(h).matchAll(/<(\w+)[^>]*data-kv="(\d+)"/g)].map((m) => `${m[1]}${m[2]}`);
    expect(ids(withAll)).toEqual(ids(PAGE.replace("<h1>", '<h1 data-kv-anim="fade">')));
  });
});
