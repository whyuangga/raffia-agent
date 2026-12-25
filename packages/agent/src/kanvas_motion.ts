/**
 * Kanvas stage 3b: motion presets, the continuous background and Tweaks (accent colour).
 *
 * - Animation presets are attributes in the design file: data-kv-anim on any element (appear on scroll, hover,
 *   float, parallax) and data-kv-scroll on a section (pin, parallax, background colour change, reveal). A small
 *   runtime (<style data-kv-motion> + <script data-kv-motion> in <head>, no library) makes them move, also in the
 *   finished website. It is added with the first preset, refreshed to the newest version on every preset change and
 *   removed again when no preset is left. "Reduce motion" shows everything at once, without movement.
 * - Latar menyambung: one background (a colour or a top-to-bottom gradient) for the whole page, the top-level sections
 *   become see-through, so they flow into each other (<style data-kv-flow> in <head>).
 * - Tweaks recolours one colour of the design everywhere it is written in CSS (style blocks, style attributes, SVG
 *   colour attributes and the board's own stylesheets), keeping each place's transparency.
 */

import type { KanvasProjectStyle } from "@raffia/shared";

export const ANIM_PRESETS = ["fade", "rise", "left", "right", "zoom", "hover", "float", "parallax"] as const;
export const SCROLL_PRESETS = ["pin", "parallax", "color", "reveal"] as const;
export type AnimPreset = (typeof ANIM_PRESETS)[number];
export type ScrollPreset = (typeof SCROLL_PRESETS)[number];
export const isAnimPreset = (v: unknown): v is AnimPreset => (ANIM_PRESETS as readonly unknown[]).includes(v);
export const isScrollPreset = (v: unknown): v is ScrollPreset => (SCROLL_PRESETS as readonly unknown[]).includes(v);

/** Bumped when the runtime changes (older copies in files are replaced on the next preset change) */
export const MOTION_VERSION = "1";

const ENTRY = ["fade", "rise", "left", "right", "zoom"].map((k) => `[data-kv-anim~="${k}"]`).concat('[data-kv-scroll~="reveal"]');
const EASE = "cubic-bezier(.2,.7,.2,1)";

export const MOTION_CSS = [
  `${ENTRY.map((s) => `.kv-motion ${s}`).join(",")}{transition:opacity .9s ${EASE},translate .9s ${EASE},scale .9s ${EASE}}`,
  `.kv-motion [data-kv-anim~="fade"]:not(.kv-in){opacity:0}`,
  `.kv-motion [data-kv-anim~="rise"]:not(.kv-in){opacity:0;translate:0 40px}`,
  `.kv-motion [data-kv-anim~="left"]:not(.kv-in){opacity:0;translate:-40px 0}`,
  `.kv-motion [data-kv-anim~="right"]:not(.kv-in){opacity:0;translate:40px 0}`,
  `.kv-motion [data-kv-anim~="zoom"]:not(.kv-in){opacity:0;scale:.88}`,
  `.kv-motion [data-kv-scroll~="reveal"]:not(.kv-in){opacity:0;scale:.96}`,
  `[data-kv-anim~="hover"]{transition:scale .35s ${EASE}}`,
  `[data-kv-anim~="hover"]:hover{scale:1.05}`,
  `[data-kv-anim~="float"]{animation:kv-float 5s ease-in-out infinite}`,
  `@keyframes kv-float{50%{translate:0 -14px}}`,
  // Pin only on a real scrolling page (kv-live; not on the canvas, where parts may show over the next section).
  // !important: hand-placed parts give their section an inline position: relative / z-index (sticky holds them just as
  // well; a pinned section stays under the next one, which slides over it)
  `.kv-live [data-kv-scroll~="pin"]{position:sticky!important;top:0;z-index:0!important}`,
  `.kv-live :where([data-kv-scroll~="pin"])~:where([data-section]){position:relative;z-index:1}`,
  `.kv-steps body{transition:background-color .7s ease}`,
  `.kv-steps .kv-clear{background-color:transparent!important}`,
  `@media (prefers-reduced-motion:reduce){[data-kv-anim],[data-kv-scroll]{transition:none!important;animation:none!important;opacity:1!important;translate:none!important;scale:none!important}}`,
].join("\n");

/**
 * The runtime (plain ES5, no library). On a Kanvas board (window.__kvBoard, the whole page is on the canvas) the
 * entrance animations play once after loading, top to bottom, and scroll effects wait for a real scrolling page.
 */
export const MOTION_JS = `(function(){
if(window.__kvMotion)return;window.__kvMotion=1;
var d=document,root=d.documentElement,board=!!window.__kvBoard;
var reduce=!!(window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches);
var ENTRY='${ENTRY.join(",")}';
function all(q){return [].slice.call(d.querySelectorAll(q))}
function show(el){el.classList.add("kv-in")}
function start(){
root.classList.add("kv-motion");if(!board)root.classList.add("kv-live");
var entry=all(ENTRY);
if(reduce)entry.forEach(show);
else if(board||!("IntersectionObserver" in window)){entry.forEach(function(el,i){setTimeout(function(){show(el)},120+Math.min(i,12)*70)})}
else{var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){show(e.target);io.unobserve(e.target)}})},{threshold:0.12,rootMargin:"0px 0px -8% 0px"});entry.forEach(function(el){io.observe(el)})}
if(reduce||board)return;
var par=all('[data-kv-anim~="parallax"]'),secs=all('[data-kv-scroll~="parallax"]');
var steps=all('[data-kv-scroll~="color"]').map(function(el){var c=getComputedStyle(el).backgroundColor;el.classList.add("kv-clear");return{el:el,c:c}});
if(steps.length)root.classList.add("kv-steps");
if(!par.length&&!secs.length&&!steps.length)return;
var queued=false;
function update(){queued=false;var h=root.clientHeight||800,mid=h/2;
par.forEach(function(el){var r=el.getBoundingClientRect();el.style.translate="0 "+((r.top+r.height/2-mid)*-0.2).toFixed(1)+"px"});
secs.forEach(function(s){var r=s.getBoundingClientRect();if(r.bottom<-h||r.top>2*h)return;var p=(r.top+r.height/2-mid)/h;[].forEach.call(s.children,function(c){if(c.tagName!=="STYLE"&&c.tagName!=="SCRIPT")c.style.translate="0 "+(p*60).toFixed(1)+"px"})});
if(steps.length){var c="";steps.forEach(function(s){var r=s.el.getBoundingClientRect();if(r.top<=mid&&r.bottom>mid)c=s.c});d.body.style.backgroundColor=c}}
function ask(){if(!queued){queued=true;requestAnimationFrame(update)}}
addEventListener("scroll",ask,{passive:true});addEventListener("resize",ask);update()}
if(d.readyState==="loading")d.addEventListener("DOMContentLoaded",start);else start();
})();`;

const MOTION_BLOCK_RE = /[ \t]*<(style|script)\b[^>]*\bdata-kv-motion\b[^>]*>[\s\S]*?<\/\1\s*>[ \t]*\r?\n?/gi;
const FLOW_BLOCK_RE = /[ \t]*<style\b[^>]*\bdata-kv-flow\b[^>]*>[\s\S]*?<\/style\s*>[ \t]*\r?\n?/gi;

/** Insert text into <head> (before </head>; without a head: after <head>, <html> or the doctype) */
function intoHead(html: string, block: string): string {
  const close = /<\/head\s*>/i.exec(html);
  if (close) {
    const lineStart = html.lastIndexOf("\n", close.index - 1) + 1;
    const own = /^[ \t]*$/.test(html.slice(lineStart, close.index));
    const at = own ? lineStart : close.index;
    return html.slice(0, at) + block + (own ? "" : "\n") + html.slice(at);
  }
  const open = /<head\b[^>]*>/i.exec(html) ?? /<html\b[^>]*>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  const at = open ? open.index + open[0].length : 0;
  return html.slice(0, at) + "\n" + block + html.slice(at);
}

/** Does the page use a motion preset (attribute outside the runtime itself)? */
export function usesMotion(html: string): boolean {
  return /\sdata-kv-(?:anim|scroll)\s*=/i.test(html.replace(MOTION_BLOCK_RE, ""));
}

/** The page with the newest runtime when it uses a preset, and without it when it does not */
export function withMotionRuntime(html: string): string {
  const bare = html.replace(MOTION_BLOCK_RE, "");
  if (!usesMotion(bare)) return bare;
  const block = `  <style data-kv-motion="${MOTION_VERSION}">\n${MOTION_CSS}\n  </style>\n  <script data-kv-motion="${MOTION_VERSION}">\n${MOTION_JS}\n  </script>\n`;
  return intoHead(bare, block);
}

// ---------------------------------------------------------------- colours

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** #rgb, #rgba, #rrggbb, #rrggbbaa, rgb()/rgba() (commas or spaces, alpha as number or %) → rgba; else null */
export function parseColor(s: string): Rgba | null {
  const t = s.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(t)?.[1];
  if (hex) {
    if (hex.length === 5 || hex.length === 7) return null;
    const full = hex.length <= 4 ? hex.replace(/./g, "$&$&") : hex;
    const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1 };
  }
  const fn = /^rgba?\(\s*([^)]*)\)$/.exec(t)?.[1];
  if (!fn) return null;
  const parts = fn.split(/\s*[,/]\s*|\s+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const ch = (v: string) => (v.endsWith("%") ? (parseFloat(v) / 100) * 255 : parseFloat(v));
  const [r, g, b] = parts.slice(0, 3).map(ch) as [number, number, number];
  const a = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
  if (![r, g, b, a].every(Number.isFinite)) return null;
  const c = (v: number) => Math.round(Math.min(255, Math.max(0, v)));
  return { r: c(r), g: c(g), b: c(b), a: Math.min(1, Math.max(0, a)) };
}

export const toHex = (c: Rgba) => `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const sameRgb = (a: Rgba, b: Rgba) => Math.abs(a.r - b.r) <= 1 && Math.abs(a.g - b.g) <= 1 && Math.abs(a.b - b.b) <= 1;

const COLOR_TOKEN = /#[0-9a-f]{3,8}\b|rgba?\([^()]*\)/gi;

/** Colour tokens in one CSS value that match `from` become `to` (alpha of the place is kept) */
function recolorValue(value: string, from: Rgba, to: Rgba): { text: string; n: number } {
  let n = 0;
  const text = value.replace(COLOR_TOKEN, (tok) => {
    const c = parseColor(tok);
    if (!c || !sameRgb(c, from)) return tok;
    n++;
    return c.a < 1 ? `rgba(${to.r}, ${to.g}, ${to.b}, ${c.a})` : toHex(to);
  });
  return { text, n };
}

/**
 * Recolour CSS text: only declaration values change (`a:hover`, `#cafe {` and other selectors stay), also in a bare
 * declaration list such as a style attribute.
 */
export function recolorCss(css: string, from: Rgba, to: Rgba): { text: string; n: number } {
  let out = "";
  let n = 0;
  let at = 0;
  const re = /[{};]/g;
  const flush = (end: number, delim: string) => {
    const seg = css.slice(at, end);
    if (delim === "{") out += seg;
    else {
      // A declaration: recolour after its first colon (a comment in front is left alone)
      const colon = seg.indexOf(":");
      if (colon < 0) out += seg;
      else {
        const r = recolorValue(seg.slice(colon + 1), from, to);
        n += r.n;
        out += seg.slice(0, colon + 1) + r.text;
      }
    }
  };
  for (let m = re.exec(css); m; m = re.exec(css)) {
    flush(m.index, m[0]);
    out += m[0];
    at = m.index + 1;
  }
  flush(css.length, "");
  return { text: out, n };
}

const SVG_COLOR_ATTRS = /(\s(?:fill|stroke|stop-color|flood-color|lighting-color|color|bgcolor)\s*=\s*)("([^"]*)"|'([^']*)')/gi;

/** Recolour a page: style blocks, style attributes and SVG / HTML colour attributes */
export function recolorHtml(html: string, from: Rgba, to: Rgba): { text: string; n: number } {
  let n = 0;
  let text = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (m, a: string, css: string, b: string) => {
    // The Kanvas runtime is not part of the look
    if (/\bdata-kv-motion\b/i.test(a)) return m;
    const r = recolorCss(css, from, to);
    n += r.n;
    return a + r.text + b;
  });
  text = text.replace(/(\sstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi, (m, a: string, _q: string, dq?: string, sq?: string) => {
    const v = dq ?? sq ?? "";
    const r = recolorCss(v, from, to);
    if (!r.n) return m;
    n += r.n;
    const q = dq !== undefined ? '"' : "'";
    return `${a}${q}${r.text}${q}`;
  });
  text = text.replace(SVG_COLOR_ATTRS, (m, a: string, _q: string, dq?: string, sq?: string) => {
    const v = (dq ?? sq ?? "").trim();
    const c = parseColor(v);
    if (!c || !sameRgb(c, from)) return m;
    n++;
    const q = dq !== undefined ? '"' : "'";
    return `${a}${q}${c.a < 1 ? `rgba(${to.r}, ${to.g}, ${to.b}, ${c.a})` : toHex(to)}${q}`;
  });
  return { text, n };
}

/** Stylesheets of the page that live next to it (relative href, .css): candidates for recolouring */
export function localStylesheets(html: string): string[] {
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? html;
  const out: string[] = [];
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const v = (href?.[1] ?? href?.[2] ?? href?.[3] ?? "").trim().split(/[?#]/)[0]!;
    if (!v || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(v) || v.startsWith("/") || !/\.css$/i.test(v) || v.includes("_lib/")) continue;
    if (!out.includes(v)) out.push(v);
  }
  return out.slice(0, 8);
}

// ---------------------------------------------------------------- continuous background

export type FlowMode = "off" | "solid" | "gradient";
export interface Flow {
  mode: FlowMode;
  a?: string;
  b?: string;
}

/** The page's continuous background (from its <style data-kv-flow>) */
export function readFlow(html: string): Flow {
  const m = /<style\b[^>]*\bdata-kv-flow\s*=\s*["']?(solid|gradient)\b[^>]*>([\s\S]*?)<\/style\s*>/i.exec(html);
  if (!m) return { mode: "off" };
  const colors = (m[2]!.match(/#[0-9a-f]{3,8}\b/gi) ?? []).map((c) => c.toLowerCase());
  return m[1] === "gradient" ? { mode: "gradient", a: colors[0], b: colors[1] ?? colors[0] } : { mode: "solid", a: colors[0] };
}

/** The page with this continuous background (off = without the block); colours must be #hex */
export function withFlow(html: string, flow: Flow): string {
  const bare = html.replace(FLOW_BLOCK_RE, "");
  if (flow.mode === "off") return bare;
  const a = parseColor(flow.a ?? "");
  if (!a) return bare;
  const b = parseColor(flow.b ?? "") ?? a;
  const bg = flow.mode === "gradient" ? `linear-gradient(180deg, ${toHex(a)} 0%, ${toHex(b)} 100%)` : toHex(a);
  const block =
    `  <style data-kv-flow="${flow.mode}">\n` +
    `    /* Kanvas: one background flows across the sections (Tweaks) */\n` +
    `    html { background: none !important; }\n` +
    `    body { background: ${bg} !important; }\n` +
    `    body > [data-section], body > main > [data-section] { background-color: transparent !important; background-image: none !important; }\n` +
    `  </style>\n`;
  return intoHead(bare, block);
}

// ---------------------------------------------------------------- project-wide style (Gaya Proyek)

const PROJECT_STYLE_BLOCK_RE = /[ \t]*<style\b[^>]*\bdata-kv-project-style\b[^>]*>[\s\S]*?<\/style\s*>[ \t]*\r?\n?|[ \t]*<link\b[^>]*\bdata-kv-project-fonts\b[^>]*>[ \t]*\r?\n?/gi;
const GOOGLE_FONTS = new Set([
  "Plus Jakarta Sans",
  "Inter",
  "DM Sans",
  "Space Grotesk",
  "Sora",
  "Outfit",
  "Playfair Display",
  "Fraunces",
  "Lora",
  "Merriweather",
  "JetBrains Mono",
]);

function cleanHex(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const c = parseColor(v.trim());
  return c ? toHex(c) : undefined;
}

function cleanFontName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/\s+/g, " ").trim().slice(0, 48);
  return /^[A-Za-z][A-Za-z0-9 _-]*$/.test(s) ? s : undefined;
}

function cleanRadius(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return /^\d{1,3}px$/.test(s) ? s : undefined;
}

export function cleanProjectStyle(raw: unknown): KanvasProjectStyle {
  if (!raw || typeof raw !== "object") return {};
  const o = raw as Record<string, unknown>;
  const primary = cleanHex(o.primary);
  const accent = cleanHex(o.accent);
  const bg = cleanHex(o.bg);
  const text = cleanHex(o.text);
  const headingFont = cleanFontName(o.headingFont);
  const bodyFont = cleanFontName(o.bodyFont);
  const radius = cleanRadius(o.radius);
  return {
    ...(primary ? { primary } : {}),
    ...(accent ? { accent } : {}),
    ...(bg ? { bg } : {}),
    ...(text ? { text } : {}),
    ...(headingFont ? { headingFont } : {}),
    ...(bodyFont ? { bodyFont } : {}),
    ...(radius ? { radius } : {}),
  };
}

export function hasProjectStyle(s: KanvasProjectStyle | undefined | null): boolean {
  return !!s && Object.keys(cleanProjectStyle(s)).length > 0;
}

/** Applies (or removes when empty) the project-wide theme block inside <head> of an HTML board */
export function withProjectStyle(html: string, raw: KanvasProjectStyle | null | undefined): string {
  const bare = html.replace(PROJECT_STYLE_BLOCK_RE, "");
  const s = cleanProjectStyle(raw);
  if (!Object.keys(s).length) return bare;
  const vars: string[] = [];
  const rules: string[] = [];
  if (s.primary) {
    vars.push(`--primary: ${s.primary}; --color-primary: ${s.primary};`);
    rules.push(`button:not([data-kv-ui] *):not(.ghost), .btn, .cta, [class*="btn-primary"] { background-color: ${s.primary} !important; border-color: ${s.primary} !important; }`);
  }
  if (s.accent) {
    vars.push(`--accent: ${s.accent}; --color-accent: ${s.accent};`);
    rules.push(`a:not([class*="btn"]):not(.cta) { color: ${s.accent}; }`);
  }
  if (s.bg) {
    vars.push(`--bg: ${s.bg}; --background: ${s.bg};`);
    rules.push(`body { background-color: ${s.bg} !important; }`);
  }
  if (s.text) {
    vars.push(`--fg: ${s.text}; --text: ${s.text};`);
    rules.push(`body { color: ${s.text} !important; }`);
  }
  if (s.headingFont) {
    const stack = `"${s.headingFont}", ui-sans-serif, system-ui, sans-serif`;
    vars.push(`--font-heading: ${stack};`);
    rules.push(`h1, h2, h3, h4, h5, h6 { font-family: ${stack} !important; }`);
  }
  if (s.bodyFont) {
    const stack = `"${s.bodyFont}", ui-sans-serif, system-ui, sans-serif`;
    vars.push(`--font-body: ${stack};`);
    rules.push(`body, p, li, input, select, textarea, button, a { font-family: ${stack} !important; }`);
  }
  if (s.radius) {
    const cardRadius = s.radius === "999px" ? "24px" : s.radius;
    vars.push(`--radius: ${s.radius};`);
    rules.push(`button:not([data-kv-ui] *), input, select, textarea, .btn, .cta, [class*="btn"] { border-radius: ${s.radius} !important; }`);
    rules.push(`.card, [class*="card"], article { border-radius: ${cardRadius} !important; }`);
  }
  const gfonts = [...new Set([s.headingFont, s.bodyFont].filter((f): f is string => !!f && GOOGLE_FONTS.has(f)))];
  const fontLink = gfonts.length
    ? `  <link data-kv-project-fonts rel="stylesheet" href="https://fonts.googleapis.com/css2?${gfonts.map((f) => `family=${encodeURIComponent(f)}:wght@400;500;600;700`).join("&")}&display=swap">\n`
    : "";
  const block =
    fontLink +
    `  <style data-kv-project-style>\n` +
    `    /* Kanvas: project-wide style */\n` +
    (vars.length ? `    :root { ${vars.join(" ")} }\n` : "") +
    rules.map((r) => `    ${r}\n`).join("") +
    `  </style>\n`;
  return intoHead(bare, block);
}

