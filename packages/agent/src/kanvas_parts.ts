/**
 * Kanvas stage 3a: things the user adds to a design by hand, without the AI.
 *
 * - Parts: free elements (text, heading, button, image, box, circle, card) placed at a spot of a section with
 *   position: absolute (marked data-kv-free, so they can be dragged later), and ready-made sections (navbar,
 *   gallery, form, testimonials, footer). Both take the look of the design they land in: its fonts, text colour,
 *   background, accent colour and corner radius, measured in the board page (the "theme").
 * - Frames (Bingkai): a new empty board drawn by the user: a new page in a direction, a new direction of the current
 *   page, or a whole new project.
 *
 * All the HTML is made here from fixed templates; the only values that come from the request are checked numbers,
 * colours, fonts and a name (escaped).
 */
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { KANVAS_DIR, type UiLang } from "@raffia/shared";
import { pick } from "./i18n.js";
import { LIB_DIR } from "./kanvas_lib.js";
import { cleanProjectStyle, withProjectStyle } from "./kanvas_motion.js";

export const FREE_KINDS = ["text", "heading", "button", "image", "box", "circle", "card"] as const;
export const BLOCK_KINDS = ["navbar", "gallery", "form", "testimonials", "footer"] as const;
export type FreeKind = (typeof FREE_KINDS)[number];
export type BlockKind = (typeof BLOCK_KINDS)[number];
export type PartKind = FreeKind | BlockKind;

export const isFreeKind = (k: unknown): k is FreeKind => (FREE_KINDS as readonly unknown[]).includes(k);
export const isBlockKind = (k: unknown): k is BlockKind => (BLOCK_KINDS as readonly unknown[]).includes(k);

/** The look of the spot a part lands in (measured in the board page) */
export interface PartTheme {
  font: string;
  headFont: string;
  fg: string;
  bg: string;
  accent: string;
  accentFg: string;
  radius: string;
}

export const DEFAULT_THEME: PartTheme = {
  font: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  headFont: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  fg: "#1d1d1f",
  bg: "#ffffff",
  accent: "#1d1d1f",
  accentFg: "#ffffff",
  radius: "10px",
};

const COLOR = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([0-9a-z\s.,%/+-]{1,80}\)|[a-z]{3,20})$/i;
const FONT = /^[\w\s"',.-]{1,160}$/;
const RADIUS = /^\d{1,3}(?:\.\d+)?px$/;

/** Theme values from the request, each checked (a bad or missing one falls back to the default) */
export function sanitizeTheme(raw: unknown): PartTheme {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const color = (v: unknown, d: string) => (typeof v === "string" && COLOR.test(v.trim()) && !/^(transparent|inherit|initial|unset|currentcolor)$/i.test(v.trim()) ? v.trim() : d);
  const font = (v: unknown, d: string) => (typeof v === "string" && FONT.test(v.trim()) ? v.trim() : d);
  const radius = (v: unknown) => {
    const s = typeof v === "string" ? v.trim() : "";
    if (!RADIUS.test(s)) return DEFAULT_THEME.radius;
    // A pill button (999px) would turn cards and images into pills: keep the corner soft instead
    return parseFloat(s) > 40 ? "24px" : s;
  };
  const fg = color(o.fg, DEFAULT_THEME.fg);
  const bg = color(o.bg, DEFAULT_THEME.bg);
  const t: PartTheme = {
    font: font(o.font, DEFAULT_THEME.font),
    headFont: font(o.headFont, font(o.font, DEFAULT_THEME.headFont)),
    fg,
    bg,
    accent: color(o.accent, fg),
    accentFg: color(o.accentFg, bg),
    radius: radius(o.radius),
  };
  return t;
}

/** Is this colour dark (rgb()/#hex only; anything else counts as light)? */
export function isDark(color: string): boolean {
  let r: number, g: number, b: number;
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(color);
  if (m) [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    const h = /^#([0-9a-f]{3}|[0-9a-f]{6})/i.exec(color)?.[1];
    if (!h) return false;
    const full = h.length === 3 ? h.replace(/./g, "$&$&") : h;
    [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
  }
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const px = (n: number) => `${Math.round(n)}px`;

/** Default size of a free part (px), also used by the app for the ghost while placing */
export const FREE_SIZE: Record<FreeKind, { w: number; h: number }> = {
  text: { w: 320, h: 54 },
  heading: { w: 520, h: 56 },
  button: { w: 150, h: 48 },
  image: { w: 360, h: 240 },
  box: { w: 240, h: 160 },
  circle: { w: 160, h: 160 },
  card: { w: 300, h: 300 },
};

/** Placeholder picture drawn in code (no stock photos): soft gradient + a small mountain/sun sign */
function placeholder(t: PartTheme, radius: string, extra = ""): string {
  const dark = isDark(t.bg);
  const shade = dark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.06)";
  return (
    `<div role="img" aria-label="" style="display: grid; place-items: center; background: linear-gradient(135deg, ${shade}, ${t.accent}); border-radius: ${radius}; overflow: hidden${extra}">` +
    `<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="${attr(t.accentFg)}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.85" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/></svg></div>`
  );
}

export interface FreePartOpts {
  kind: FreeKind;
  x: number;
  y: number;
  w?: number;
  h?: number;
  theme: PartTheme;
  lang?: UiLang;
  /** Uploaded picture (relative to the board, e.g. img/foto.png) for kind "image" */
  src?: string;
}

/** One free element (position: absolute at x/y inside its section) */
export function freePartHtml(o: FreePartOpts): string {
  const t = o.theme;
  const L = (id: string, en: string) => esc(pick(o.lang, id, en));
  const size = FREE_SIZE[o.kind];
  const w = Math.round(Math.min(4000, Math.max(8, o.w ?? size.w)));
  const h = Math.round(Math.min(4000, Math.max(8, o.h ?? size.h)));
  const pos = `position: absolute; left: ${px(o.x)}; top: ${px(o.y)}`;
  const z = "z-index: 5";
  const st = (s: string) => `style="${attr(s)}"`;
  switch (o.kind) {
    case "text":
      return `<p data-kv-free ${st(`${pos}; width: ${px(w)}; margin: 0; font-family: ${t.font}; font-size: 18px; line-height: 1.5; color: ${t.fg}; ${z}`)}>${L("Teks baru. Klik dua kali untuk mengubah.", "New text. Double-click to change it.")}</p>`;
    case "heading":
      return `<h2 data-kv-free ${st(`${pos}; width: ${px(w)}; margin: 0; font-family: ${t.headFont}; font-size: 44px; font-weight: 700; line-height: 1.15; letter-spacing: -0.01em; color: ${t.fg}; ${z}`)}>${L("Judul baru", "New heading")}</h2>`;
    case "button":
      return `<a data-kv-free href="#" ${st(`${pos}; display: inline-block; padding: 14px 28px; background: ${t.accent}; color: ${t.accentFg}; border-radius: ${t.radius}; font-family: ${t.font}; font-size: 16px; font-weight: 600; line-height: 1.25; text-decoration: none; white-space: nowrap; ${z}`)}>${L("Tombol", "Button")}</a>`;
    case "image":
      if (o.src) return `<img data-kv-free src="${attr(o.src)}" alt="" ${st(`${pos}; width: ${px(w)}; height: ${px(h)}; object-fit: cover; border-radius: ${t.radius}; ${z}`)}>`;
      return placeholder(t, t.radius, `; ${pos}; width: ${px(w)}; height: ${px(h)}; ${z}`).replace("<div ", "<div data-kv-free ");
    case "box":
      return `<div data-kv-free ${st(`${pos}; width: ${px(w)}; height: ${px(h)}; background: ${t.accent}; border-radius: ${t.radius}; ${z}`)}></div>`;
    case "circle":
      return `<div data-kv-free ${st(`${pos}; width: ${px(w)}; height: ${px(h)}; background: ${t.accent}; border-radius: 50%; ${z}`)}></div>`;
    case "card": {
      const dark = isDark(t.bg);
      const card = dark ? "rgba(255,255,255,0.06)" : "#ffffff";
      const line = dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.08)";
      return (
        `<div data-kv-free ${st(`${pos}; width: ${px(w)}; box-sizing: border-box; padding: 18px; background: ${card}; border: 1px solid ${line}; border-radius: ${t.radius}; box-shadow: 0 12px 32px rgba(0,0,0,0.10); font-family: ${t.font}; color: ${t.fg}; ${z}`)}>` +
        placeholder(t, t.radius, "; height: 150px; margin-bottom: 16px") +
        `<h3 style="${attr(`margin: 0 0 6px; font-family: ${t.headFont}; font-size: 20px; line-height: 1.25`)}">${L("Judul kartu", "Card title")}</h3>` +
        `<p style="margin: 0; font-size: 15px; line-height: 1.5; opacity: 0.75">${L("Keterangan singkat tentang isi kartu ini.", "A short line about what this card is.")}</p></div>`
      );
    }
  }
}

/** A ready-made section in the design's look (its own scoped styles, responsive by itself) */
export function blockHtml(kind: BlockKind, theme: PartTheme, lang: UiLang | undefined, salt: string, indent = ""): string {
  const t = theme;
  const L = (id: string, en: string) => esc(pick(lang, id, en));
  const dark = isDark(t.bg);
  const soft = dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)";
  const line = dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.10)";
  const c = `kv-${kind}-${salt}`;
  const n = "\n" + indent;
  const wrap = (tag: string, name: string, css: string, body: string[]) =>
    `<${tag} data-section="${attr(name)}" class="${c}">${n}  <style>${css}</style>${body.map((l) => `${n}  ${l}`).join("")}${n}</${tag}>`;
  const base = `.${c}{box-sizing:border-box;font-family:${t.font};color:${t.fg};background:${t.bg}}.${c} *{box-sizing:border-box}.${c} h2,.${c} h3{font-family:${t.headFont};margin:0}`;
  const btn = `display:inline-block;padding:12px 24px;background:${t.accent};color:${t.accentFg};border-radius:${t.radius};font-weight:600;text-decoration:none;border:0;font:inherit;font-weight:600;cursor:pointer`;
  const head = (title: string, sub: string) => `<div class="${c}-head"><h2>${title}</h2><p>${sub}</p></div>`;
  const headCss = `.${c}-head{max-width:640px;margin:0 auto 48px;text-align:center}.${c}-head h2{font-size:clamp(28px,4vw,44px);line-height:1.15}.${c}-head p{margin:12px 0 0;opacity:.7;font-size:17px;line-height:1.55}`;
  const pad = `padding:clamp(56px,8vw,112px) clamp(20px,6vw,96px)`;
  switch (kind) {
    case "navbar":
      return wrap(
        "header",
        "Navbar",
        `${base}.${c}{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:20px clamp(20px,5vw,72px);border-bottom:1px solid ${line}}.${c}-logo{font-family:${t.headFont};font-weight:700;font-size:20px}.${c} nav{display:flex;gap:28px}.${c} nav a{color:inherit;text-decoration:none;opacity:.8;font-size:15px}.${c}-cta{${btn};padding:10px 20px;font-size:15px}@media (max-width:720px){.${c} nav{display:none}}`,
        [
          `<div class="${c}-logo">${L("Merek", "Brand")}</div>`,
          `<nav><a href="#">${L("Beranda", "Home")}</a><a href="#">${L("Fitur", "Features")}</a><a href="#">${L("Harga", "Pricing")}</a><a href="#">${L("Kontak", "Contact")}</a></nav>`,
          `<a class="${c}-cta" href="#">${L("Mulai", "Get started")}</a>`,
        ]
      );
    case "gallery":
      return wrap(
        "section",
        pick(lang, "Galeri", "Gallery"),
        `${base}.${c}{${pad}}${headCss}.${c}-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;max-width:1200px;margin:0 auto}.${c}-grid>div{aspect-ratio:4/3;border-radius:${t.radius};background:linear-gradient(135deg,${soft},${t.accent})}.${c}-grid>div:nth-child(3n+2){background:linear-gradient(200deg,${soft},${t.accent})}.${c}-grid>div:nth-child(3n){background:linear-gradient(90deg,${t.accent},${soft})}`,
        [
          head(L("Galeri", "Gallery"), L("Beberapa karya dan momen pilihan. Ganti dengan foto asli nanti.", "A few chosen works and moments. Swap in real photos later.")),
          `<div class="${c}-grid"><div></div><div></div><div></div><div></div><div></div><div></div></div>`,
        ]
      );
    case "form":
      return wrap(
        "section",
        pick(lang, "Formulir", "Form"),
        `${base}.${c}{${pad}}${headCss}.${c} form{display:grid;gap:14px;max-width:560px;margin:0 auto}.${c} label{display:grid;gap:6px;font-size:14px;opacity:.85}.${c} input,.${c} textarea{font:inherit;color:inherit;padding:12px 14px;border:1px solid ${line};border-radius:${t.radius};background:${soft};outline:none}.${c} textarea{min-height:120px;resize:vertical}.${c} button{${btn};justify-self:start}`,
        [
          head(L("Hubungi kami", "Get in touch"), L("Tinggalkan pesan, kami balas secepatnya.", "Leave a message and we will get back to you soon.")),
          `<form action="#"><label>${L("Nama", "Name")}<input type="text" name="nama"></label><label>${L("Email", "Email")}<input type="email" name="email"></label><label>${L("Pesan", "Message")}<textarea name="pesan"></textarea></label><button type="submit">${L("Kirim", "Send")}</button></form>`,
        ]
      );
    case "testimonials": {
      const q = [
        [L("Pelayanannya cepat dan hasilnya rapi. Sangat direkomendasikan!", "Fast service and a tidy result. Highly recommended!"), "Rina S.", L("Pemilik usaha", "Business owner")],
        [L("Desainnya bikin pelanggan kami betah lebih lama.", "The design keeps our customers around for longer."), "Budi A.", L("Manajer pemasaran", "Marketing manager")],
        [L("Prosesnya mudah, komunikasinya jelas dari awal.", "An easy process with clear talks from day one."), "Sari W.", L("Pendiri startup", "Startup founder")],
      ];
      return wrap(
        "section",
        pick(lang, "Testimoni", "Testimonials"),
        `${base}.${c}{${pad}}${headCss}.${c}-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px;max-width:1200px;margin:0 auto}.${c}-grid figure{margin:0;padding:28px;border:1px solid ${line};border-radius:${t.radius};background:${soft}}.${c}-grid blockquote{margin:0 0 20px;font-size:17px;line-height:1.55}.${c}-grid figcaption{display:flex;align-items:center;gap:12px;font-size:14px}.${c}-grid figcaption i{width:40px;height:40px;border-radius:50%;background:${t.accent};flex:none}.${c}-grid figcaption span{display:block;opacity:.65}`,
        [
          head(L("Kata mereka", "What people say"), L("Cerita dari orang-orang yang sudah mencoba.", "Stories from people who already tried it.")),
          `<div class="${c}-grid">${q.map(([text, who, role]) => `<figure><blockquote>“${text}”</blockquote><figcaption><i></i><div><strong>${who}</strong><span>${role}</span></div></figcaption></figure>`).join("")}</div>`,
        ]
      );
    }
    case "footer":
      return wrap(
        "footer",
        "Footer",
        `${base}.${c}{padding:48px clamp(20px,5vw,72px) 32px;border-top:1px solid ${line}}.${c}-row{display:flex;flex-wrap:wrap;justify-content:space-between;gap:24px;align-items:flex-start}.${c}-logo{font-family:${t.headFont};font-weight:700;font-size:20px}.${c}-row p{margin:8px 0 0;opacity:.65;max-width:320px;font-size:14px;line-height:1.5}.${c} nav{display:flex;flex-wrap:wrap;gap:24px}.${c} nav a{color:inherit;text-decoration:none;opacity:.8;font-size:14px}.${c}-copy{margin-top:32px;font-size:13px;opacity:.55}`,
        [
          `<div class="${c}-row"><div><div class="${c}-logo">${L("Merek", "Brand")}</div><p>${L("Kalimat singkat tentang usaha atau produk ini.", "One short line about this business or product.")}</p></div><nav><a href="#">${L("Tentang", "About")}</a><a href="#">${L("Layanan", "Services")}</a><a href="#">${L("Kontak", "Contact")}</a><a href="#">Instagram</a></nav></div>`,
          `<div class="${c}-copy">© ${new Date().getFullYear()} ${L("Merek. Semua hak dilindungi.", "Brand. All rights reserved.")}</div>`,
        ]
      );
  }
}

// ---------------------------------------------------------------- frames (Bingkai)

export class FrameError extends Error {
  constructor(
    readonly code: "project" | "dir" | "page" | "exists" | "invalid",
    message = code
  ) {
    super(message);
  }
}

export interface FrameRequest {
  /** Existing project folder (desain/<slug>) */
  project?: string;
  /** Or a new project */
  newProject?: { name: string; kind: "web" | "app" | "graphic" };
  /** "page" = new page (new file) in `dir`; "direction" = new direction folder with the file of `page` */
  target: "page" | "direction";
  dir?: string;
  page?: string;
  name: string;
  w: number;
  h: number;
  lang?: UiLang;
}

const SEG = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_SIDE = 8000;
const clampSide = (v: number, d: number) => (Number.isFinite(v) ? Math.round(Math.min(MAX_SIDE, Math.max(16, v))) : d);

/** "Kopi Senja!" → "kopi-senja" (ASCII, lowercase-kebab; empty → fallback) */
export function slugify(name: string, fallback: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return s || fallback;
}

/** The next free direction folder: arah-a … arah-z, then arah-27, arah-28, … */
export function nextDirection(existing: readonly string[]): string {
  const have = new Set(existing.map((d) => d.toLowerCase()));
  for (let i = 0; i < 26; i++) {
    const d = `arah-${String.fromCharCode(97 + i)}`;
    if (!have.has(d)) return d;
  }
  for (let i = 27; ; i++) if (!have.has(`arah-${i}`)) return `arah-${i}`;
}

/** Stylesheet and font links of a page head, so a new page in the same direction gets the same look */
export function headLinks(html: string): string[] {
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? "";
  return [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).filter((l) => /\brel\s*=\s*["']?(stylesheet|preconnect)\b/i.test(l) && !/javascript:/i.test(l)).slice(0, 12);
}

/** A new empty board file */
export function frameHtml(o: { name: string; kind: "web" | "app" | "graphic"; w: number; h: number; lang?: UiLang; links?: string[] }): string {
  const lang = o.lang === "en" ? "en" : "id";
  const links = (o.links ?? []).map((l) => `\n  ${l}`).join("");
  const font = DEFAULT_THEME.font;
  if (o.kind === "graphic") {
    return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <title>${esc(o.name)}</title>${links}
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; width: ${o.w}px; height: ${o.h}px; overflow: hidden; }
    body { position: relative; font-family: ${font}; color: #1d1d1f; background: #ffffff; }
  </style>
</head>
<body>
</body>
</html>
`;
  }
  const space = pick(o.lang, "Ruang kosong", "Empty space");
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(o.name)}</title>${links}
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ${font}; color: #1d1d1f; background: #ffffff; }
  </style>
</head>
<body>
  <section data-section="${attr(space)}" data-kv-space style="height: ${Math.round(Math.min(4000, Math.max(120, o.h)))}px"></section>
</body>
</html>
`;
}

interface Manifest {
  name?: unknown;
  kind?: unknown;
  tech?: unknown;
  size?: { w?: unknown; h?: unknown };
  pages?: unknown;
  [k: string]: unknown;
}

async function readManifest(dir: string): Promise<Manifest | null> {
  try {
    const raw = await readFile(path.join(dir, "kanvas.json"), "utf8");
    const m = JSON.parse(raw) as unknown;
    return m && typeof m === "object" && !Array.isArray(m) ? (m as Manifest) : null;
  } catch {
    return null;
  }
}

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false
  );

/**
 * Make a new empty board (Bingkai). Returns the board path (desain/<slug>/<dir>/<file>) and the project slug.
 * Graphic pages keep their own size in kanvas.json (pages[].size) when it differs from the project size.
 */
export async function createFrame(root: string, req: FrameRequest): Promise<{ path: string; slug: string }> {
  const base = path.join(root, KANVAS_DIR);
  const name = String(req.name ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  let slug: string;
  let manifest: Manifest | null;
  let kind: "web" | "app" | "graphic";
  let dir: string;
  let file: string;
  const w = clampSide(req.w, 1080);
  const h = clampSide(req.h, 800);

  if (req.newProject) {
    const pname = String(req.newProject.name ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    kind = req.newProject.kind === "app" || req.newProject.kind === "graphic" ? req.newProject.kind : "web";
    const stem = slugify(pname, "desain");
    slug = stem;
    for (let i = 2; (await exists(path.join(base, slug))) || slug === LIB_DIR; i++) slug = `${stem}-${i}`;
    dir = "arah-a";
    file = "index.html";
    manifest = {
      name: pname || slug,
      kind,
      tech: "html",
      ...(kind === "graphic" ? { size: { w, h } } : {}),
      pages: [{ file, name: name || pick(req.lang, kind === "graphic" ? "Slide 1" : "Beranda", kind === "graphic" ? "Slide 1" : "Home") }],
    };
    await mkdir(path.join(base, slug, dir), { recursive: true });
    await writeFile(path.join(base, slug, "kanvas.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
    await writeFile(path.join(base, slug, dir, file), frameHtml({ name: name || pname || slug, kind, w, h, lang: req.lang }), "utf8");
    return { path: [KANVAS_DIR, slug, dir, file].join("/"), slug };
  }

  slug = String(req.project ?? "");
  if (!SEG.test(slug) || slug.startsWith("_") || slug === LIB_DIR) throw new FrameError("project");
  const pdir = path.join(base, slug);
  if (!(await stat(pdir).then((s) => s.isDirectory(), () => false))) throw new FrameError("project");
  manifest = await readManifest(pdir);
  const entries = await readdir(pdir, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules").map((e) => e.name);
  const htmlIn = async (d: string) =>
    (await readdir(path.join(pdir, d), { withFileTypes: true }).catch(() => []))
      .filter((e) => e.isFile() && /\.html?$/i.test(e.name))
      .map((e) => e.name);
  const boardDirs = [""].concat(dirs);
  const files = new Map<string, string[]>();
  for (const d of boardDirs) files.set(d, await htmlIn(d));
  const allFiles = new Set([...files.values()].flat().map((f) => f.toLowerCase()));
  const msize = manifest?.size;
  const projW = Math.round(Number(msize?.w));
  const projH = Math.round(Number(msize?.h));
  const projSize = projW >= 16 && projH >= 16 ? { w: projW, h: projH } : null;
  kind = manifest?.kind === "app" || manifest?.kind === "graphic" || manifest?.kind === "web" ? manifest.kind : projSize ? "graphic" : "web";
  const pages = Array.isArray(manifest?.pages) ? (manifest!.pages as Record<string, unknown>[]).filter((p) => p && typeof p === "object") : [];

  const pstyle = await readFile(path.join(pdir, ".kanvas", "gaya.json"), "utf8")
    .then((raw) => cleanProjectStyle(JSON.parse(raw)))
    .catch(() => null);

  if (req.target === "direction") {
    file = String(req.page ?? "");
    if (!SEG.test(file) || !/\.html?$/i.test(file) || !allFiles.has(file.toLowerCase())) throw new FrameError("page");
    dir = nextDirection(dirs);
    await mkdir(path.join(pdir, dir), { recursive: true });
    const entry = pages.find((p) => String(p.file ?? "").toLowerCase() === file.toLowerCase());
    const es = entry?.size as { w?: unknown; h?: unknown } | undefined;
    const pw = Math.round(Number(es?.w));
    const ph = Math.round(Number(es?.h));
    const size = pw >= 16 && ph >= 16 ? { w: pw, h: ph } : (projSize ?? { w, h });
    const html = withProjectStyle(
      frameHtml({ name: name || file.replace(/\.html?$/i, ""), kind, w: size.w, h: kind === "graphic" ? size.h : h, lang: req.lang }),
      pstyle
    );
    await writeFile(path.join(pdir, dir, file), html, "utf8");
    return { path: [KANVAS_DIR, slug, dir, file].join("/"), slug };
  }

  dir = String(req.dir ?? "");
  if (dir && (!SEG.test(dir) || !dirs.includes(dir) || dir === LIB_DIR)) throw new FrameError("dir");
  const fallback = kind === "graphic" ? "slide" : pick(req.lang, "halaman", "page");
  const stem = slugify(name, fallback);
  file = `${stem}.html`;
  for (let i = 2; allFiles.has(file.toLowerCase()); i++) file = `${stem}-${i}.html`;
  // Same look as the direction's other pages (their stylesheets and fonts)
  const sibling = (files.get(dir) ?? []).sort((a, b) => (/^index\.html?$/i.test(a) ? -1 : /^index\.html?$/i.test(b) ? 1 : a.localeCompare(b)))[0];
  const links = sibling ? headLinks(await readFile(path.join(pdir, dir, sibling), "utf8").catch(() => "")) : [];
  const html = withProjectStyle(frameHtml({ name: name || stem, kind, w, h, lang: req.lang, links }), pstyle);
  await writeFile(path.join(pdir, dir, file), html, "utf8");
  // Page list: keep what is there (the AI's names and order) and add this page at the end
  const next: Manifest = manifest ? { ...manifest } : { name: slug, kind };
  const list = Array.isArray(next.pages) ? [...(next.pages as unknown[])] : [];
  if (!manifest) {
    for (const f of [...new Set([...files.values()].flat())]) list.push({ file: f, name: f.replace(/\.html?$/i, "") });
  }
  const own = kind === "graphic" && (!projSize || projSize.w !== w || projSize.h !== h) ? { size: { w, h } } : {};
  list.push({ file, name: name || stem, ...own });
  next.pages = list;
  if (kind === "graphic" && !projSize) next.size = { w, h };
  await writeFile(path.join(pdir, "kanvas.json"), JSON.stringify(next, null, 2) + "\n", "utf8");
  return { path: [KANVAS_DIR, slug, dir, file].filter(Boolean).join("/"), slug };
}

/** Name for an uploaded picture: kept short and safe, unique in the folder */
export async function assetName(dir: string, original: string, ext: string): Promise<string> {
  const stem = slugify(original.replace(/\.[^.]*$/, ""), "gambar").slice(0, 40);
  let n = `${stem}.${ext}`;
  for (let i = 2; await exists(path.join(dir, n)); i++) n = `${stem}-${i}.${ext}`;
  return n;
}
