// Kanvas stage 6b: existing projects (markers, source edits, finding projects, the preview proxy)
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { addMarkers } from "../src/kanvas_dev_markers.js";
import { DevEditError, applyDevEdit, applyDevEditDetailed, inspectDevElement, twClasses } from "../src/kanvas_dev_edit.js";
import { classifyLog, devCommand, devDir, findDevProjects, inspectDevProject, startProxy, writeNextShim, writeViteShim } from "../src/kanvas_dev.js";

let ws: string;
const closers: (() => void)[] = [];
beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-kdev-"));
});
afterEach(() => {
  while (closers.length) closers.pop()!();
  rmSync(ws, { recursive: true, force: true });
});

describe("markers", () => {
  it("marks lowercase JSX tags with file:line:col and leaves code alone", () => {
    const src = [
      "export default function App() {",
      "  const ok = i<n && a < b;",
      "  const list = useState<string>([]);",
      "  // <div> in a comment",
      "  return (",
      '    <main className="p-4">',
      "      <h1>Halo</h1>{x && <span>!</span>}",
      "      <Card title='x' />",
      "    </main>",
      "  );",
      "}",
      "const C = () => <p>hi</p>;",
      "function D() { return <b>x</b> }",
    ].join("\n");
    const out = addMarkers(src, "src/App.tsx");
    expect(out).toContain('<main data-raffia-src="src/App.tsx:6:5" className="p-4">');
    expect(out).toContain('<h1 data-raffia-src="src/App.tsx:7:7">Halo</h1>');
    expect(out).toContain('<span data-raffia-src="src/App.tsx:7:26">!</span>');
    expect(out).toContain('<p data-raffia-src="src/App.tsx:12:17">hi</p>');
    expect(out).toContain('<b data-raffia-src="src/App.tsx:13:23">x</b>');
    expect(out).toContain("i<n && a < b");
    expect(out).toContain("useState<string>([])");
    expect(out).toContain("// <div> in a comment");
    expect(out).toContain("<Card title='x' />");
    // Lines stay where they were
    expect(out.split("\n").length).toBe(src.split("\n").length);
    // Running twice does not mark twice
    expect(addMarkers(out, "src/App.tsx")).toBe(out);
  });
});

describe("source edits", () => {
  const app = [
    "export function Hero() {",
    "  return (",
    '    <section className="bg-white py-20">',
    '      <h1 className="text-4xl font-bold text-gray-900">',
    "        Kopi enak",
    "      </h1>",
    "      <p>{subtitle}</p>",
    '      <a href="#menu" style={{ padding: 8 }}>Lihat menu</a>',
    "      <img src={logo} />",
    "    </section>",
    "  );",
    "}",
  ].join("\n");

  it("changes static text only when it matches the page", () => {
    const out = applyDevEdit(app, { line: 4, col: 7, tag: "h1", op: "text", value: "Kopi paling enak {sekali}", old: "Kopi enak", tailwind: true });
    expect(out).toContain('        Kopi paling enak {"{"}sekali{"}"}\n      </h1>');
    expect(() => applyDevEdit(app, { line: 4, col: 7, tag: "h1", op: "text", value: "x", old: "Lain", tailwind: true })).toThrow(DevEditError);
    expect(() => applyDevEdit(app, { line: 7, col: 7, tag: "p", op: "text", value: "x", old: "Sub", tailwind: true })).toThrowError("dynamic");
    expect(() => applyDevEdit(app, { line: 9, col: 7, tag: "img", op: "text", value: "x", old: "", tailwind: true })).toThrowError("selfclosing");
    expect(() => applyDevEdit(app, { line: 2, col: 1, tag: "h1", op: "text", value: "x", old: "", tailwind: true })).toThrowError("notfound");
  });

  it("uses Tailwind classes when the project has Tailwind", () => {
    const c = applyDevEdit(app, { line: 4, col: 7, tag: "h1", op: "color", value: "#B4692E", old: "", tailwind: true });
    expect(c).toContain('<h1 className="text-4xl font-bold text-[#b4692e]">');
    const s = applyDevEdit(app, { line: 4, col: 7, tag: "h1", op: "fontSize", value: "56", old: "", tailwind: true });
    expect(s).toContain('<h1 className="font-bold text-gray-900 text-[56px]">');
    const b = applyDevEdit(app, { line: 3, col: 5, tag: "section", op: "background", value: "#f6efe6", old: "", tailwind: true });
    expect(b).toContain('<section className="py-20 bg-[#f6efe6]">');
    expect(twClasses("md:text-red-500 text-red-500 hover:bg-black bg-white", "background", "#000000")).toBe("md:text-red-500 text-red-500 hover:bg-black bg-[#000000]");
  });

  it("uses style={{ }} otherwise (adding or updating it)", () => {
    const a = applyDevEdit(app, { line: 8, col: 7, tag: "a", op: "color", value: "#ff0000", old: "", tailwind: false });
    expect(a).toContain('<a href="#menu" style={{ padding: 8, color: "#ff0000" }}>');
    const a2 = applyDevEdit(a, { line: 8, col: 7, tag: "a", op: "color", value: "#00ff00", old: "", tailwind: false });
    expect(a2).toContain('style={{ padding: 8, color: "#00ff00" }}');
    const h = applyDevEdit(app, { line: 4, col: 7, tag: "h1", op: "fontSize", value: "40px", old: "", tailwind: false });
    expect(h).toContain('<h1 style={{ fontSize: "40px" }} className="text-4xl');
    expect(() => applyDevEdit(app, { line: 4, col: 7, tag: "h1", op: "color", value: "red", old: "", tailwind: false })).toThrowError("value");
    expect(() => applyDevEdit('<p style={s}>x</p>', { line: 1, col: 1, tag: "p", op: "color", value: "#000000", old: "", tailwind: false })).toThrowError("dynamic");
  });
});

describe("projects", () => {
  const pkg = (dir: string, deps: Record<string, string>, dev = "vite") => {
    mkdirSync(path.join(ws, dir), { recursive: true });
    writeFileSync(path.join(ws, dir, "package.json"), JSON.stringify({ name: path.basename(dir), scripts: { dev }, dependencies: deps }));
  };

  it("finds Vite, Next.js and plain HTML projects", async () => {
    pkg("web-lama", { react: "18", vite: "5", tailwindcss: "4" });
    pkg("apps/toko", { next: "15", react: "19" }, "next dev");
    pkg("server", { express: "4" }, "node index.js");
    mkdirSync(path.join(ws, "landing"));
    writeFileSync(path.join(ws, "landing", "index.html"), "<h1>x</h1>");
    mkdirSync(path.join(ws, "web-lama", "node_modules"));
    mkdirSync(path.join(ws, "desain", "x"), { recursive: true });
    writeFileSync(path.join(ws, "desain", "x", "index.html"), "<h1>x</h1>");
    const found = await findDevProjects(ws);
    expect(found.map((p) => [p.dir, p.kind, p.label]).sort()).toEqual([
      ["apps/toko", "next", "Next.js"],
      ["landing", "static", "HTML"],
      ["web-lama", "vite", "React + Vite"],
    ]);
    const lama = found.find((p) => p.dir === "web-lama")!;
    expect(lama.needsInstall).toBe(false);
    expect(lama.tailwind).toBe(true);
    expect(found.find((p) => p.dir === "apps/toko")!.needsInstall).toBe(true);
    expect(await inspectDevProject(ws, path.join(ws, "server"))).toBeNull();
  });

  it("keeps to the work folder", async () => {
    await expect(devDir(ws, "../")).rejects.toThrow();
    await expect(devDir(ws, "nope")).rejects.toThrow();
    expect(await devDir(ws, ".")).toBe(path.resolve(ws));
  });

  it("builds the dev command and the .raffia config", async () => {
    pkg("v", { react: "18", vite: "5" });
    writeFileSync(path.join(ws, "v", "vite.config.ts"), "export default {}");
    const p = (await inspectDevProject(ws, path.join(ws, "v")))!;
    const shim = await writeViteShim(path.join(ws, "v"), 5199);
    expect(shim).toBe(".raffia/vite.config.mjs");
    const cfg = readFileSync(path.join(ws, "v", ".raffia", "vite.config.mjs"), "utf8");
    expect(cfg).toContain('import own from "../vite.config.ts";');
    expect(cfg).toContain("port: 5199");
    expect(readFileSync(path.join(ws, "v", ".raffia", ".gitignore"), "utf8")).toBe("*\n");
    // The marker function is copied whole and still works
    const mod = await import(path.join(ws, "v", ".raffia", "markers.mjs"));
    expect(mod.addMarkers("const x = <div>a</div>;", "a.tsx")).toBe('const x = <div data-raffia-src="a.tsx:1:11">a</div>;');
    expect(devCommand(p, "vite", 5199, shim)).toEqual({ command: "npm run dev -- --config .raffia/vite.config.mjs --port 5199", markers: true });
    expect(devCommand(p, "vite --config other.ts", 5199, shim).markers).toBe(false);
    expect(devCommand({ ...p, kind: "next" }, "next dev", 3001, null)).toEqual({ command: "npm run dev -- -p 3001", markers: false });
    expect(devCommand({ ...p, kind: "next" }, "next dev --turbo -p 4000", 3001, null).command).toBe("npm run dev");
  });

  it("explains why a server stopped", () => {
    expect(classifyLog("Error: listen EADDRINUSE: address already in use :::5173")).toBe("port");
    expect(classifyLog("Error: Missing env var DATABASE_URL (.env)")).toBe("env");
    expect(classifyLog("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite'")).toBe("deps");
    expect(classifyLog("sh: 1: vite: not found")).toBe("deps");
    expect(classifyLog("TypeError: boom")).toBe("crash");
  });
});

describe("preview proxy", () => {
  it("adds the picker script to pages and lets the Kanvas embed them", async () => {
    const dev = http.createServer((req, res) => {
      if (req.url === "/") {
        res.writeHead(200, { "content-type": "text/html", "x-frame-options": "DENY" });
        res.end(`<!doctype html><html><head><title>t</title></head><body>${req.headers.host}</body></html>`);
      } else if (req.url === "/go") {
        res.writeHead(302, { location: `http://localhost:${(dev.address() as { port: number }).port}/` });
        res.end();
      } else {
        res.writeHead(200, { "content-type": "text/javascript" });
        res.end("console.log(1)");
      }
    });
    await new Promise<void>((r) => dev.listen(0, "127.0.0.1", r));
    closers.push(() => dev.close());
    const port = (dev.address() as { port: number }).port;
    const { server, port: pport } = await startProxy(port);
    closers.push(() => server.close());
    const page = await fetch(`http://127.0.0.1:${pport}/`);
    const html = await page.text();
    expect(page.headers.get("x-frame-options")).toBeNull();
    expect(html).toContain("<head><script data-raffia-kanvas>");
    expect(html).toContain(`localhost:${port}`);
    expect(await (await fetch(`http://127.0.0.1:${pport}/main.js`)).text()).toBe("console.log(1)");
    const go = await fetch(`http://127.0.0.1:${pport}/go`, { redirect: "manual" });
    expect(go.headers.get("location")).toBe("/");
  });
});

describe("Kanvas polish: dynamic text inspection, Next.js shim, spacing & JSX reorder", () => {
  it("detects static vs dynamic JSX text before showing the text input", () => {
    const src = [
      "export function Card({ title }: { title: string }) {",
      "  return (",
      "    <div>",
      "      <h2>Judul Tetap</h2>",
      "      <p>{title}</p>",
      "      <span>Harga: {title}</span>",
      "      <img src='/a.png' />",
      "      <div>Halo <NullBadge /></div>",
      "    </div>",
      "  );",
      "}",
    ].join("\n");
    expect(inspectDevElement(src, { line: 4, col: 7, tag: "h2", old: "Judul Tetap" })).toEqual({ staticText: true });
    expect(inspectDevElement(src, { line: 5, col: 7, tag: "p", old: "Apa saja" })).toEqual({ staticText: false });
    expect(inspectDevElement(src, { line: 6, col: 7, tag: "span", old: "Harga: X" })).toEqual({ staticText: false });
    expect(inspectDevElement(src, { line: 7, col: 7, tag: "img", old: "" })).toEqual({ staticText: false });
    expect(inspectDevElement(src, { line: 8, col: 7, tag: "div", old: "Halo" })).toEqual({ staticText: false });
  });

  it("supports Next.js <Link> & <Image> markers and writes non-destructive .raffia Next.js shim", async () => {
    const nextPage = [
      '"use client";',
      'import Link from "next/link";',
      'import Image from "next/image";',
      "export default function Page() {",
      "  return (",
      '    <main className="p-6">',
      '      <Link href="/about" className="text-blue-600">Tentang Kami</Link>',
      '      <Image src="/hero.png" alt="Hero" width={200} height={100} />',
      "    </main>",
      "  );",
      "}",
    ].join("\n");
    const marked = addMarkers(nextPage, "app/page.tsx");
    expect(marked.split("\n")[0]).toBe('"use client";');
    expect(marked).toContain('<Link data-raffia-src="app/page.tsx:7:7" href="/about"');
    expect(marked).toContain('<Image data-raffia-src="app/page.tsx:8:7" src="/hero.png"');

    // Editing a Next.js <Link> via DOM tag "a" updates <Link> in source
    const editedLink = applyDevEdit(nextPage, {
      line: 7,
      col: 7,
      tag: "a",
      op: "text",
      value: "Hubungi Kami",
      old: "Tentang Kami",
      tailwind: true,
    });
    expect(editedLink).toContain('<Link href="/about" className="text-blue-600">Hubungi Kami</Link>');

    // Next.js .raffia loader + hook + .git/info/exclude
    const projDir = path.join(ws, "next-app");
    mkdirSync(path.join(projDir, ".git", "info"), { recursive: true });
    writeFileSync(path.join(projDir, ".git", "info", "exclude"), "# git exclude\n");
    writeFileSync(path.join(projDir, "package.json"), JSON.stringify({ name: "next-app", scripts: { dev: "next dev --turbopack" }, dependencies: { next: "15.2.0", react: "19.0.0" } }));
    const nextShim = await writeNextShim(projDir);
    expect(nextShim).toBe(".raffia/next-hook.cjs");
    expect(readFileSync(path.join(projDir, ".raffia", ".gitignore"), "utf8")).toBe("*\n");
    expect(readFileSync(path.join(projDir, ".git", "info", "exclude"), "utf8")).toContain(".raffia/");
    const p = (await inspectDevProject(ws, projDir))!;
    expect(devCommand(p, "next dev --turbopack", 3055, nextShim)).toEqual({
      command: "npm run dev -- -p 3055",
      markers: true,
    });
  });

  it("edits spacing (padding, margin, gap), visibility, and reorders static JSX siblings with newPos", () => {
    const src = [
      "export function Sections() {",
      "  return (",
      '    <main className="flex flex-col gap-4 p-6 m-2">',
      '      <section className="py-8"><Select<Option> value={1} /><h1>Pertama</h1></section>',
      '      <section className="py-12"><h2>Kedua</h2></section>',
      "    </main>",
      "  );",
      "}",
    ].join("\n");

    const padded = applyDevEdit(src, { line: 3, col: 5, tag: "main", op: "padding", value: "32", tailwind: true });
    expect(padded).toContain('className="flex flex-col gap-4 m-2 p-[32px]"');
    const gapped = applyDevEdit(padded, { line: 3, col: 5, tag: "main", op: "gap", value: "24", tailwind: true });
    expect(gapped).toContain("gap-[24px]");
    const margined = applyDevEdit(gapped, { line: 3, col: 5, tag: "main", op: "margin", value: "12", tailwind: true });
    expect(margined).toContain("m-[12px]");

    const hidden = applyDevEdit(src, { line: 4, col: 7, tag: "section", op: "display", value: "none", tailwind: true });
    expect(hidden).toContain('<section className="py-8 hidden">');
    const shown = applyDevEdit(hidden, { line: 4, col: 7, tag: "section", value: "", op: "display", tailwind: true });
    expect(shown).toContain('<section className="py-8">');

    const movedDown = applyDevEditDetailed(src, { line: 4, col: 7, tag: "section", op: "move", value: "down", tailwind: true });
    expect(movedDown.code.indexOf("<h2>Kedua</h2>")).toBeLessThan(movedDown.code.indexOf("<h1>Pertama</h1>"));
    expect(movedDown.newPos).toEqual({ line: 5, col: 7 });

    const movedBackUp = applyDevEditDetailed(movedDown.code, {
      line: movedDown.newPos!.line,
      col: movedDown.newPos!.col,
      tag: "section",
      op: "move",
      value: "up",
      tailwind: true,
    });
    expect(movedBackUp.code).toBe(src);
    expect(movedBackUp.newPos).toEqual({ line: 4, col: 7 });
  });
});
