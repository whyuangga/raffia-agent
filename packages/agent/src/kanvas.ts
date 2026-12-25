/**
 * Kanvas (design mode): the agent designs websites, app screens and graphics as real HTML/CSS/JS in
 * `desain/<project>/arah-a|b|c/`, and the app shows every HTML file as a board on an infinite canvas.
 *
 * - The limits are enforced here, not only asked of the model: in Desain mode the agent may look around
 *   (read/search/web/ask) and write only inside desain/<project>/ (never desain/_lib, the shared library copies);
 *   shell and every other tool are refused.
 * - Projects are found from their files (each HTML file is a board; the same file name across directions is one
 *   page), with an optional desain/<project>/kanvas.json for the name, type, tech, graphic size and page names.
 * - Board previews (`/preview/<key>/~kanvas/...`) get a small script that reports the page height and its sections
 *   to the app, and `vh` units pinned to the device height so a 100vh hero does not grow with the board.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  DESIGN_CHECK_TOOL,
  DESIGN_LIBS,
  KANVAS_DIR,
  type DesignLib,
  type DesignOptions,
  type KanvasBoard,
  type KanvasPage,
  type KanvasProject,
  type UiLang,
} from "@raffia/shared";
import { pick } from "./i18n.js";
import { resolveTarget } from "./edit_tools.js";
import { LIB_DIR, type KanvasLib } from "./kanvas_lib.js";
import { moodboardNames, MOODBOARD_TOOL, projectStyleOnDisk } from "./kanvas_notes.js";

/** Tools allowed in Desain mode (write tools only inside desain/<project>/, see blockedInDesign) */
export const DESIGN_ALLOWED = new Set([
  "read_file",
  "search_files",
  "web_search",
  "web_fetch",
  "ask_user",
  "list_skills",
  "use_skill",
  "write_file",
  "edit_file",
  "move_file",
  "delete_file",
  DESIGN_CHECK_TOOL,
]);
const WRITE_TOOLS = new Set(["write_file", "edit_file", "move_file", "delete_file"]);

const KINDS = new Set(["auto", "web", "app", "graphic"]);
const MAX_SIDE = 8000;

/** The chat box's Desain settings, checked (null = not a valid design request). */
export function sanitizeDesign(v: unknown): DesignOptions | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const kind = typeof o.kind === "string" && KINDS.has(o.kind) ? (o.kind as DesignOptions["kind"]) : "auto";
  const tech = o.tech === "react" ? "react" : o.tech === "html" ? "html" : "auto";
  const libs = Array.isArray(o.libs) ? [...new Set(o.libs.filter((l): l is DesignLib => (DESIGN_LIBS as readonly string[]).includes(l as string)))] : "auto";
  const variants = o.variants === 1 ? 1 : 3;
  const out: DesignOptions = { kind, tech, libs, variants };
  const s = o.size as Record<string, unknown> | undefined;
  if (s && typeof s === "object") {
    const w = Math.round(Number(s.w));
    const h = Math.round(Number(s.h));
    if (w >= 16 && h >= 16 && w <= MAX_SIDE && h <= MAX_SIDE) {
      out.size = { w, h, ...(typeof s.label === "string" && s.label.trim() ? { label: s.label.trim().slice(0, 60) } : {}) };
    }
  }
  return out;
}

/** Libraries to have ready before the design starts (React designs also need React + Babel); "auto" ones come later */
export function libsFor(o: DesignOptions): KanvasLib[] {
  return [...(o.libs === "auto" ? [] : o.libs), ...(o.tech === "react" ? (["react"] as const) : [])];
}

const LIB_REF = /_lib\/(gsap|three|lenis|tailwind|react)\//g;

/** Libraries a written design file refers to (../../_lib/gsap/… → gsap) */
export function libsReferenced(text: string): KanvasLib[] {
  return [...new Set([...text.matchAll(LIB_REF)].map((m) => m[1] as KanvasLib))];
}

function insideDir(abs: string, dir: string): string | null {
  const rel = path.relative(dir, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel;
}

/** A path the agent may write in Desain mode: inside desain/<project>/ (not desain/_lib, no dot folders). */
export async function designWritable(root: string, p: string): Promise<boolean> {
  if (!p.trim()) return false;
  const t = await resolveTarget(root, p).catch(() => null);
  if (!t || !t.inside) return false;
  const base = path.resolve(root, KANVAS_DIR);
  const rel = insideDir(t.abs, base);
  if (!rel) return false;
  // Symlinks inside desain/ may not lead elsewhere
  const realBase = await realpath(base).catch(async () => path.join(await realpath(root).catch(() => path.resolve(root)), KANVAS_DIR));
  if (!insideDir(t.real, realBase)) return false;
  const parts = rel.split(path.sep);
  if (parts.length < 2) return false;
  if (parts[0] === LIB_DIR || parts.some((seg) => seg.startsWith("."))) return false;
  return true;
}

/** Refusal for a tool call Desain mode does not allow, or null when it may run. */
export async function blockedInDesign(name: string, args: Record<string, unknown>, root: string, lang?: UiLang): Promise<string | null> {
  if (!DESIGN_ALLOWED.has(name)) {
    return pick(
      lang,
      `Mode Desain: tool ${name} tidak dipakai di sini. Desain hanya menulis file di ${KANVAS_DIR}/<proyek>/. Kalau perlu perintah atau mengubah file lain, minta pengguna pindah ke mode Agent.`,
      `Design mode: the ${name} tool is not used here. Design mode only writes files in ${KANVAS_DIR}/<project>/. If commands or other files are needed, ask the user to switch to Agent mode.`
    );
  }
  if (!WRITE_TOOLS.has(name)) return null;
  const paths = name === "move_file" ? [String(args.from ?? ""), String(args.to ?? "")] : [String(args.path ?? "")];
  for (const p of paths) {
    if (!(await designWritable(root, p))) {
      return pick(
        lang,
        `Mode Desain hanya boleh mengubah file di dalam ${KANVAS_DIR}/<proyek>/ (bukan ${KANVAS_DIR}/${LIB_DIR}): ${p || "(path kosong)"}. Untuk file lain, minta pengguna pindah ke mode Agent.`,
        `Design mode may only change files inside ${KANVAS_DIR}/<project>/ (not ${KANVAS_DIR}/${LIB_DIR}): ${p || "(empty path)"}. For other files, ask the user to switch to Agent mode.`
      );
    }
  }
  return null;
}

// ---------------------------------------------------------------- prompt

const KIND_TEXT: Record<DesignOptions["kind"], string> = {
  auto: "AUTO (you choose): website, app screens or a graphic, from the request",
  web: "website (landing page / marketing site)",
  app: "app / SaaS screens",
  graphic: "graphic (social post, story, thumbnail, poster, banner, card, slide…)",
};

const LIB_TEXT: Record<KanvasLib, string> = {
  gsap: 'GSAP + ScrollTrigger: <script src="../../_lib/gsap/gsap.min.js"></script><script src="../../_lib/gsap/ScrollTrigger.min.js"></script>',
  lenis: 'Lenis smooth scroll: <link rel="stylesheet" href="../../_lib/lenis/lenis.css"><script src="../../_lib/lenis/lenis.min.js"></script> (new Lenis({ autoRaf: true }); with GSAP: lenis.on("scroll", ScrollTrigger.update))',
  three:
    'three.js (ES modules): <script type="importmap">{"imports":{"three":"../../_lib/three/three.module.js","three/addons/":"../../_lib/three/addons/"}}</script> then <script type="module">import * as THREE from "three"; import { OrbitControls } from "three/addons/controls/OrbitControls.js"; import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";</script> (only these addons exist)',
  tailwind: 'Tailwind CSS v4 (browser build): <script src="../../_lib/tailwind/tailwind.js"></script>; custom theme in <style type="text/tailwindcss">',
  react:
    'React 18 + JSX without a build: <script src="../../_lib/react/react.production.min.js"></script><script src="../../_lib/react/react-dom.production.min.js"></script><script src="../../_lib/react/babel.min.js"></script> then <script type="text/babel" data-presets="react"> … ReactDOM.createRoot(document.getElementById("root")).render(<App />) </script> (globals React/ReactDOM, no import statements, no npm)',
};

export interface DesignRun {
  options: DesignOptions;
  /** Libraries that are ready in desain/_lib (false = could not be downloaded) */
  libs: Partial<Record<KanvasLib, boolean>>;
  /** Makes libraries ready the first time a written file refers to them ("auto" libraries) */
  ensure?: (libs: KanvasLib[]) => Promise<Partial<Record<KanvasLib, boolean>>>;
  /** Existing project folders (desain/<slug>) */
  projects: string[];
  /** The model sees images: design_check returns screenshots */
  vision: boolean;
}

/** System prompt for Desain mode (model-only). */
export function designModePrompt(run: DesignRun): string {
  const o = run.options;
  const dirs = o.variants === 3 ? "arah-a/, arah-b/ and arah-c/ (three clearly different directions: layout, type, colour, mood)" : "arah-a/ only (one direction)";
  const libs = Object.entries(run.libs) as [KanvasLib, boolean][];
  const missing = libs.filter(([, ok]) => !ok).map(([l]) => l);
  const autoLibs = o.libs === "auto";
  // Auto: every library may be used (fetched the first time a file refers to it); chosen: only the ready ones
  const usable = autoLibs
    ? (["gsap", "lenis", "three", "tailwind", ...(o.tech === "html" ? [] : ["react"])] as KanvasLib[]).filter((l) => run.libs[l] !== false)
    : libs.filter(([, ok]) => ok).map(([l]) => l);
  const size = o.size ? `${o.size.w}×${o.size.h} px${o.size.label ? ` (${o.size.label})` : ""}` : "";
  const tech =
    o.tech === "react" ? "React (JSX in the page, see library notes)" : o.tech === "html" ? "plain HTML/CSS/JS" : "AUTO (you choose): plain HTML/CSS/JS by default; React for app screens with a lot of interaction/state";
  const anyAuto = o.kind === "auto" || o.tech === "auto" || autoLibs || (o.kind !== "web" && o.kind !== "app" && !o.size);
  return [
    "DESIGN MODE (Kanvas) is ON. You are a senior product/web/graphic designer who designs in real HTML/CSS/JS. Every HTML file you write appears live as a board on the user's infinite canvas next to this chat.",
    `Type: ${KIND_TEXT[o.kind]}. Tech: ${tech}. Directions: ${dirs}.${size ? ` Graphic size: ${size}.` : o.kind === "graphic" ? " Graphic size: AUTO (pick the usual size for the purpose, e.g. 1080×1080 Instagram post, 1080×1920 story, 1280×720 YouTube thumbnail, A4 794×1123)." : ""}`,
    anyAuto
      ? `CHOICES MARKED AUTO are yours. Decide from the request. When the request really leaves an important choice open (e.g. "a design for my coffee shop": website or Instagram post?), call ask_user ONCE before designing with 2-4 concrete options, your recommendation first (and say why in its description), covering only the open choices (type, size, style direction…). Otherwise decide yourself. Either way, start your final answer with one short line saying what you chose (type · tech · size/libraries) and that it can be changed with the Desain button in the chat box.`
      : "",
    `The user can change type/tech between messages (also by mistake). When continuing a project whose kanvas.json "kind" or "tech" differs from the current choice, ask once with ask_user: convert this project to the new choice, or start a new project (recommend one).`,
    "FILES (enforced: you can only write inside desain/<project>/; shell and other tools are off in this mode):",
    `- One project per design: desain/<project-slug>/ (lowercase-kebab).${run.projects.length ? ` Existing projects: ${run.projects.slice(0, 20).join(", ")} — continue the right one when the request is about it.` : ""}`,
    `- Each direction is a folder: desain/<project>/${o.variants === 3 ? "arah-a|arah-b|arah-c" : "arah-a"}/index.html, with its own CSS/JS/SVG files next to it if needed. More screens or slides = more HTML files in the same direction folder (dashboard.html, login.html, slide-2.html…), linked with relative links so clicking works in the preview. The same file name across directions is one page of the canvas.`,
    '- Write desain/<project>/kanvas.json first: {"name": "…", "kind": "web|app|graphic", "tech": "html|react", "size": {"w":1080,"h":1080} (graphics only), "pages": [{"file": "index.html", "name": "…"}]}.',
    "- Never edit desain/_lib/ (shared offline library copies). Do not load anything from CDNs; Google Fonts are fine (they need internet).",
    "LAYOUT:",
    "- Websites and apps: design desktop first at 1440 px wide, responsive with CSS so it also works at 834 px (tablet) and 390 px (phone) — the canvas has a PC / tablet / phone switch. The board grows with the page; no fixed body height.",
    '- Build pages from top-level sections, each marked with data-section="<short name>" (navbar and footer too): <header data-section="Navbar">, <section data-section="Hero">… The canvas shows section lines only in its Edit view, so never draw borders or gaps between sections yourself. A seamless look is welcome: backgrounds may flow across sections, elements may overlap section edges, full-screen sections use min-height: 100vh.',
    "- POINTED CHANGES: when a message points at one part of a board (a file mention plus a tag/class/text snippet, a section name, or an area given as x/y/width/height px at a screen width), change ONLY that part with edit_file and keep the rest of the file exactly as it is. An area means: put the new content at that spot of that section. A section with data-kv-space is empty space the user made for new content: replace it with real content and remove data-kv-space (keep its height as a guide unless asked otherwise).",
    "- The user can also edit boards by hand (text, colours, fonts, sizes, section order and height): those land as inline style attributes and plain changes in the file. Read the file before editing it and keep the user's changes.",
    '- The user can also place free elements by hand (marked data-kv-free, position: absolute with left/top in px inside their section, which then gets position: relative), add ready-made sections (navbar, gallery, form, testimonials, footer with a scoped class kv-<kind>-xxxx and their own <style>) and draw new empty boards. Keep them where they are unless asked. When asked to make a board fit phones and tablets, keep the desktop look identical and use media queries: free elements may move into the flow or get new positions at 834 px and 390 px so nothing is cut off, overlaps text or scrolls sideways.',
    "- App / SaaS screens: realistic sample data (names, numbers, dates, prices in the user's language and currency), and also the empty, loading and error states (as extra sections or screens). Typical screens: landing, pricing, login, dashboard, tables, forms, charts (inline SVG or canvas), settings. No real backend.",
    `- Graphics: every board is exactly ${size || "the chosen size"}: html, body { margin: 0; width/height = that size; overflow: hidden }. RGB colours. A carousel = slide-1.html, slide-2.html… in each direction.`,
    "- Images: no stock photos from the internet; use tasteful placeholders drawn in code (gradients, shapes, inline SVG) and say the user can upload real images later.",
    "- Motion is allowed inside designs (hover, reveal, scroll effects, live 3D) when it fits the request.",
    '- KANVAS PRESETS (the user can also set them by hand; keep them unless asked): data-kv-anim="fade|rise|left|right|zoom|hover|float|parallax" on any element (appears on scroll, grows on hover, floats gently, scroll parallax) and data-kv-scroll="pin|parallax|color|reveal" on a section (stays pinned while the next section slides over it, its content drifts on scroll, the page background turns to this section\'s colour, fades in). You may use them too. They run on a small runtime in <head> (<style data-kv-motion> and <script data-kv-motion>): never edit or remove those blocks while a preset is used; for other motion write your own CSS/JS. <style data-kv-flow> is the continuous background the user chose for the page, <style data-kv-project-style> / <link data-kv-project-fonts> are the project-wide colours, fonts and corner radius the user chose, and data-kv-cross marks a free element that shows over the edge of its section: keep them all.',
    "- Write the main accent colour once as a CSS variable (:root { --accent: …; }) and use var(--accent) everywhere, so the Tweaks panel can change it in one go.",
    usable.length
      ? `LIBRARIES (${autoLibs ? "AUTO: use only what the design needs; each is fetched and kept offline the first time a file refers to it" : "chosen by the user, ready offline"}; paths are relative to a direction folder):\n${usable.map((l) => `- ${LIB_TEXT[l]}`).join("\n")}`
      : "LIBRARIES: none chosen — plain CSS/JS.",
    missing.length ? `NOT AVAILABLE (download failed / offline): ${missing.join(", ")} — design without it and tell the user.` : "",
    `- MOODBOARDS: the user can collect references on a moodboard (pictures, colours, labels, sticky notes). When a message refers to one, look at it first with ${MOODBOARD_TOOL} and follow its mood, colours and notes.`,
    "- PEN MARKS: a message may point at a spot the user circled with the Pen (x/y/width/height px at a screen width, like an area). Change what is inside that spot.",
    "WORK:",
    run.vision
      ? `- After writing a board, check it with ${DESIGN_CHECK_TOOL} (screenshot) and fix what looks wrong before you answer.`
      : `- This model cannot see images: ${DESIGN_CHECK_TOOL} still reports page height, sections and errors, but tell the user the visual check was skipped.`,
    "- Changes to an existing design: change only the part asked for (edit_file with small exact edits), keep the rest identical.",
    "- Finish with a short answer in the user's language: what each direction is, then honest caveats (placeholder content, what was not checked). Suggest next steps: pick a direction, ask for variations of one section, add a section.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** One line for Agent mode when the work folder has designs (so edits there keep the Kanvas conventions). */
export const KANVAS_AGENT_HINT =
  "Kanvas designs live in desain/<project>/arah-*/ (HTML files = boards, data-section marks sections, desain/_lib = shared offline libraries). Edits there show up live on the user's canvas.";

export const DESIGN_CHECK_SCHEMA = {
  type: "function" as const,
  function: {
    name: DESIGN_CHECK_TOOL,
    description:
      "Kanvas: open a design board (an HTML file in desain/) in a real browser and report its page height, sections and console/network errors, " +
      "plus a screenshot when the model can see images. Use it after writing or changing a board, then fix what looks wrong.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Board HTML file, e.g. desain/kopi-senja/arah-a/index.html" },
        device: { type: "string", enum: ["pc", "tablet", "hp"], description: "Width: pc 1440, tablet 834, hp (phone) 390. Default pc." },
        section: { type: "integer", minimum: 1, description: "Only this section (1-based, in page order)." },
      },
      required: ["path"],
    },
  },
};

// ---------------------------------------------------------------- projects on disk

const MAX_PROJECTS = 60;
const MAX_FILES = 400;
const MAX_MANIFEST = 64 * 1024;

interface Manifest {
  name?: unknown;
  kind?: unknown;
  tech?: unknown;
  size?: { w?: unknown; h?: unknown };
  pages?: unknown;
}

const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** A board file of a project: direction folder ("" = project root) + file name */
interface Found {
  dir: string;
  file: string;
}

async function walk(dir: string, depth: number, out: { html: Found[]; newest: Map<string, number>; count: number }, top: string, rel = ""): Promise<void> {
  if (out.count > MAX_FILES) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === LIB_DIR) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0) await walk(abs, depth - 1, out, rel ? top : e.name, rel ? `${rel}/${e.name}` : e.name);
      continue;
    }
    if (!e.isFile()) continue;
    out.count++;
    const st = await stat(abs).catch(() => null);
    const t = st?.mtimeMs ?? 0;
    const key = rel ? top : "";
    out.newest.set(key, Math.max(out.newest.get(key) ?? 0, t));
    // Boards: HTML files in the project root or directly in a direction folder
    if (/\.html?$/i.test(e.name) && !rel.includes("/")) out.html.push({ dir: rel, file: e.name });
  }
}

const cleanText = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

async function readProject(root: string, slug: string): Promise<KanvasProject | null> {
  const dir = path.join(root, KANVAS_DIR, slug);
  let manifest: Manifest = {};
  try {
    const raw = await readFile(path.join(dir, "kanvas.json"));
    if (raw.length <= MAX_MANIFEST) manifest = JSON.parse(raw.toString("utf8")) as Manifest;
  } catch {
    // no (valid) kanvas.json: everything is found from the files
  }
  const found = { html: [] as Found[], newest: new Map<string, number>(), count: 0 };
  await walk(dir, 1, found, "");
  // Stage 6a: a project may hold only moodboards (no boards yet)
  const moodboards = await moodboardNames(dir, slug);
  if (!found.html.length && !moodboards.length) return null;
  const w = Math.round(Number(manifest.size?.w));
  const h = Math.round(Number(manifest.size?.h));
  const size = w >= 16 && h >= 16 && w <= MAX_SIDE && h <= MAX_SIDE ? { w, h } : null;
  const kind = manifest.kind === "web" || manifest.kind === "app" || manifest.kind === "graphic" ? manifest.kind : size ? "graphic" : "web";
  const tech = manifest.tech === "react" ? "react" : "html";
  // Page names / order from kanvas.json, then index first, then by name (slide-2 before slide-10)
  const named = new Map<string, string>();
  // A page can have its own size (a graphic frame drawn by the user in another size)
  const pageSize = new Map<string, { w: number; h: number }>();
  if (Array.isArray(manifest.pages)) {
    for (const p of manifest.pages as Record<string, unknown>[]) {
      const file = cleanText(p?.file, 120);
      if (!file) continue;
      named.set(file.toLowerCase(), cleanText(p?.name, 60));
      const s = p?.size as { w?: unknown; h?: unknown } | undefined;
      const pw = Math.round(Number(s?.w));
      const ph = Math.round(Number(s?.h));
      if (pw >= 16 && ph >= 16 && pw <= MAX_SIDE && ph <= MAX_SIDE) pageSize.set(file.toLowerCase(), { w: pw, h: ph });
    }
  }
  const order = [...named.keys()];
  const files = [...new Set(found.html.map((f) => f.file))].sort((a, b) => {
    const ia = order.indexOf(a.toLowerCase());
    const ib = order.indexOf(b.toLowerCase());
    if (ia !== ib) return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
    if (/^index\.html?$/i.test(a) !== /^index\.html?$/i.test(b)) return /^index\.html?$/i.test(a) ? -1 : 1;
    return natural.compare(a, b);
  });
  const pages: KanvasPage[] = files.map((file) => {
    const own = pageSize.get(file.toLowerCase()) ?? size;
    const boards: KanvasBoard[] = found.html
      .filter((f) => f.file === file)
      .sort((a, b) => natural.compare(a.dir, b.dir))
      .map((f) => ({
        path: [KANVAS_DIR, slug, f.dir, f.file].filter(Boolean).join("/"),
        title: f.dir,
        ...(kind === "graphic" && own ? { w: own.w, h: own.h } : {}),
        updatedAt: Math.round(found.newest.get(f.dir) ?? 0),
      }));
    return { name: named.get(file.toLowerCase()) || file.replace(/\.html?$/i, ""), boards };
  });
  const style = await projectStyleOnDisk(dir);
  return {
    slug,
    name: cleanText(manifest.name, 80) || slug,
    kind,
    tech,
    pages,
    updatedAt: Math.round(Math.max(0, ...found.newest.values())),
    ...(moodboards.length ? { moodboards } : {}),
    ...(style ? { style } : {}),
  };
}

/** Every Kanvas project of the work folder, newest first. */
export async function listKanvasProjects(root: string): Promise<KanvasProject[]> {
  const base = path.join(root, KANVAS_DIR);
  const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
  const slugs = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("_")).map((e) => e.name).slice(0, MAX_PROJECTS);
  const projects = (await Promise.all(slugs.map((s) => readProject(root, s).catch(() => null)))).filter((p): p is KanvasProject => p !== null);
  return projects.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** A board path the app may render / export: an HTML file inside desain/ (not the libraries). */
export function isBoardPath(rel: string): boolean {
  const parts = rel.split("/");
  return parts[0] === KANVAS_DIR && parts.length >= 3 && parts[1] !== LIB_DIR && /\.html?$/i.test(rel) && !parts.some((s) => s === ".." || s.startsWith("."));
}

// ---------------------------------------------------------------- board previews

/** URL prefix (after /preview/<key>/) of board previews; relative links keep it, so CSS files get it too */
export const KANVAS_PREFIX = "~kanvas/";

const VH = /(?<![\w.#-])(-?(?:\d+\.?\d*|\.\d+))(?:s|d|l)?vh\b/gi;

/** `100vh` → `calc(100 * var(--kanvas-vh))` (the board script sets --kanvas-vh to 1% of the device height) */
export function rewriteVh(css: string): string {
  return css.replace(VH, "calc($1 * var(--kanvas-vh))");
}

/** rewriteVh for the CSS inside an HTML page (style elements and style attributes only) */
export function rewriteHtmlVh(html: string): string {
  return html
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, a: string, css: string, b: string) => a + rewriteVh(css) + b)
    .replace(/(\sstyle\s*=\s*)("[^"]*"|'[^']*')/gi, (_m, a: string, v: string) => a + rewriteVh(v));
}

/**
 * Runs first in a board preview: pins vh / innerHeight to the device height (?kh=), rewrites vh in styles added
 * later (Tailwind's browser build), and posts the page height + sections to the app (on load and on resize).
 */
export const KANVAS_SHIM = `<script>(function(){var q=new URLSearchParams(location.search),kh=+q.get("kh")||0,root=document.documentElement;root.style.setProperty("--kanvas-vh",kh>0?kh/100+"px":"1vh");if(kh>0){try{Object.defineProperty(window,"innerHeight",{get:function(){return kh},configurable:true})}catch(e){}}var RE=/(^|[^\\w.#-])(-?(?:\\d+\\.?\\d*|\\.\\d+))(?:s|d|l)?vh\\b/gi;function fix(el){var t=el.textContent;if(!t||!/vh\\b/i.test(t))return;var n=t.replace(RE,function(m,p,v){return p+"calc("+v+" * var(--kanvas-vh))"});if(n!==t)el.textContent=n}try{new MutationObserver(function(ms){ms.forEach(function(m){var t=m.target;if(m.type==="characterData"){if(t.parentNode&&t.parentNode.tagName==="STYLE")fix(t.parentNode)}else{if(t.tagName==="STYLE")fix(t);m.addedNodes.forEach(function(n){if(n.tagName==="STYLE")fix(n)})}})}).observe(root,{childList:true,subtree:true,characterData:true})}catch(e){}if(window.parent===window)return;window.__kvBoard=1;function secs(){var l=[].slice.call(document.querySelectorAll("[data-section]"));if(!l.length&&document.body)l=[].slice.call(document.body.children).filter(function(e){return/^(SECTION|HEADER|FOOTER|NAV|MAIN)$/.test(e.tagName)});return l}var last="";function report(){var b=document.body;if(!b)return;var h=Math.ceil(Math.max(root.scrollHeight,b.scrollHeight));var s=secs().map(function(el,i){var r=el.getBoundingClientRect();return{name:(el.getAttribute("data-section")||el.id||el.tagName.toLowerCase()).slice(0,40),top:Math.round(r.top+scrollY),height:Math.round(r.height),kv:el.hasAttribute("data-kv")?+el.getAttribute("data-kv"):null,space:el.hasAttribute("data-kv-space"),scroll:el.getAttribute("data-kv-scroll")||"",tag:el.tagName.toLowerCase()}});var m=JSON.stringify([h,s]);if(m===last)return;last=m;parent.postMessage({kanvas:1,type:"size",h:h,sections:s},"*")}var tm=0;function soon(){clearTimeout(tm);tm=setTimeout(report,120)}document.addEventListener("DOMContentLoaded",function(){soon();try{new ResizeObserver(soon).observe(document.body)}catch(e){}});addEventListener("load",soon);setTimeout(report,1500);setTimeout(report,4000)})();</script>`;
