/**
 * Kanvas pictures: a board rendered in a headless copy of the user's own Chrome / Edge / Brave (playwright-core,
 * the same browser finder as the browser plugin). Used by the agent's design_check (screenshot + errors) and by
 * the PNG download of a board or one section.
 *
 * Files are served straight from the work folder through request interception (no HTTP server, no token); the
 * page may still load fonts from the internet, but never anything on this PC or the local network.
 */
import { readFile } from "node:fs/promises";
import type { Browser, Page } from "playwright-core";
import { findBrowser } from "@raffia/dsh-browser";
import type { ToolResult, UiLang } from "@raffia/shared";
import { pick } from "./i18n.js";
import { mimeOf, servableFile } from "./workspace.js";
import { isBoardPath, KANVAS_SHIM, rewriteHtmlVh, rewriteVh } from "./kanvas.js";
import { tagBoardIds } from "./kanvas_edit.js";

export type Device = "pc" | "tablet" | "hp";
export const DEVICE_SIZE: Record<Device, { w: number; h: number }> = {
  pc: { w: 1440, h: 900 },
  tablet: { w: 834, h: 1112 },
  hp: { w: 390, h: 844 },
};
export const isDevice = (v: unknown): v is Device => v === "pc" || v === "tablet" || v === "hp";

const HOST = "raffia-kanvas.localhost";
export const MAX_SHOT_HEIGHT = 16_000;
const IDLE_CLOSE_MS = 90_000;

export class NoBrowserError extends Error {}

let shared: Promise<Browser> | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
/** Pages open right now (a long recording keeps the browser from closing as idle) */
let inUse = 0;

function armIdle(): void {
  clearTimeout(idle);
  idle = setTimeout(() => (inUse > 0 ? armIdle() : void closeKanvasBrowser()), IDLE_CLOSE_MS);
  idle.unref?.();
}

async function browser(): Promise<Browser> {
  if (!shared) {
    const exe = findBrowser("auto", process.env.RAFFIA_KANVAS_BROWSER || undefined);
    if (!exe) throw new NoBrowserError("no browser");
    const launch = import("playwright-core").then(({ chromium }) =>
      chromium.launch({
        executablePath: exe,
        headless: true,
        args: ["--hide-scrollbars", "--mute-audio", "--enable-unsafe-swiftshader"],
        // Raffia stops normally on Ctrl+C / when the app quits; the browser ends with it (its pipe closes)
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      })
    );
    shared = launch;
    launch.then(
      (b) => b.on("disconnected", () => shared === launch && (shared = null)),
      () => shared === launch && (shared = null)
    );
  }
  armIdle();
  return shared;
}

/** Runs `fn` with the browser counted as busy */
async function using<T>(fn: (b: Browser) => Promise<T>): Promise<T> {
  const b = await browser();
  inUse++;
  try {
    return await fn(b);
  } finally {
    inUse--;
    armIdle();
  }
}

/** Closes the headless browser (idle timer, server shutdown, tests). */
export async function closeKanvasBrowser(): Promise<void> {
  clearTimeout(idle);
  const b = shared;
  shared = null;
  await b?.then((x) => x.close()).catch(() => undefined);
}

/** Requests the page may not make: this PC and private networks (the design runs real JavaScript) */
function forbiddenHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "0.0.0.0" ||
    h === "::1" ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^(fc|fd|fe80)/.test(h)
  );
}

export interface ShotOptions {
  root: string;
  /** Board file (workspace path, forward slashes) */
  rel: string;
  width: number;
  height: number;
  /** Whole page (boards grow with their content); false = just width × height (graphics) */
  fullPage: boolean;
  /** Only this section (0-based) */
  section?: number;
  format: "png" | "jpeg";
  /** Pixel ratio (0.5 = half size picture for the model) */
  scale?: number;
}

export interface Shot {
  data: Buffer;
  mimeType: string;
  pageHeight: number;
  sections: string[];
  errors: string[];
}

export const SECTIONS_JS = `(() => { let l = [...document.querySelectorAll("[data-section]")]; if (!l.length && document.body) l = [...document.body.children].filter((e) => /^(SECTION|HEADER|FOOTER|NAV|MAIN)$/.test(e.tagName)); return l; })()`;

export interface BoardPageOptions {
  root: string;
  rel: string;
  width: number;
  height: number;
  scale?: number;
  /** Let entrance animations run (default: reduced motion, so pictures show their end state) */
  motion?: boolean;
  /** Serve the board the way the Kanvas shows it: vh pinned to `height` (print layouts keep their screen heights) */
  pinVh?: boolean;
  /** Serve the board with its data-kv numbers (the ids the Kanvas uses for its parts) */
  tagged?: boolean;
  /** Runs on the new page before the board loads (the GIF / MP4 recorder installs its own clock here) */
  prepare?: (page: Page) => Promise<void>;
}

export interface BoardPage {
  page: Page;
  /** Page height (CSS px) and section names */
  info: { h: number; s: string[] };
  errors: string[];
}

/** URL of a workspace file inside the headless page */
export const boardUrl = (rel: string) => `http://${HOST}/${rel.split("/").map(encodeURIComponent).join("/")}`;

/** Workspace path of a URL served to the headless page (null for any other URL) */
export function boardFileOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.host === HOST ? decodeURIComponent(u.pathname.slice(1)) : null;
  } catch {
    return null;
  }
}

/** Opens a board in the headless browser, runs `fn`, closes it again. */
export async function withBoard<T>(o: BoardPageOptions, fn: (b: BoardPage) => Promise<T>): Promise<T> {
  if (!isBoardPath(o.rel)) throw new Error("not a board");
  return using((b) => openBoard(b, o, fn));
}

async function openBoard<T>(b: Browser, o: BoardPageOptions, fn: (b: BoardPage) => Promise<T>): Promise<T> {
  // Reduced motion: entrance animations (Kanvas presets and most libraries) show their end state in the picture
  const ctx = await b.newContext({
    viewport: { width: o.width, height: o.height },
    deviceScaleFactor: o.scale ?? 1,
    reducedMotion: o.motion ? "no-preference" : "reduce",
  });
  const errors: string[] = [];
  try {
    await ctx.route("**/*", async (route) => {
      let url: URL;
      try {
        url = new URL(route.request().url());
      } catch {
        return route.abort();
      }
      if (url.host === HOST) {
        const rel = decodeURIComponent(url.pathname.slice(1));
        try {
          const abs = await servableFile(o.root, rel);
          const type = mimeOf(abs);
          if ((o.pinVh || o.tagged) && rel === o.rel) {
            let html = await readFile(abs, "utf8");
            if (o.tagged) html = tagBoardIds(html);
            if (o.pinVh) html = withHeadScript(rewriteHtmlVh(html), KANVAS_SHIM);
            return route.fulfill({ status: 200, contentType: type, body: html });
          }
          if (o.pinVh && /^text\/css/.test(type)) return route.fulfill({ status: 200, contentType: type, body: rewriteVh(await readFile(abs, "utf8")) });
          return route.fulfill({ status: 200, contentType: type, body: await readFile(abs) });
        } catch {
          errors.push(`404 ${rel}`);
          return route.fulfill({ status: 404, contentType: "text/plain", body: "" });
        }
      }
      if (!/^https?:$/.test(url.protocol) && url.protocol !== "data:" && url.protocol !== "blob:") return route.abort();
      if (forbiddenHost(url.hostname)) return route.abort();
      return route.continue();
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 300)));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text().slice(0, 300));
    });
    if (o.prepare) await o.prepare(page);
    await page.goto(`${boardUrl(o.rel)}${o.pinVh ? `?kh=${o.height}` : ""}`, { waitUntil: "load", timeout: 25_000 });
    // Fonts, Babel (React designs) and entrance animations settle
    await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
    await page.waitForTimeout(800);
    const info = (await page.evaluate(
      `(() => { const l = ${SECTIONS_JS}; return { h: Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)), s: l.map((e) => (e.getAttribute("data-section") || e.id || e.tagName.toLowerCase()).slice(0, 40)) }; })()`
    )) as { h: number; s: string[] };
    return await fn({ page, info, errors });
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/** A blank headless page (device frames are drawn in one) */
export async function withBlankPage<T>(width: number, height: number, scale: number, fn: (page: Page) => Promise<T>): Promise<T> {
  return using(async (b) => {
    const ctx = await b.newContext({ viewport: { width, height }, deviceScaleFactor: scale, javaScriptEnabled: false });
    try {
      // Only the picture inside the page (a data: URL) may load
      await ctx.route("**/*", (route) => (route.request().url().startsWith("data:") ? route.continue() : route.abort()));
      return await fn(await ctx.newPage());
    } finally {
      await ctx.close().catch(() => undefined);
    }
  });
}

/**
 * An empty page with JavaScript for the MP4 recorder: the browser's own video encoder (WebCodecs) needs a secure
 * page, which the private *.localhost address is. Nothing else loads.
 */
export async function withRecorderPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  return using(async (b) => {
    const ctx = await b.newContext({ viewport: { width: 64, height: 64 } });
    try {
      const home = `http://${HOST}/`;
      await ctx.route("**/*", (route) =>
        route.request().url() === home ? route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>rec</title>" }) : route.abort()
      );
      const page = await ctx.newPage();
      await page.goto(home);
      return await fn(page);
    } finally {
      await ctx.close().catch(() => undefined);
    }
  });
}

/** `script` placed right after <head> (or at the start of the page) */
export function withHeadScript(html: string, script: string): string {
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + script + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return html.slice(0, at) + script + html.slice(at);
}

export async function shootBoard(o: ShotOptions): Promise<Shot> {
  return withBoard(o, async ({ page, info, errors }) => {
    let data: Buffer;
    if (o.section !== undefined) {
      if (o.section < 0 || o.section >= info.s.length) throw new RangeError("section");
      await page.evaluate(`(() => { const l = ${SECTIONS_JS}; l[${Math.floor(o.section)}].setAttribute("data-kanvas-pick", ""); })()`);
      data = await page.locator("[data-kanvas-pick]").first().screenshot({ type: o.format, ...(o.format === "jpeg" ? { quality: 72 } : {}), animations: "allow" });
    } else {
      const tall = o.fullPage && info.h > o.height;
      data = await page.screenshot({
        type: o.format,
        ...(o.format === "jpeg" ? { quality: 72 } : {}),
        ...(tall
          ? info.h > MAX_SHOT_HEIGHT
            ? { fullPage: true, clip: { x: 0, y: 0, width: o.width, height: MAX_SHOT_HEIGHT } }
            : { fullPage: true }
          : {}),
      });
    }
    return { data, mimeType: o.format === "png" ? "image/png" : "image/jpeg", pageHeight: info.h, sections: info.s, errors: [...new Set(errors)].slice(0, 12) };
  });
}

/** The agent's design_check tool. */
export async function designCheckTool(args: Record<string, unknown>, root: string, lang?: UiLang): Promise<ToolResult> {
  const rel = String(args.path ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!isBoardPath(rel)) {
    return { output: pick(lang, `Bukan papan Kanvas: ${rel || "(kosong)"}. Pakai file HTML di desain/<proyek>/…`, `Not a Kanvas board: ${rel || "(empty)"}. Use an HTML file in desain/<project>/…`) };
  }
  const device = isDevice(args.device) ? args.device : "pc";
  const size = DEVICE_SIZE[device];
  const n = Number(args.section);
  const section = Number.isInteger(n) && n >= 1 ? n - 1 : undefined;
  try {
    const shot = await shootBoard({ root, rel, width: size.w, height: size.h, fullPage: true, section, format: "jpeg", scale: device === "hp" ? 1 : 0.5 });
    const errs = shot.errors.length ? shot.errors.map((e) => `- ${e}`).join("\n") : pick(lang, "tidak ada", "none");
    return {
      output: pick(
        lang,
        `Papan ${rel} · ${device.toUpperCase()} ${size.w} px · tinggi halaman ${shot.pageHeight} px · ${shot.sections.length} section: ${shot.sections.join(", ") || "-"}${section !== undefined ? ` · gambar: section ${section + 1}` : ""}\nError: ${errs}`,
        `Board ${rel} · ${device.toUpperCase()} ${size.w} px · page height ${shot.pageHeight} px · ${shot.sections.length} sections: ${shot.sections.join(", ") || "-"}${section !== undefined ? ` · picture: section ${section + 1}` : ""}\nErrors: ${errs}`
      ),
      images: [{ data: shot.data.toString("base64"), mimeType: shot.mimeType }],
    };
  } catch (e) {
    if (e instanceof NoBrowserError) {
      return {
        output: pick(
          lang,
          "Cek tampilan dilewati: Chrome, Edge, atau Brave tidak ditemukan di PC ini. Beri tahu pengguna bahwa desain belum dicek lewat screenshot.",
          "Visual check skipped: Chrome, Edge or Brave was not found on this PC. Tell the user the design was not checked with a screenshot."
        ),
        outcome: "failed",
      };
    }
    if (e instanceof RangeError) return { output: pick(lang, `Section ${n} tidak ada di ${rel}.`, `There is no section ${n} in ${rel}.`) };
    return { output: pick(lang, `Cek tampilan gagal: ${(e as Error)?.message ?? e}`, `Visual check failed: ${(e as Error)?.message ?? e}`), outcome: "failed" };
  }
}
