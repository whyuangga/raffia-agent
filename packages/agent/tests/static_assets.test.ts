/** Web UI files: hashed ones compressed + kept by the browser, index.html always checked (src/static_assets.ts). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import express from "express";
import { cacheControlFor, compressedAssets, HASHED_ASSET, pickEncoding } from "../src/static_assets.js";

const JS = "export const hello = 'Raffia';\n".repeat(400);
let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "raffia-static-"));
  mkdirSync(path.join(dir, "assets"));
  writeFileSync(path.join(dir, "index.html"), "<html></html>");
  writeFileSync(path.join(dir, "assets", "index-AbC12_-9.js"), JS);
  writeFileSync(path.join(dir, "assets", "favicon-192.png"), "png");
  writeFileSync(path.join(dir, "secret-AAAAAAAA.js"), "outside assets");
  const app = express();
  app.use(compressedAssets(dir));
  app.use(express.static(dir, { setHeaders: (res, file) => cacheControlFor(file) && res.setHeader("Cache-Control", cacheControlFor(file)!) }));
  app.use((_req, res) => res.status(404).end("nope"));
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("static web UI files", () => {
  it("knows Vite's hashed names and the files that must always be checked", () => {
    expect(HASHED_ASSET.test("index-AbC12_-9.js")).toBe(true);
    expect(HASHED_ASSET.test("favicon-192.png")).toBe(false);
    expect(HASHED_ASSET.test("logo_raffia_primal.svg")).toBe(false);
    expect(cacheControlFor("/w/assets/index-AbC12_-9.js")).toContain("immutable");
    expect(cacheControlFor("/w/secret-AAAAAAAA.js")).toBeNull(); // not under assets/
    expect(cacheControlFor("/w/index.html")).toBe("no-cache");
    expect(cacheControlFor("/w/sw.js")).toBe("no-cache");
    expect(cacheControlFor("/w/assets/favicon-192.png")).toBeNull();
  });

  it("picks brotli, then gzip, and respects q=0", () => {
    expect(pickEncoding("gzip, deflate, br, zstd")).toBe("br");
    expect(pickEncoding("gzip")).toBe("gzip");
    expect(pickEncoding("br;q=0, gzip")).toBe("gzip");
    expect(pickEncoding("identity")).toBeNull();
    expect(pickEncoding(undefined)).toBeNull();
  });

  it("sends hashed scripts compressed with a long cache, the same content as the file", async () => {
    // fetch() decompresses on its own: check the headers, then decode the raw bytes ourselves
    const br = await fetch(`${base}/assets/index-AbC12_-9.js`, { headers: { "Accept-Encoding": "br" } });
    expect(br.headers.get("content-encoding")).toBe("br");
    expect(br.headers.get("cache-control")).toContain("immutable");
    expect(br.headers.get("vary")).toBe("Accept-Encoding");
    expect(await br.text()).toBe(JS);
    const raw = await new Promise<Buffer>((resolve, reject) => {
      import("node:http").then(({ get }) =>
        get(`${base}/assets/index-AbC12_-9.js`, { headers: { "Accept-Encoding": "gzip" } }, (res) => {
          const parts: Buffer[] = [];
          res.on("data", (c: Buffer) => parts.push(c));
          res.on("end", () => resolve(Buffer.concat(parts)));
        }).on("error", reject)
      );
    });
    expect(raw.length).toBeLessThan(JS.length / 5);
    expect(zlib.gunzipSync(raw).toString()).toBe(JS);
  });

  it("leaves other files to the normal static handler (no compression, no long cache)", async () => {
    const plain = await fetch(`${base}/assets/index-AbC12_-9.js`, { headers: { "Accept-Encoding": "identity" } });
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe(JS);
    const png = await fetch(`${base}/assets/favicon-192.png`, { headers: { "Accept-Encoding": "br" } });
    expect(png.headers.get("content-encoding")).toBeNull();
    expect(png.headers.get("cache-control")).not.toContain("immutable");
    const index = await fetch(`${base}/index.html`);
    expect(index.headers.get("cache-control")).toBe("no-cache");
  });

  it("never reads outside assets/ and does not cache made-up names", async () => {
    const up = await fetch(`${base}/assets/..%2Fsecret-AAAAAAAA.js`, { headers: { "Accept-Encoding": "br" } });
    // Not compressed or cached by us; the normal static handler decides (that file is inside the web root)
    expect(up.headers.get("content-encoding")).toBeNull();
    expect(up.headers.get("cache-control") ?? "").not.toContain("immutable");
    const missing = await fetch(`${base}/assets/nope-ZZZZZZZZ.js`, { headers: { "Accept-Encoding": "br" } });
    expect(missing.status).toBe(404);
  });
});
