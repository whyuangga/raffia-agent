/**
 * Kanvas stage 4b: Jadikan website / Jadikan aplikasi.
 *
 * - `buildSite` turns the chosen board of each page into a real website folder (e.g. website/<project>/), without AI:
 *   the pages keep their file names (the first one becomes index.html), the files they refer to are copied along
 *   (relative links rewritten), and the offline libraries come from desain/_lib into lib/. Two shapes:
 *   - "html": plain files, open index.html or put the folder on any static host;
 *   - "vite": a Vite project (multi-page). Assets go to public/, React designs (JSX run by Babel in the page)
 *     become src/<page>.jsx with real imports, three.js comes from npm.
 * - `kanvasBuildNote` is the model-only note sent with the chat turn that follows (Agent mode tidies the website;
 *   Rencana mode plans a real app from the app screens: database, login, payments, deploy).
 */
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { KANVAS_DIR, type KanvasBuild, type UiLang } from "@raffia/shared";
import { pick } from "./i18n.js";
import { isBoardPath, libsReferenced } from "./kanvas.js";
import { LIB_DIR, type KanvasLib } from "./kanvas_lib.js";
import { resolveTarget } from "./edit_tools.js";

export type SiteTarget = "html" | "vite";

export interface SiteRequest {
  project: string;
  /** The board used for each page, in page order (desain/<project>/…/<page>.html) */
  pages: string[];
  target: SiteTarget;
  /** Output folder, relative to the work folder */
  dir: string;
  /** Write into a folder that already has files (same names are replaced, other files stay) */
  overwrite: boolean;
}

export interface SiteResult {
  dir: string;
  target: SiteTarget;
  /** Page files, in page order (the first is index.html) */
  pages: { file: string; from: string }[];
  /** Every file written, relative to `dir` */
  files: string[];
  libs: KanvasLib[];
}

export class SiteError extends Error {
  constructor(
    readonly code: "invalid" | "dir" | "exists" | "missing" | "too-big",
    message: string = code
  ) {
    super(message);
  }
}

export const MAX_PAGES = 50;
const MAX_FILES = 2000;
const MAX_BYTES = 200 * 1024 * 1024;
const SLUG = /^[a-z0-9][a-z0-9._-]*$/i;

/** Version pins of the generated Vite project (the same majors as Raffia's own web app; React 18 like desain/_lib) */
export const VITE_DEPS = {
  vite: "^8.4.1",
  "@vitejs/plugin-react": "^6.3.1",
  react: "^18.3.1",
  "react-dom": "^18.3.1",
  three: "^0.187.0",
};

const toSlash = (p: string) => p.split(path.sep).join("/");

/** A clean output folder: relative, inside the work folder, not desain/ or a dot folder, at most 4 levels */
export function cleanDir(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const parts = v.replace(/\\/g, "/").trim().replace(/^\.\/+/, "").replace(/\/+$/, "").split("/").filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  if (parts.some((s) => s === ".." || s.startsWith(".") || s.length > 60 || !/^[\p{L}\p{N} ._()-]+$/u.test(s))) return null;
  if (parts[0]!.toLowerCase() === KANVAS_DIR || parts[0] === "node_modules") return null;
  return parts.join("/");
}

/** The request body, checked (throws SiteError "invalid" / "dir") */
export function normalizeSite(body: Record<string, unknown>): SiteRequest {
  const project = typeof body.project === "string" ? body.project : "";
  if (!SLUG.test(project) || project.startsWith("_")) throw new SiteError("invalid");
  const raw = Array.isArray(body.pages) ? body.pages : [];
  const pages = raw.filter((p): p is string => typeof p === "string").slice(0, MAX_PAGES);
  if (!pages.length || pages.length !== raw.length) throw new SiteError("invalid");
  const seen = new Set<string>();
  for (const p of pages) {
    if (!isBoardPath(p) || p.split("/")[1] !== project) throw new SiteError("invalid");
    // One board per page (the page is the file name)
    const name = path.posix.basename(p).toLowerCase();
    if (seen.has(name)) throw new SiteError("invalid");
    seen.add(name);
  }
  const dir = cleanDir(body.dir);
  if (!dir) throw new SiteError("dir");
  return { project, pages, target: body.target === "vite" ? "vite" : "html", dir, overwrite: body.overwrite === true };
}

/** Default output folder of a project: website/<slug> or aplikasi/<slug> */
export function defaultDir(slug: string, kind: "site" | "app"): string {
  return `${kind === "app" ? "aplikasi" : "website"}/${slug}`;
}

// ---------------------------------------------------------------- references

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\{|\$)/i;
const ASSET_EXT = "js|mjs|jsx|json|css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm|mp3|wav|ogg|glb|gltf|bin|hdr|txt";

/** Splits "img/a.png?v=2#x" into the path and the rest */
function splitRef(ref: string): [string, string] {
  const i = ref.search(/[?#]/);
  return i < 0 ? [ref, ""] : [ref.slice(0, i), ref.slice(i)];
}

/**
 * Every relative reference in an HTML / CSS / JS text, with a function that writes the text back with new values.
 * HTML: src/href/poster/data-src/srcset attributes, url() and @import in CSS (style blocks and attributes), relative
 * string literals with a file extension in scripts. CSS: url() / @import. JS: relative string literals.
 */
export function findRefs(
  text: string,
  kind: "html" | "css" | "js"
): { refs: string[]; /** HTML: references loaded as ES modules (script type=module src, imports inside module scripts) */ modules: Set<string>; replace: (map: (ref: string) => string | null) => string } {
  const modules = new Set<string>();
  type Hit = { start: number; end: number; ref: string };
  const hits: Hit[] = [];
  const add = (start: number, value: string) => {
    const v = value.trim();
    if (!v || EXTERNAL.test(v) || v.startsWith("/")) return;
    const lead = value.indexOf(v);
    hits.push({ start: start + lead, end: start + lead + v.length, ref: v });
  };
  const css = (offset: number, s: string) => {
    for (const m of s.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)) add(offset + m.index! + m[0].indexOf(m[2]!, 4), m[2]!);
    for (const m of s.matchAll(/@import\s+(["'])([^"']+)\1/gi)) add(offset + m.index! + m[0].indexOf(m[2]!), m[2]!);
  };
  const js = (offset: number, s: string) => {
    const re = new RegExp(`(["'\`])((?:\\.{1,2}/)[^"'\`\\s]*?\\.(?:${ASSET_EXT}))\\1`, "gi");
    for (const m of s.matchAll(re)) add(offset + m.index! + 1, m[2]!);
  };
  if (kind === "css") css(0, text);
  else if (kind === "js") js(0, text);
  else {
    // Blocks first (their insides are not attributes), then the tags outside them
    const blocks: [number, number][] = [];
    for (const m of text.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style>/gi)) {
      css(m.index! + m[1]!.length, m[2]!);
      blocks.push([m.index! + m[1]!.length, m.index! + m[1]!.length + m[2]!.length]);
    }
    for (const m of text.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/gi)) {
      const before = hits.length;
      js(m.index! + m[1]!.length, m[2]!);
      const isModule = /\btype\s*=\s*["']module["']/i.test(m[1]!);
      if (isModule) for (const h of hits.slice(before)) modules.add(h.ref);
      const src = isModule ? /\ssrc\s*=\s*["']([^"']+)["']/i.exec(m[1]!)?.[1]?.trim() : undefined;
      if (src) modules.add(src);
      blocks.push([m.index! + m[1]!.length, m.index! + m[1]!.length + m[2]!.length]);
    }
    const inBlock = (i: number) => blocks.some(([a, b]) => i >= a && i < b);
    for (const m of text.matchAll(/\s(src|href|poster|data-src)\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
      if (inBlock(m.index!)) continue;
      const v = m[3] ?? m[4] ?? "";
      add(m.index! + m[0].length - 1 - v.length, v);
    }
    for (const m of text.matchAll(/\ssrcset\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
      if (inBlock(m.index!)) continue;
      const v = m[2] ?? m[3] ?? "";
      const base = m.index! + m[0].length - 1 - v.length;
      let pos = 0;
      for (const part of v.split(",")) {
        const url = part.trim().split(/\s+/)[0] ?? "";
        if (url) add(base + pos + part.indexOf(url), url);
        pos += part.length + 1;
      }
    }
    for (const m of text.matchAll(/\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
      if (inBlock(m.index!)) continue;
      const v = m[2] ?? m[3] ?? "";
      css(m.index! + m[0].length - 1 - v.length, v);
    }
  }
  hits.sort((a, b) => a.start - b.start);
  // Overlaps (a literal also matched as an attribute): keep the first
  const clean = hits.filter((h, i) => i === 0 || h.start >= hits[i - 1]!.end);
  return {
    refs: clean.map((h) => h.ref),
    modules,
    replace: (map) => {
      let out = "";
      let at = 0;
      for (const h of clean) {
        const next = map(h.ref);
        if (next === null) continue;
        out += text.slice(at, h.start) + next;
        at = h.end;
      }
      return out + text.slice(at);
    },
  };
}

const LIB_LEFT = /(?:\.\.?\/)+_lib\//g;

function kindOf(file: string): "html" | "css" | "js" | null {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".css") return "css";
  if (ext === ".js" || ext === ".mjs" || ext === ".jsx") return "js";
  return null;
}

/** Relative link from the folder of `fromFile` to `toFile` (both output paths with forward slashes) */
function relLink(fromFile: string, toFile: string): string {
  const r = path.posix.relative(path.posix.dirname(fromFile), toFile);
  return r.startsWith(".") ? r : r || path.posix.basename(toFile);
}

// ---------------------------------------------------------------- React (Babel in the page) → Vite

const REACT_HEADER =
  'import React from "react";\nimport * as ReactDOMBase from "react-dom";\nimport * as ReactDOMClient from "react-dom/client";\nconst ReactDOM = { ...ReactDOMBase, ...ReactDOMClient };\n\n';

/**
 * A React board for Vite: the scripts of desain/_lib/react (React, ReactDOM, Babel) go, the JSX of every
 * `<script type="text/babel">` moves to one module (returned as `jsx`, null = no JSX in the page) that the page loads.
 * `readSrc` reads a JSX file a babel script points at with src=.
 */
export async function reactToVite(html: string, entry: string, readSrc: (ref: string) => Promise<string | null>): Promise<{ html: string; jsx: string | null }> {
  let out = html.replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']*_lib\/react\/[^"']*["'][^>]*>\s*<\/script>\s*/gi, "");
  const parts: string[] = [];
  const babel = /<script\b([^>]*\btype\s*=\s*["']text\/(?:babel|jsx)["'][^>]*)>([\s\S]*?)<\/script>/gi;
  for (const m of out.matchAll(babel)) {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(m[1]!)?.[1];
    const code = src ? await readSrc(src) : m[2]!;
    if (code && code.trim()) parts.push(code.trim());
  }
  if (!parts.length) return { html: out, jsx: null };
  let first = true;
  out = out.replace(babel, () => {
    if (!first) return "";
    first = false;
    return `<script type="module" src="/${entry}"></script>`;
  });
  return { html: out, jsx: REACT_HEADER + parts.join("\n\n") + "\n" };
}

/** three.js from npm in a Vite project: the import map pointing at desain/_lib/three goes */
export function dropThreeImportMap(html: string): string {
  return html.replace(/<script\b[^>]*type\s*=\s*["']importmap["'][^>]*>[\s\S]*?_lib\/three\/[\s\S]*?<\/script>\s*/gi, "");
}

// ---------------------------------------------------------------- build

interface Job {
  src: string;
  /** Served path (forward slashes, from the site root) */
  out: string;
  /** Loaded as an ES module: in a Vite project it stays next to the pages (bundled), not in public/ */
  module: boolean;
}

async function isFile(p: string): Promise<boolean> {
  return (await stat(p).catch(() => null))?.isFile() ?? false;
}

async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(abs, base)));
    else if (e.isFile()) out.push(toSlash(path.relative(base, abs)));
  }
  return out;
}

/** Makes the website folder (see the file comment). Throws SiteError. */
export async function buildSite(root: string, req: SiteRequest, lang?: UiLang): Promise<SiteResult> {
  const t = await resolveTarget(root, req.dir).catch(() => null);
  if (!t || !t.inside) throw new SiteError("dir");
  const outRoot = t.abs;
  const st = await stat(outRoot).catch(() => null);
  if (st && !st.isDirectory()) throw new SiteError("dir");
  if (st && !req.overwrite && (await readdir(outRoot)).length) throw new SiteError("exists");

  const realRoot = await realpath(root).catch(() => path.resolve(root));
  const projectDir = path.join(realRoot, KANVAS_DIR, req.project);
  const libRoot = path.join(realRoot, KANVAS_DIR, LIB_DIR);
  const vite = req.target === "vite";
  const inside = (abs: string, dir: string) => {
    const r = path.relative(dir, abs);
    return !!r && !r.startsWith("..") && !path.isAbsolute(r);
  };
  /** The file's real place (links followed) is still in the project or desain/_lib: a link to elsewhere is skipped */
  const readable = async (abs: string) => {
    const real = await realpath(abs).catch(() => null);
    return !!real && (inside(real, projectDir) || inside(real, libRoot));
  };

  // Pages: their file names, the first one is index.html
  const boards = await Promise.all(
    req.pages.map(async (p) => {
      const abs = await realpath(path.join(realRoot, p)).catch(() => null);
      if (!abs || !inside(abs, projectDir) || !(await isFile(abs))) throw new SiteError("missing", p);
      return { rel: p, abs };
    })
  );
  const names = boards.map((b) => path.basename(b.abs));
  if (!names.some((n) => /^index\.html?$/i.test(n))) names[0] = "index.html";
  const pageByAbs = new Map(boards.map((b, i) => [b.abs, names[i]!]));
  const pageByName = new Map(boards.map((b, i) => [path.basename(b.abs).toLowerCase(), names[i]!]));
  const primary = path.dirname(boards[0]!.abs);

  const assetOut = new Map<string, string>(); // source → asset path
  const taken = new Map<string, string>(); // asset path → source
  const libs = new Set<KanvasLib>();
  const queue: Job[] = [];
  const files: { out: string; data: Buffer | string }[] = [];
  let bytes = 0;
  const jsxFiles: { out: string; code: string }[] = [];

  const assetRoot = vite ? "public/" : "";
  const boardDirs = [...new Set([primary, ...boards.map((b) => path.dirname(b.abs))])];
  /** Where a source file of the project goes, in "served" paths (from the site root; unique). Files of another
   * direction than the first page's keep their folder name (arah-b/style.css), so equal names do not clash. */
  const placeAsset = (src: string, module = false): string => {
    module = module && vite && /\.(?:m?js|jsx)$/i.test(src);
    const key = `${module ? "m" : "a"}:${src}`;
    const known = assetOut.get(key);
    if (known) return known;
    const own = boardDirs.filter((d) => inside(src, d)).sort((a, b) => b.length - a.length)[0];
    let rel = !own
      ? toSlash(path.relative(projectDir, src))
      : own === primary
        ? toSlash(path.relative(primary, src))
        : toSlash(path.join(own === projectDir ? "utama" : path.basename(own), path.relative(own, src)));
    const ext = path.posix.extname(rel);
    for (let n = 2; taken.has(rel.toLowerCase()) || pageByName.has(rel.toLowerCase()) || rel.toLowerCase().startsWith("lib/"); n++) {
      rel = rel.toLowerCase().startsWith("lib/") ? `files/${rel}` : `${rel.slice(0, rel.length - ext.length).replace(/-\d+$/, "")}-${n}${ext}`;
    }
    taken.set(rel.toLowerCase(), src);
    assetOut.set(key, rel);
    queue.push({ src, out: rel, module });
    return rel;
  };

  /** Served path of an output file: Vite serves public/ at the root */
  const served = (out: string) => (vite && out.startsWith("public/") ? out.slice("public/".length) : out);
  /**
   * New value of one reference (null = keep). `mode`: a page at the root, a copied asset (css/js), or a Vite JSX
   * module in src/. Vite pages and JSX point at public files with absolute paths (/style.css), the rest is relative.
   */
  const mapRef = (srcFile: string, outFile: string, mode: "page" | "asset" | "jsx", modules?: Set<string>) => (ref: string): string | null => {
    const v = mapOne(srcFile, outFile, mode, modules, ref);
    // "./x.js" stays "./…" (a bare "x.js" in an import would be read as a package name)
    return v !== null && ref.startsWith("./") && !/^(?:\.|\/|[a-z][a-z0-9+.-]*:)/i.test(v) ? `./${v}` : v;
  };
  const mapOne = (srcFile: string, outFile: string, mode: "page" | "asset" | "jsx", modules: Set<string> | undefined, ref: string): string | null => {
    const [p, rest] = splitRef(ref);
    let decoded = p;
    try {
      decoded = decodeURIComponent(p);
    } catch {
      // keep it as written
    }
    const abs = path.resolve(path.dirname(srcFile), decoded);
    const from = served(outFile);
    const to = (target: string) => (vite && mode !== "asset" ? `/${target}` : relLink(from, target)) + rest;
    // Offline libraries: desain/_lib/<lib>/… → lib/<lib>/… (three.js comes from npm in a Vite project)
    if (inside(abs, libRoot)) {
      const sub = toSlash(path.relative(libRoot, abs));
      const lib = sub.split("/")[0] as KanvasLib;
      libs.add(lib);
      if (vite && lib === "three") return sub === "three/three.module.js" ? "three" : sub.startsWith("three/addons/") ? sub : to(`lib/${sub}`);
      return to(`lib/${sub}`);
    }
    // Links between pages (always relative: pages sit at the root)
    if (/\.html?$/i.test(abs)) {
      const page = pageByAbs.get(abs) ?? pageByName.get(path.basename(abs).toLowerCase());
      return page ? relLink(from, page) + rest : null;
    }
    if (!inside(abs, projectDir)) return null;
    // Vite bundles ES modules: they stay beside the pages and are linked relatively
    if (vite && modules?.has(ref)) return relLink(from, placeAsset(abs, true)) + rest;
    return to(placeAsset(abs));
  };
  /** References to desain/_lib that are no plain file path (an import map's "three/addons/" prefix) */
  const libLeft = (text: string, outFile: string, mode: "page" | "asset" | "jsx") =>
    text.replace(LIB_LEFT, vite && mode !== "asset" ? "/lib/" : relLink(served(outFile), "lib/x").slice(0, -1));

  const push = (out: string, data: Buffer | string) => {
    bytes += typeof data === "string" ? Buffer.byteLength(data) : data.length;
    if (files.length >= MAX_FILES || bytes > MAX_BYTES) throw new SiteError("too-big");
    files.push({ out, data });
  };

  // Pages
  for (let i = 0; i < boards.length; i++) {
    const b = boards[i]!;
    const out = names[i]!;
    let html = await readFile(b.abs, "utf8");
    for (const l of libsReferenced(html)) libs.add(l);
    if (vite && libs.has("three")) html = dropThreeImportMap(html);
    if (vite && /_lib\/react\//.test(html)) {
      const entry = `src/${out.replace(/\.html?$/i, "")}.jsx`;
      const r = await reactToVite(html, entry, async (ref) => {
        const abs = path.resolve(path.dirname(b.abs), splitRef(ref)[0]);
        return inside(abs, projectDir) && (await readable(abs)) ? readFile(abs, "utf8").catch(() => null) : null;
      });
      html = r.html;
      if (r.jsx) {
        const f = findRefs(r.jsx, "js");
        jsxFiles.push({ out: entry, code: libLeft(f.replace(mapRef(b.abs, entry, "jsx")), entry, "jsx") });
      }
    }
    const f = findRefs(html, "html");
    push(out, libLeft(f.replace(mapRef(b.abs, out, "page", f.modules)), out, "page"));
  }
  for (const j of jsxFiles) push(j.out, j.code);

  // Files the pages refer to (and the files those refer to)
  while (queue.length) {
    const job = queue.shift()!;
    if (!(await isFile(job.src)) || !(await readable(job.src))) continue;
    const out = job.module ? job.out : `${assetRoot}${job.out}`;
    const kind = kindOf(job.src);
    if (kind === "css" || kind === "js") {
      const text = await readFile(job.src, "utf8");
      for (const l of libsReferenced(text)) libs.add(l);
      const f = findRefs(text, kind);
      // Imports inside a bundled module are modules too
      const mods = job.module ? new Set(f.refs.filter((r) => /\.(?:m?js|jsx)(?:[?#]|$)/i.test(r))) : undefined;
      push(out, libLeft(f.replace(mapRef(job.src, out, "asset", mods)), out, "asset"));
    } else push(out, await readFile(job.src));
  }

  // Libraries (whole folders; three.js comes from npm in a Vite project unless a classic page still loads it)
  for (const lib of libs) {
    if (vite && (lib === "react" || lib === "three")) continue;
    const dir = path.join(libRoot, lib);
    for (const f of await listFiles(dir)) {
      if (await readable(path.join(dir, f))) push(`${assetRoot}lib/${lib}/${f}`, await readFile(path.join(dir, f)));
    }
  }

  // Project files
  if (vite) {
    const react = jsxFiles.length > 0;
    const deps: Record<string, string> = {};
    if (react) Object.assign(deps, { react: VITE_DEPS.react, "react-dom": VITE_DEPS["react-dom"] });
    if (libs.has("three")) deps.three = VITE_DEPS.three;
    const devDeps: Record<string, string> = { vite: VITE_DEPS.vite, ...(react ? { "@vitejs/plugin-react": VITE_DEPS["@vitejs/plugin-react"] } : {}) };
    const pkg = {
      name: req.project.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "website",
      private: true,
      version: "0.1.0",
      type: "module",
      scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
      ...(Object.keys(deps).length ? { dependencies: deps } : {}),
      devDependencies: devDeps,
    };
    push("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
    const inputs = names.map((n) => `      ${JSON.stringify(n.replace(/\.html?$/i, "").replace(/[^a-z0-9_]/gi, "_"))}: fileURLToPath(new URL(${JSON.stringify(`./${n}`)}, import.meta.url)),`).join("\n");
    push(
      "vite.config.js",
      `import { fileURLToPath } from "node:url";\nimport { defineConfig } from "vite";\n${react ? 'import react from "@vitejs/plugin-react";\n' : ""}\n// Every page of the website is its own entry\nexport default defineConfig({\n${react ? "  plugins: [react()],\n" : ""}  build: {\n    rollupOptions: {\n      input: {\n${inputs}\n      },\n    },\n  },\n});\n`
    );
    push(".gitignore", "node_modules\ndist\n.env\n");
  }
  push("README.md", readme(req, names, lang));

  // Write (folders first). A link inside an existing output folder must not lead the writing elsewhere.
  await mkdir(outRoot, { recursive: true });
  const realOut = await realpath(outRoot);
  // The folder itself (links followed) stays in the work folder and out of desain/
  if (!inside(realOut, realRoot) || realOut === path.join(realRoot, KANVAS_DIR) || inside(realOut, path.join(realRoot, KANVAS_DIR))) throw new SiteError("dir");
  for (const f of files) {
    const abs = path.join(outRoot, ...f.out.split("/"));
    await mkdir(path.dirname(abs), { recursive: true });
    const realDir = await realpath(path.dirname(abs));
    if (realDir !== realOut && !inside(realDir, realOut)) throw new SiteError("dir");
    const old = await realpath(abs).catch(() => null);
    if (old && !inside(old, realOut)) throw new SiteError("dir");
    if (typeof f.data === "string") await writeFile(abs, f.data, "utf8");
    else await writeFile(abs, f.data);
  }
  return {
    dir: req.dir,
    target: req.target,
    pages: names.map((file, i) => ({ file, from: boards[i]!.rel })),
    files: files.map((f) => f.out),
    libs: [...libs],
  };
}

function readme(req: SiteRequest, names: string[], lang?: UiLang): string {
  const pages = names.map((n) => `- ${n}`).join("\n");
  if (req.target === "vite") {
    return pick(
      lang,
      `# ${req.project}\n\nWebsite dari desain Kanvas Raffia (proyek Vite).\n\nHalaman:\n${pages}\n\n## Menjalankan\n\nPerlu Node.js (versi 20 atau lebih baru).\n\n\`\`\`\nnpm install\nnpm run dev\n\`\`\`\n\n## Membuat versi online\n\n\`\`\`\nnpm run build\n\`\`\`\n\nHasilnya ada di folder \`dist/\`. Folder ini bisa diunggah ke Vercel, Netlify, atau hosting statis lain.\n`,
      `# ${req.project}\n\nWebsite from a Raffia Kanvas design (Vite project).\n\nPages:\n${pages}\n\n## Run it\n\nNeeds Node.js (version 20 or newer).\n\n\`\`\`\nnpm install\nnpm run dev\n\`\`\`\n\n## Build for the web\n\n\`\`\`\nnpm run build\n\`\`\`\n\nThe result is in \`dist/\`. Upload that folder to Vercel, Netlify or any static host.\n`
    );
  }
  return pick(
    lang,
    `# ${req.project}\n\nWebsite dari desain Kanvas Raffia (HTML biasa).\n\nHalaman:\n${pages}\n\n## Membuka\n\nBuka \`index.html\` di browser. Semua library ada di folder \`lib/\`, jadi bisa dibuka tanpa internet (kecuali font dari Google Fonts).\n\n## Membuat versi online\n\nUnggah seluruh folder ini ke Vercel, Netlify, GitHub Pages, atau hosting statis lain.\n`,
    `# ${req.project}\n\nWebsite from a Raffia Kanvas design (plain HTML).\n\nPages:\n${pages}\n\n## Open it\n\nOpen \`index.html\` in a browser. Every library is in \`lib/\`, so it works offline (except fonts from Google Fonts).\n\n## Put it online\n\nUpload this whole folder to Vercel, Netlify, GitHub Pages or any static host.\n`
  );
}

// ---------------------------------------------------------------- chat note (model-only)

const DB = new Set(["supabase", "sqlite", "none"]);
const AUTH = new Set(["email", "google", "both", "none"]);

/** The chat request's Kanvas build note, checked (null = none / invalid) */
export function sanitizeBuild(v: unknown): KanvasBuild | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const paths = (x: unknown) => (Array.isArray(x) ? x.filter((p): p is string => typeof p === "string" && isBoardPath(p)).slice(0, MAX_PAGES) : []);
  const dir = cleanDir(o.dir);
  if (!dir) return null;
  if (o.kind === "site") {
    const pages = Array.isArray(o.pages) ? o.pages.filter((p): p is string => typeof p === "string" && p.length <= 120 && /\.html?$/i.test(p)).slice(0, MAX_PAGES) : [];
    return { kind: "site", dir, target: o.target === "vite" ? "vite" : "html", pages, boards: paths(o.boards) };
  }
  if (o.kind === "app") {
    const project = typeof o.project === "string" && SLUG.test(o.project) ? o.project : "";
    const screens = paths(o.screens);
    if (!project || !screens.length) return null;
    return {
      kind: "app",
      project,
      dir,
      screens,
      db: typeof o.db === "string" && DB.has(o.db) ? (o.db as "supabase" | "sqlite" | "none") : "supabase",
      auth: typeof o.auth === "string" && AUTH.has(o.auth) ? (o.auth as "email" | "google" | "both" | "none") : "email",
      pay: o.pay === "stripe" ? "stripe" : "none",
      deploy: o.deploy === true,
    };
  }
  return null;
}

/** Model-only instructions for the chat turn after Jadikan website / Jadikan aplikasi */
export function kanvasBuildNote(b: KanvasBuild): string {
  if (b.kind === "site") {
    return [
      `KANVAS → WEBSITE. The user just turned Kanvas boards into a real website in ${b.dir}/ (${b.target === "vite" ? "a Vite multi-page project: pages at the root, assets and libraries in public/, React pages as src/<page>.jsx" : "plain HTML: pages at the root, libraries in lib/"}). Raffia copied the files; nothing was tidied yet.`,
      b.pages.length ? `Pages: ${b.pages.join(", ")}${b.boards.length ? ` (from ${b.boards.join(", ")})` : ""}.` : "",
      "Tidy it into a finished website, working ONLY inside that folder (never change desain/, the boards stay as they are):",
      "- Keep the look identical to the boards at 1440 px. Make every page work at 834 px and 390 px: hand-placed free elements (data-kv-free, position: absolute) move into the flow or get new positions in media queries so nothing overlaps text, is cut off or scrolls sideways.",
      "- Navbar and footer links point at the right pages (index.html is the home page); links to pages that do not exist become anchors or are removed. Remove empty placeholder sections (data-kv-space) and Kanvas-only attributes that do nothing (data-kv-free, data-kv-cross may stay where CSS uses them; keep data-kv-anim / data-kv-scroll, the data-kv-motion blocks, and any data-kv-project-style / data-kv-project-fonts blocks).",
      "- Add a <title>, meta description, favicon link if missing, and alt texts. Keep sample texts but list in your answer what the user should replace (texts, pictures, contact details).",
      b.target === "vite"
        ? "- If running commands is allowed and Node.js is installed, run npm install and npm run build in that folder and fix build errors. If Node.js is missing, say how to install it (nodejs.org) instead."
        : "- No build step: the folder must work by opening index.html.",
      "Finish with a short, simple summary: what you changed, how to open it, and how to put it online (e.g. Vercel: drag the folder in, or the Vercel CLI).",
    ]
      .filter(Boolean)
      .join("\n");
  }
  const db =
    b.db === "supabase"
      ? "Supabase (Postgres): @supabase/supabase-js in the app, a SQL migration file (supabase/migrations/…) with the tables, foreign keys and Row Level Security policies, env VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY"
      : b.db === "sqlite"
        ? "SQLite: a small Node server (Express + better-sqlite3) in server/ with a REST API and a schema file; the Vite dev server proxies /api to it"
        : "no database: keep data in memory / localStorage for now";
  const auth =
    b.auth === "none"
      ? "no login"
      : `login with ${b.auth === "both" ? "email + password and Google" : b.auth === "google" ? "Google" : "email + password"}${b.db === "supabase" ? " via Supabase Auth" : b.db === "sqlite" ? " via the Node server (hashed passwords, httpOnly session cookie; Google through OAuth on the server)" : ""}; protected screens redirect to login`;
  const pay =
    b.pay === "stripe"
      ? `payments with Stripe: a Checkout Session created on the server (${b.db === "sqlite" ? "the Node server" : "a Vercel function in api/"}), a webhook that marks the purchase/subscription as paid, the secret key only on the server`
      : "no payments";
  return [
    `KANVAS → APP. The user wants a real, working app built from the app screens designed on the Kanvas (project desain/${b.project}/).`,
    `Screens (boards, in order): ${b.screens.join(", ")}.`,
    `Choices: ${db}; ${auth}; ${pay}; ${b.deploy ? "put it online on Vercel (vercel.json if needed, list every env var to set in Vercel)" : "runs locally for now (deploying comes later)"}. App folder: ${b.dir}/.`,
    "How to build it:",
    "- React + Vite + react-router: one route per screen, shared navbar/sidebar as components. Port each board's HTML/CSS faithfully so the app looks the same as the designs (reuse their CSS, same colours/fonts/spacing; responsive like the boards).",
    "- Replace the sample data with real data from the database (create, read, update, delete where the screens show forms/tables), keep the empty, loading and error states of the designs.",
    "- Secrets go in .env (never in the code or in git), with a .env.example listing every variable and where to get it. Add a README with setup steps in simple words.",
    "- If Supabase / Stripe / Vercel tools (MCP) are connected you may use them; otherwise write the code and tell the user exactly what to create in those dashboards.",
    "- Never change desain/ (the designs stay).",
    "RIGHT NOW you are in Plan mode: do not build yet. Look at the screens, then propose the build plan as concrete tasks in order (project setup, database tables, login, each screen with its real data, payments, deploy, test). Ask with ask_user only if something important is unclear. The user starts the build with Jalankan.",
  ].join("\n");
}

/** User-facing text of a failed build */
export function siteErrorText(lang: UiLang | undefined, e: unknown): { status: number; error: string } {
  if (e instanceof SiteError) {
    switch (e.code) {
      case "exists":
        return { status: 409, error: pick(lang, "Folder itu sudah berisi file.", "That folder already has files.") };
      case "dir":
        return { status: 400, error: pick(lang, "Nama folder tidak bisa dipakai. Pakai folder di dalam folder kerja, bukan desain/.", "That folder name cannot be used. Use a folder inside the work folder, not desain/.") };
      case "missing":
        return { status: 404, error: pick(lang, `Papan tidak ditemukan: ${e.message}`, `Board not found: ${e.message}`) };
      case "too-big":
        return { status: 413, error: pick(lang, "Desainnya terlalu besar untuk dijadikan website sekaligus.", "The design is too big to turn into a website in one go.") };
      default:
        return { status: 400, error: pick(lang, "Pilihan tidak valid.", "Invalid choices.") };
    }
  }
  return { status: 500, error: pick(lang, `Gagal membuat website: ${(e as Error)?.message ?? e}`, `Could not make the website: ${(e as Error)?.message ?? e}`) };
}
