import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildSite,
  cleanDir,
  defaultDir,
  dropThreeImportMap,
  findRefs,
  kanvasBuildNote,
  normalizeSite,
  reactToVite,
  sanitizeBuild,
  SiteError,
} from "../src/kanvas_build.js";

let root: string;
const put = async (rel: string, text: string) => {
  const abs = path.join(root, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, text);
};
const read = (rel: string) => readFile(path.join(root, rel), "utf8");

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "kv-build-"));
  await put("desain/_lib/gsap/gsap.min.js", "/*gsap*/");
  await put("desain/_lib/gsap/ScrollTrigger.min.js", "/*st*/");
  await put("desain/_lib/three/three.module.js", "export {}");
  await put("desain/_lib/three/addons/controls/OrbitControls.js", "export {}");
  await put("desain/_lib/react/react.production.min.js", "/*react*/");
  await put(
    "desain/kopi/arah-a/index.html",
    `<!doctype html><html><head><link rel="stylesheet" href="style.css"><script src="../../_lib/gsap/gsap.min.js"></script></head>
<body><header data-section="Navbar"><a href="menu.html">Menu</a> <a href="#top">Atas</a> <a href="https://x.dev">X</a></header>
<section data-section="Hero" style="background:url('img/bg.png')"><img src="img/logo.svg" srcset="img/logo.svg 1x, img/logo@2x.png 2x" alt=""></section></body></html>`
  );
  await put("desain/kopi/arah-a/style.css", `@import "base.css"; .hero{background:url(img/bg.png)} body{font-family:x}`);
  await put("desain/kopi/arah-a/base.css", `:root{--accent:#b4692e}`);
  await put("desain/kopi/arah-a/img/bg.png", "PNG");
  await put("desain/kopi/arah-a/img/logo.svg", "<svg/>");
  await put("desain/kopi/arah-a/img/logo@2x.png", "PNG2");
  await put("desain/kopi/arah-a/menu.html", `<html><head><link rel="stylesheet" href="style.css"></head><body><a href="index.html">Home</a></body></html>`);
  // The menu page is taken from direction B: its own style.css may not overwrite A's
  await put("desain/kopi/arah-b/menu.html", `<html><head><link rel="stylesheet" href="style.css"></head><body><a href="index.html">Beranda</a><script type="module">import "./menu.js";</script></body></html>`);
  await put("desain/kopi/arah-b/style.css", `.b{color:red}`);
  await put("desain/kopi/arah-b/menu.js", `import { x } from "./util.js"; console.log(x, "./img/none.png");`);
  await put("desain/kopi/arah-b/util.js", `export const x = 1;`);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("Jadikan website: checks", () => {
  it("accepts only folders inside the work folder, not desain/", () => {
    expect(cleanDir("website/kopi")).toBe("website/kopi");
    expect(cleanDir("./website/kopi/")).toBe("website/kopi");
    expect(cleanDir("../luar")).toBeNull();
    expect(cleanDir("desain/kopi")).toBeNull();
    expect(cleanDir(".git/x")).toBeNull();
    expect(cleanDir("a/b/c/d/e")).toBeNull();
    expect(cleanDir("")).toBeNull();
    expect(defaultDir("kopi", "site")).toBe("website/kopi");
    expect(defaultDir("kopi", "app")).toBe("aplikasi/kopi");
  });

  it("needs boards of the project, one per page", () => {
    const ok = normalizeSite({ project: "kopi", pages: ["desain/kopi/arah-a/index.html"], dir: "website/kopi" });
    expect(ok).toMatchObject({ target: "html", overwrite: false });
    expect(() => normalizeSite({ project: "kopi", pages: ["desain/lain/arah-a/index.html"], dir: "website/kopi" })).toThrow(SiteError);
    expect(() => normalizeSite({ project: "kopi", pages: ["desain/kopi/arah-a/index.html", "desain/kopi/arah-b/index.html"], dir: "w" })).toThrow(SiteError);
    expect(() => normalizeSite({ project: "kopi", pages: [], dir: "w" })).toThrow(SiteError);
    expect(() => normalizeSite({ project: "kopi", pages: ["desain/kopi/arah-a/index.html"], dir: "desain/x" })).toThrow(/dir/);
  });

  it("finds references in HTML, CSS and JS", () => {
    const html = `<link href="a.css"><img src="b.png" srcset="c.png 1x, d.png 2x"><a href="https://x">x</a><div style="background:url(e.png)"></div><style>.x{background:url("f.png")}</style><script type="module">import "./g.js";</script><script type="module" src="h.js"></script>`;
    const f = findRefs(html, "html");
    expect(f.refs).toEqual(["a.css", "b.png", "c.png", "d.png", "e.png", "f.png", "./g.js", "h.js"].sort((a, b) => html.indexOf(a) - html.indexOf(b)));
    expect([...f.modules].sort()).toEqual(["./g.js", "h.js"]);
    expect(f.replace((r) => (r === "b.png" ? "img/b.png" : null))).toContain('src="img/b.png"');
    expect(findRefs(`@import "x.css"; a{background:url(y.png)}`, "css").refs).toEqual(["x.css", "y.png"]);
  });
});

describe("Jadikan website: plain HTML", () => {
  it("copies the pages, their files and the libraries, with links that still work", async () => {
    const r = await buildSite(root, normalizeSite({ project: "kopi", pages: ["desain/kopi/arah-a/index.html", "desain/kopi/arah-b/menu.html"], dir: "website/kopi" }));
    expect(r.pages).toEqual([
      { file: "index.html", from: "desain/kopi/arah-a/index.html" },
      { file: "menu.html", from: "desain/kopi/arah-b/menu.html" },
    ]);
    const index = await read("website/kopi/index.html");
    expect(index).toContain('href="style.css"');
    expect(index).toContain('src="lib/gsap/gsap.min.js"');
    expect(index).toContain('href="menu.html"');
    expect(index).toContain('href="https://x.dev"');
    expect(index).toContain("srcset=\"img/logo.svg 1x, img/logo@2x.png 2x\"");
    expect(await read("website/kopi/style.css")).toContain('@import "base.css"');
    expect(await read("website/kopi/base.css")).toContain("--accent");
    expect(await read("website/kopi/img/bg.png")).toBe("PNG");
    // Direction B keeps its own folder for its files
    const menu = await read("website/kopi/menu.html");
    expect(menu).toContain('href="arah-b/style.css"');
    expect(menu).toContain('import "./arah-b/menu.js"');
    expect(await read("website/kopi/arah-b/style.css")).toContain("color:red");
    expect(await read("website/kopi/arah-b/menu.js")).toContain('"./util.js"');
    expect(await read("website/kopi/arah-b/util.js")).toContain("x = 1");
    expect(await read("website/kopi/lib/gsap/ScrollTrigger.min.js")).toBe("/*st*/");
    expect(await read("website/kopi/README.md")).toContain("index.html");
    expect(r.libs).toEqual(["gsap"]);
  });

  it("does not write into a folder with files unless asked", async () => {
    await put("website/kopi/catatan.txt", "punyaku");
    const req = { project: "kopi", pages: ["desain/kopi/arah-a/index.html"], dir: "website/kopi" };
    await expect(buildSite(root, normalizeSite(req))).rejects.toMatchObject({ code: "exists" });
    await buildSite(root, normalizeSite({ ...req, overwrite: true }));
    expect(await read("website/kopi/catatan.txt")).toBe("punyaku");
    expect(await read("website/kopi/index.html")).toContain("<header");
  });

  it.skipIf(process.platform === "win32")("never copies or writes through links that lead outside", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "kv-outside-"));
    try {
      await writeFile(path.join(outside, "rahasia.txt"), "kunci");
      // a design file that is a link to a file outside the work folder
      await rm(path.join(root, "desain/kopi/arah-a/img/logo.svg"));
      await symlink(path.join(outside, "rahasia.txt"), path.join(root, "desain/kopi/arah-a/img/logo.svg"));
      const r = await buildSite(root, normalizeSite({ project: "kopi", pages: ["desain/kopi/arah-a/index.html"], dir: "website/kopi" }));
      expect(r.files).not.toContain("img/logo.svg");
      await expect(stat(path.join(root, "website/kopi/img/logo.svg"))).rejects.toThrow();
      // an existing output folder holding a link to elsewhere
      await mkdir(path.join(root, "web2"), { recursive: true });
      await symlink(outside, path.join(root, "web2/img"));
      await expect(
        buildSite(root, normalizeSite({ project: "kopi", pages: ["desain/kopi/arah-a/index.html"], dir: "web2", overwrite: true }))
      ).rejects.toMatchObject({ code: "dir" });
      await expect(stat(path.join(outside, "bg.png"))).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("makes the first page index.html when there is none", async () => {
    const r = await buildSite(root, normalizeSite({ project: "kopi", pages: ["desain/kopi/arah-b/menu.html"], dir: "web" }));
    expect(r.pages[0]!.file).toBe("index.html");
    expect(await read("web/index.html")).toContain('href="index.html"');
  });
});

describe("Jadikan website: Vite", () => {
  it("puts assets in public/, keeps modules beside the pages and lists every page as an entry", async () => {
    await buildSite(root, normalizeSite({ project: "kopi", pages: ["desain/kopi/arah-a/index.html", "desain/kopi/arah-b/menu.html"], dir: "site", target: "vite" }));
    const index = await read("site/index.html");
    expect(index).toContain('href="/style.css"');
    expect(index).toContain('src="/lib/gsap/gsap.min.js"');
    expect(await read("site/public/style.css")).toContain("@import");
    expect(await read("site/public/lib/gsap/gsap.min.js")).toBe("/*gsap*/");
    expect(await read("site/menu.html")).toContain('import "./arah-b/menu.js"');
    expect(await read("site/arah-b/menu.js")).toContain('"./util.js"');
    expect(await read("site/arah-b/util.js")).toContain("x = 1");
    const pkg = JSON.parse(await read("site/package.json"));
    expect(pkg.scripts).toEqual({ dev: "vite", build: "vite build", preview: "vite preview" });
    expect(pkg.devDependencies.vite).toBeTruthy();
    expect(pkg.dependencies).toBeUndefined();
    const cfg = await read("site/vite.config.js");
    expect(cfg).toContain('"./index.html"');
    expect(cfg).toContain('"./menu.html"');
    expect(await read("site/.gitignore")).toContain("node_modules");
  });

  it("turns a React board into a module with real imports and three.js into an npm import", async () => {
    await put(
      "desain/app/arah-a/index.html",
      `<html><head><script type="importmap">{"imports":{"three":"../../_lib/three/three.module.js","three/addons/":"../../_lib/three/addons/"}}</script>
<script src="../../_lib/react/react.production.min.js"></script><script src="../../_lib/react/react-dom.production.min.js"></script><script src="../../_lib/react/babel.min.js"></script></head>
<body><div id="root"></div><script type="text/babel" data-presets="react">function App(){ return <img src="./logo.png" /> } ReactDOM.createRoot(document.getElementById("root")).render(<App />);</script>
<script type="module">import * as THREE from "three"; console.log(THREE);</script></body></html>`
    );
    await put("desain/app/arah-a/logo.png", "PNG");
    await buildSite(root, normalizeSite({ project: "app", pages: ["desain/app/arah-a/index.html"], dir: "app-web", target: "vite" }));
    const html = await read("app-web/index.html");
    expect(html).not.toContain("_lib/react");
    expect(html).not.toContain("importmap");
    expect(html).toContain('<script type="module" src="/src/index.jsx"></script>');
    expect(html).toContain('from "three"');
    const jsx = await read("app-web/src/index.jsx");
    expect(jsx.startsWith('import React from "react";')).toBe(true);
    expect(jsx).toContain('src="/logo.png"');
    expect(jsx).toContain("ReactDOM.createRoot");
    expect(await read("app-web/public/logo.png")).toBe("PNG");
    const pkg = JSON.parse(await read("app-web/package.json"));
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["react", "react-dom", "three"]);
    expect(pkg.devDependencies["@vitejs/plugin-react"]).toBeTruthy();
    expect(await read("app-web/vite.config.js")).toContain("plugins: [react()]");
  });

  it("helpers: React scripts and the three.js import map", async () => {
    const r = await reactToVite(`<script src="x/_lib/react/react.js"></script><script type="text/babel">a()</script><script type="text/babel">b()</script>`, "src/p.jsx", async () => null);
    expect(r.html).toBe('<script type="module" src="/src/p.jsx"></script>');
    expect(r.jsx).toContain("a()\n\nb()");
    expect((await reactToVite("<p>hi</p>", "src/p.jsx", async () => null)).jsx).toBeNull();
    expect(dropThreeImportMap(`<script type="importmap">{"imports":{"three":"../../_lib/three/three.module.js"}}</script><p>`)).toBe("<p>");
  });
});

describe("chat note", () => {
  it("checks the build request", () => {
    expect(sanitizeBuild({ kind: "site", dir: "website/kopi", target: "vite", pages: ["index.html"], boards: ["desain/kopi/arah-a/index.html", "../x"] })).toEqual({
      kind: "site",
      dir: "website/kopi",
      target: "vite",
      pages: ["index.html"],
      boards: ["desain/kopi/arah-a/index.html"],
    });
    expect(sanitizeBuild({ kind: "app", project: "kopi", dir: "aplikasi/kopi", screens: [] })).toBeNull();
    expect(sanitizeBuild({ kind: "site", dir: "../x" })).toBeNull();
    const app = sanitizeBuild({ kind: "app", project: "kopi", dir: "aplikasi/kopi", screens: ["desain/kopi/arah-a/index.html"], db: "x", auth: "both", pay: "stripe", deploy: true });
    expect(app).toMatchObject({ db: "supabase", auth: "both", pay: "stripe", deploy: true });
  });

  it("tells the model what to do", () => {
    const site = kanvasBuildNote({ kind: "site", dir: "website/kopi", target: "html", pages: ["index.html"], boards: [] });
    expect(site).toContain("website/kopi/");
    expect(site).toContain("never change desain/");
    const app = kanvasBuildNote({ kind: "app", project: "kopi", dir: "aplikasi/kopi", screens: ["desain/kopi/arah-a/index.html"], db: "sqlite", auth: "google", pay: "stripe", deploy: false });
    expect(app).toContain("Plan mode");
    expect(app).toContain("better-sqlite3");
    expect(app).toContain("Stripe");
    expect(app).toContain("Google");
  });
});
