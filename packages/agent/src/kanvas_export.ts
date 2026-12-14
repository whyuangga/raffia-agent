/**
 * Kanvas downloads (stage 4a): a board, the first screen, one section or one picked part as PNG, JPG, PDF or SVG,
 * sharper (2x / 3x), with a see-through background, or inside an HP / laptop frame; several boards at once as a
 * ZIP; and "Salin kode" (a section's HTML with the CSS that styles it).
 *
 * Everything is drawn by the user's own Chrome / Edge / Brave in the background (kanvas_shot).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { boardElements } from "./kanvas_edit.js";
import { localStylesheets, MOTION_JS } from "./kanvas_motion.js";
import { boardFileOf, DEVICE_SIZE, MAX_SHOT_HEIGHT, SECTIONS_JS, withBlankPage, withBoard, type Device } from "./kanvas_shot.js";
import { inlinePictures, SVG_JS, type SvgRegion } from "./kanvas_svg.js";
import { mimeOf, servableFile } from "./workspace.js";

export type ExportFormat = "png" | "jpg" | "pdf" | "svg";
export type DeviceFrame = "hp" | "laptop";
/** Whole page, first screen (the device height), one section, or one picked part */
export type ExportPart = "page" | "screen" | "section" | "part";

export const EXPORT_FORMATS: readonly ExportFormat[] = ["png", "jpg", "pdf", "svg"];
export const isExportFormat = (v: unknown): v is ExportFormat => (EXPORT_FORMATS as readonly unknown[]).includes(v);
export const isDeviceFrame = (v: unknown): v is DeviceFrame => v === "hp" || v === "laptop";

export const EXPORT_MIME: Record<ExportFormat, string> = { png: "image/png", jpg: "image/jpeg", pdf: "application/pdf", svg: "image/svg+xml" };

/** Largest side of a picture in real pixels (browsers draw nothing bigger) */
export const MAX_PIXEL_SIDE = 16_384;
/** Largest picture in real pixels (memory on a weak PC) */
export const MAX_PIXELS = 90_000_000;

export class ExportError extends Error {
  constructor(public code: "frame" | "part" | "format") {
    super(code);
  }
}

export interface ExportOptions {
  root: string;
  rel: string;
  device: Device;
  /** Graphic boards: their exact size */
  fixed?: { w: number; h: number };
  part: ExportPart;
  /** part = section: 0-based section number */
  section?: number;
  /** part = part: the data-kv number and tag of the picked part */
  id?: number;
  tag?: string;
  format: ExportFormat;
  /** 1, 2 or 3 (lowered when the picture would be too big) */
  scale: number;
  transparent: boolean;
  frame?: DeviceFrame;
}

export interface ExportResult {
  data: Buffer;
  mimeType: string;
  /** The sharpness actually used */
  scale: number;
}

/** Checks the combination and fills in what follows from it (frames show the first screen of PC or HP). */
export function normalizeExport(o: ExportOptions): ExportOptions {
  const n: ExportOptions = { ...o, scale: [1, 2, 3].includes(o.scale) ? o.scale : 1 };
  if (n.format === "pdf" || n.format === "svg") n.scale = 1;
  if (n.format === "jpg" || n.format === "pdf") n.transparent = false;
  if (n.frame) {
    if (n.format !== "png" && n.format !== "jpg") throw new ExportError("frame");
    if (n.part === "section" || n.part === "part") throw new ExportError("frame");
    n.transparent = false;
    if (!n.fixed) {
      n.device = n.frame === "hp" ? "hp" : "pc";
      n.part = "screen";
    }
  }
  if (n.part === "section" && !(Number.isInteger(n.section) && n.section! >= 0)) throw new ExportError("part");
  if (n.part === "part" && !(Number.isInteger(n.id) && n.id! >= 0 && /^[a-z][a-z0-9-]*$/i.test(n.tag ?? ""))) throw new ExportError("part");
  return n;
}

/** Sharpness that keeps a picture of w × h CSS pixels inside the browser's limits */
export function fitScale(scale: number, w: number, h: number): number {
  const s = Math.min(scale, MAX_PIXEL_SIDE / Math.max(1, w), MAX_PIXEL_SIDE / Math.max(1, h), Math.sqrt(MAX_PIXELS / Math.max(1, w * h)));
  return s >= scale ? scale : Math.max(0.5, Math.floor(s * 10) / 10);
}

const TRANSPARENT_CSS = "html,body{background:transparent!important;background-color:transparent!important}";

interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
  /** CSS selector of the element (section / part), or none for the page */
  sel?: string;
}

/** Marks the section / part and measures what is drawn */
async function regionOf(page: Page, o: ExportOptions, info: { h: number; s: string[] }, width: number, height: number): Promise<Region> {
  if (o.part === "section") {
    if (o.section! >= info.s.length) throw new RangeError("section");
    const r = (await page.evaluate(
      `(() => { const e = ${SECTIONS_JS}[${Math.floor(o.section!)}]; e.setAttribute("data-kanvas-pick", ""); const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; })()`
    )) as Region;
    return { ...r, sel: "[data-kanvas-pick]" };
  }
  if (o.part === "part") {
    const sel = `[data-kv="${Math.floor(o.id!)}"]`;
    const r = (await page.evaluate(
      `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.tagName.toLowerCase() !== ${JSON.stringify(String(o.tag).toLowerCase())}) return null; const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; })()`
    )) as Region | null;
    if (!r || r.w < 1 || r.h < 1) throw new RangeError("part");
    return { ...r, sel };
  }
  if (o.part === "screen" || o.fixed) return { x: 0, y: 0, w: width, h: height };
  return { x: 0, y: 0, w: width, h: Math.min(Math.max(info.h, height), MAX_SHOT_HEIGHT) };
}

async function readWorkspacePicture(root: string, rel: string): Promise<{ data: Buffer; type: string } | null> {
  const abs = await servableFile(root, rel);
  const type = mimeOf(abs);
  if (!/^image\//.test(type)) return null;
  return { data: await readFile(abs), type };
}

/** One download of a board. */
export async function exportBoard(input: ExportOptions): Promise<ExportResult> {
  const o = normalizeExport(input);
  const size = o.fixed ?? DEVICE_SIZE[o.device];
  let scale = o.scale;
  // Try once with the wanted sharpness; a page too tall for it is drawn again a little less sharp
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await withBoard(
      { root: o.root, rel: o.rel, width: size.w, height: size.h, scale, pinVh: o.format === "pdf", tagged: o.part === "part" },
      async ({ page, info }): Promise<ExportResult | { retry: number }> => {
        const reg = await regionOf(page, o, info, size.w, size.h);
        if (o.format === "png" || o.format === "jpg") {
          const fit = fitScale(o.scale, reg.w, reg.h);
          if (fit < scale) return { retry: fit };
        }
        if (o.transparent) await page.addStyleTag({ content: TRANSPARENT_CSS });
        if (o.format === "svg") {
          const arg: SvgRegion = { x: reg.x, y: reg.y, w: reg.w, h: reg.h, transparent: o.transparent, ...(reg.sel ? { pick: reg.sel } : {}) };
          const svg = (await page.evaluate(`${SVG_JS}(${JSON.stringify(arg)})`)) as string;
          const full = await inlinePictures(svg, boardFileOf, (rel) => readWorkspacePicture(o.root, rel));
          return { data: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${full}`, "utf8"), mimeType: EXPORT_MIME.svg, scale: 1 };
        }
        if (o.format === "pdf") {
          await page.emulateMedia({ media: "screen" });
          // Only the region on the (single) page: the page is moved up and cut at the region's height
          await page.addStyleTag({ content: `@page{margin:0}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}` });
          if (reg.y > 0 || reg.x > 0) {
            await page.evaluate(`(() => { const s = document.documentElement.style; s.marginTop = "${-Math.round(reg.y)}px"; s.marginLeft = "${-Math.round(reg.x)}px"; })()`);
          }
          const data = await page.pdf({ width: `${Math.ceil(reg.w)}px`, height: `${Math.ceil(reg.h)}px`, printBackground: true, pageRanges: "1", margin: { top: "0", right: "0", bottom: "0", left: "0" } });
          return { data, mimeType: EXPORT_MIME.pdf, scale: 1 };
        }
        const type = o.format === "jpg" ? "jpeg" : "png";
        const common = { type, omitBackground: o.transparent, animations: "allow" as const, ...(type === "jpeg" ? { quality: 92 } : {}) } as const;
        let data: Buffer;
        if (reg.sel) data = await page.locator(reg.sel).first().screenshot(common);
        else if (reg.h > size.h) data = await page.screenshot({ ...common, fullPage: true, clip: { x: 0, y: 0, width: reg.w, height: reg.h } });
        else data = await page.screenshot({ ...common, clip: { x: 0, y: 0, width: reg.w, height: reg.h } });
        if (o.frame) data = await framePicture(data, o.frame, type, scale);
        return { data, mimeType: EXPORT_MIME[o.format], scale };
      }
    );
    if ("data" in r) return r;
    scale = r.retry;
  }
  throw new Error("too big");
}

// ---------------------------------------------------------------- device frames

interface FrameLayout {
  w: number;
  h: number;
  html: (img: string) => string;
}

/** Frame page (drawn with CSS) around a picture of the screen */
export function frameLayout(kind: DeviceFrame, jpg: boolean): FrameLayout {
  const back = jpg ? "#eef0f3" : "transparent";
  const shot = (img: string) => `background:#000 url(${img}) top center/cover no-repeat`;
  if (kind === "hp") {
    // Phone: 390 × 844 screen (graphics are fitted into the same shape)
    const sw = 390;
    const sh = 844;
    const bezel = 14;
    const pad = 28;
    const w = sw + bezel * 2 + pad * 2;
    const h = sh + bezel * 2 + pad * 2;
    return {
      w,
      h,
      html: (img) =>
        `<!doctype html><html><head><style>html,body{margin:0;background:${back}}.d{position:absolute;left:${pad}px;top:${pad}px;width:${sw}px;height:${sh}px;padding:${bezel}px;border-radius:62px;background:#111214;box-shadow:inset 0 0 0 2px #3a3b3f,inset 0 0 0 5px #111214}.s{position:relative;width:100%;height:100%;border-radius:48px;overflow:hidden;${shot(img)}}.i{position:absolute;left:50%;top:12px;width:118px;height:34px;margin-left:-59px;border-radius:20px;background:#000}.b{position:absolute;width:4px;border-radius:2px;background:#2a2b2e}</style></head><body><div class="b" style="left:${pad - 3}px;top:${pad + 170}px;height:62px"></div><div class="b" style="left:${pad - 3}px;top:${pad + 250}px;height:62px"></div><div class="b" style="left:${pad + sw + bezel * 2 - 1}px;top:${pad + 210}px;height:96px"></div><div class="d"><div class="s"><div class="i"></div></div></div></body></html>`,
    };
  }
  // Laptop: 16:10 screen in a dark lid, aluminium base
  const sw = 1440;
  const sh = 900;
  const lid = 26;
  const chin = 34;
  const pad = 36;
  const baseW = Math.round((sw + lid * 2) * 1.14);
  const baseH = 30;
  const w = baseW + pad * 2;
  const lidW = sw + lid * 2;
  const h = sh + lid + chin + baseH + pad * 2;
  return {
    w,
    h,
    html: (img) =>
      `<!doctype html><html><head><style>html,body{margin:0;background:${back}}.l{position:absolute;left:${pad + (baseW - lidW) / 2}px;top:${pad}px;width:${sw}px;height:${sh}px;padding:${lid}px ${lid}px ${chin}px;border-radius:28px 28px 6px 6px;background:#1c1d20;box-shadow:inset 0 0 0 2px #34353a}.s{width:100%;height:100%;border-radius:4px;${shot(img)}}.c{position:absolute;left:50%;top:10px;width:7px;height:7px;margin-left:-3.5px;border-radius:50%;background:#3b3d44}.b{position:absolute;left:${pad}px;top:${pad + sh + lid + chin}px;width:${baseW}px;height:${baseH}px;border-radius:2px 2px 22px 22px;background:linear-gradient(#e4e5e9,#c3c5cc 55%,#9fa2aa)}.n{position:absolute;left:50%;top:0;width:220px;height:9px;margin-left:-110px;border-radius:0 0 10px 10px;background:#a9abb3}</style></head><body><div class="l"><div class="c"></div><div class="s"></div></div><div class="b"><div class="n"></div></div></body></html>`,
  };
}

async function framePicture(shot: Buffer, kind: DeviceFrame, type: "png" | "jpeg", scale: number): Promise<Buffer> {
  const layout = frameLayout(kind, type === "jpeg");
  const img = `data:image/${type};base64,${shot.toString("base64")}`;
  return withBlankPage(layout.w, layout.h, scale, async (page) => {
    await page.setContent(layout.html(img), { waitUntil: "load" });
    return page.screenshot({ type, omitBackground: type === "png", ...(type === "jpeg" ? { quality: 92 } : {}) });
  });
}

// ---------------------------------------------------------------- Salin kode

export interface SectionCode {
  html: string;
  css: string;
  /** The motion runtime, when the section uses Kanvas effects */
  js: string;
}

/** Largest CSS returned (the rest is cut) */
const CODE_CSS_MAX = 200_000;

/** CSS rules of the page that style the part (and its insides), run in the headless page */
const CSS_FOR_JS = String.raw`(function (sel) {
  var el = document.querySelector(sel);
  if (!el) return null;
  var root = document.documentElement, body = document.body;
  var PSEUDO = /::?(hover|focus-visible|focus-within|focus|active|visited|link|target|checked|disabled|placeholder-shown|before|after|placeholder|selection|marker|first-line|first-letter|backdrop|-webkit-[a-z-]+|-moz-[a-z-]+)(\([^)]*\))?/gi;
  function test(s) {
    var plain = s.replace(PSEUDO, "").trim();
    if (!plain) return false;
    try {
      return el.matches(plain) || !!el.querySelector(plain) || root.matches(plain) || (body && body.matches(plain));
    } catch (e) {
      return false;
    }
  }
  function keep(sel) { return sel.split(",").some(function (s) { return test(s); }); }
  var used = { anim: {}, font: {} };
  function rules(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.type === 1) {
        if (keep(r.selectorText)) {
          out.push(r.cssText);
          var a = r.style.animationName || "";
          a.split(",").forEach(function (n) { n = n.trim(); if (n && n !== "none") used.anim[n] = 1; });
          (r.style.fontFamily || "").split(",").forEach(function (n) { n = n.trim().replace(/^["']|["']$/g, ""); if (n) used.font[n] = 1; });
        }
      } else if (r.type === 4 || r.type === 12 || (r.cssRules && r.conditionText !== undefined)) {
        var inner = rules(r.cssRules);
        if (inner.length) out.push((r.type === 4 ? "@media " + r.conditionText : r.type === 12 ? "@supports " + r.conditionText : r.cssText.slice(0, r.cssText.indexOf("{")).trim()) + " {\n" + inner.map(function (x) { return "  " + x; }).join("\n") + "\n}");
      } else if (r.type === 7 || r.type === 5) {
        out.push({ late: r });
      }
    }
    return out;
  }
  var all = [];
  for (var s = 0; s < document.styleSheets.length; s++) {
    var sh = document.styleSheets[s];
    var list;
    try { list = sh.cssRules; } catch (e) { continue; }
    if (!list) continue;
    all = all.concat(rules(list));
  }
  return all.map(function (x) {
    if (typeof x === "string") return x;
    var r = x.late;
    if (r.type === 7) return used.anim[r.name] ? r.cssText : "";
    var fam = (r.style.getPropertyValue("font-family") || "").replace(/^["']|["']$/g, "");
    return used.font[fam] ? r.cssText : "";
  }).filter(Boolean).join("\n");
})`;

/** The HTML of part `id` (data-kv number, checked against its tag) exactly as written in the file */
export function partSource(html: string, id: number, tag: string): string | null {
  const els = boardElements(html);
  const e = Number.isInteger(id) ? els[id] : undefined;
  if (!e || e.el.tagName !== tag.toLowerCase()) return null;
  return html.slice(e.start, e.end);
}

/** Every CSS of the page (style blocks + the board's own stylesheets): used when no browser is found */
async function allCss(root: string, rel: string, html: string): Promise<string> {
  const blocks = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]!.trim());
  for (const href of localStylesheets(html)) {
    try {
      blocks.push((await readFile(await servableFile(root, path.posix.join(path.posix.dirname(rel), href)), "utf8")).trim());
    } catch {
      // missing stylesheet: nothing to copy
    }
  }
  return blocks.filter(Boolean).join("\n\n");
}

/** Salin kode: a section's HTML with the CSS that styles it (and the motion script when it uses Kanvas effects). */
export async function sectionCode(root: string, rel: string, id: number, tag: string, opts: { browser?: boolean } = {}): Promise<SectionCode> {
  const abs = await servableFile(root, rel);
  const html = await readFile(abs, "utf8");
  const part = partSource(html, id, tag);
  if (part === null) throw new RangeError("part");
  let css: string | null = null;
  if (opts.browser !== false) {
    try {
      css = await withBoard({ root, rel, width: DEVICE_SIZE.pc.w, height: DEVICE_SIZE.pc.h, motion: true, tagged: true }, async ({ page }) => {
        return (await page.evaluate(`${CSS_FOR_JS}(${JSON.stringify(`[data-kv="${id}"]`)})`)) as string | null;
      });
    } catch {
      css = null;
    }
  }
  if (css === null) css = await allCss(root, rel, html);
  const motion = /\sdata-kv-(anim|scroll)\s*=/.test(part);
  return { html: part.trim(), css: css.slice(0, CODE_CSS_MAX), js: motion ? MOTION_JS : "" };
}

/** What is put on the clipboard */
export function codeText(c: SectionCode): string {
  return [c.css ? `<style>\n${c.css}\n</style>` : "", c.html, c.js ? `<script>${c.js}</script>` : ""].filter(Boolean).join("\n\n") + "\n";
}

/** File name of a download (board path + part + format) */
export function exportName(rel: string, ext: string, extra?: string): string {
  const parts = rel.replace(/\.html?$/i, "").split("/").slice(1);
  const base = [...parts, extra ?? ""].filter(Boolean).join("-");
  const clean = base.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 90) || "kanvas";
  return `${clean}.${ext}`;
}
