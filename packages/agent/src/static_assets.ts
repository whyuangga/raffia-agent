/**
 * Serving the built web UI faster (the desktop window, and phones over Wi-Fi / Tailscale):
 *
 * - Files Vite names with a content hash (`assets/index-AbC123_x.js`) never change under that name, so the
 *   browser may keep them for a year without asking again. index.html and sw.js are always checked, so a new
 *   version still shows up right after an update.
 * - Scripts, styles and SVGs are sent compressed (brotli, else gzip). Each file is compressed once and kept in
 *   memory: the UI is about 1 MB, compressed about a quarter of that.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { NextFunction, Request, Response } from "express";

/** `name-<8 character hash>.ext`, as Vite writes them into assets/ */
export const HASHED_ASSET = /-[A-Za-z0-9_-]{8}\.(js|css|woff2?|ttf|svg|png|jpe?g|webp|gif|ico|wasm)$/;
const COMPRESSIBLE: Record<string, string> = {
  ".js": "application/javascript; charset=UTF-8",
  ".css": "text/css; charset=UTF-8",
  ".svg": "image/svg+xml",
};
const MAX_COMPRESS_BYTES = 4 * 1024 * 1024;
const IMMUTABLE = "public, max-age=31536000, immutable";

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

export function cacheControlFor(file: string): string | null {
  const base = path.basename(file);
  if (HASHED_ASSET.test(base) && path.basename(path.dirname(file)) === "assets") return IMMUTABLE;
  if (base.endsWith(".html") || base === "sw.js" || base === "manifest.webmanifest") return "no-cache";
  return null;
}

/** The encoding to send for an Accept-Encoding header: brotli first, then gzip, else none. */
export function pickEncoding(accept: string | undefined): "br" | "gzip" | null {
  const parts = String(accept ?? "")
    .toLowerCase()
    .split(",")
    .map((p) => p.trim().split(";"))
    .filter(([name, ...params]) => name && !params.some((x) => /^\s*q=0(\.0*)?\s*$/.test(x)))
    .map(([name]) => name.trim());
  if (parts.includes("br")) return "br";
  if (parts.includes("gzip")) return "gzip";
  return null;
}

/** Express middleware for hashed, compressible files under `<webDist>/assets/`; everything else goes on. */
export function compressedAssets(webDist: string) {
  const root = path.resolve(webDist, "assets");
  const cache = new Map<string, Promise<{ br: Buffer; gzip: Buffer } | null>>();
  const load = (abs: string) => {
    let entry = cache.get(abs);
    if (!entry) {
      entry = (async () => {
        const st = await stat(abs).catch(() => null);
        if (!st?.isFile() || st.size > MAX_COMPRESS_BYTES) return null;
        const raw = await readFile(abs);
        const [br, gz] = await Promise.all([
          // Quality 5: close to the best size for UI code, and fast enough on a slow PC for the first request
          brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
          gzip(raw, { level: 6 }),
        ]);
        return { br, gzip: gz };
      })().catch(() => null);
      // Only real files stay (a made-up name must not grow the cache); the UI has far fewer than this
      if (cache.size >= 300) cache.clear();
      cache.set(abs, entry);
      void entry.then((v) => {
        if (!v) cache.delete(abs);
      });
    }
    return entry;
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    if ((req.method !== "GET" && req.method !== "HEAD") || !req.path.startsWith("/assets/")) return next();
    const enc = pickEncoding(req.headers["accept-encoding"]);
    const ext = path.extname(req.path).toLowerCase();
    if (!enc || !COMPRESSIBLE[ext] || !HASHED_ASSET.test(req.path)) return next();
    let rel: string;
    try {
      rel = decodeURIComponent(req.path.slice("/assets/".length));
    } catch {
      return next();
    }
    const abs = path.resolve(root, rel);
    if (path.dirname(abs) !== root) return next(); // no sub folders, no ../
    void load(abs).then((packed) => {
      if (!packed) return next();
      const body = packed[enc];
      res.setHeader("Content-Type", COMPRESSIBLE[ext]);
      res.setHeader("Content-Encoding", enc);
      res.setHeader("Content-Length", String(body.length));
      res.setHeader("Cache-Control", IMMUTABLE);
      res.setHeader("Vary", "Accept-Encoding");
      if (req.method === "HEAD") res.end();
      else res.end(body);
    }, next);
  };
}
