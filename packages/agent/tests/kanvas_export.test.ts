// Kanvas stage 4a: downloads (formats, sharpness, frames, ZIP) and Salin kode
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { boardElements } from "../src/kanvas_edit.js";
import { ExportError, codeText, exportName, fitScale, frameLayout, normalizeExport, partSource, sectionCode, type ExportOptions } from "../src/kanvas_export.js";
import { boardFileOf, boardUrl, withHeadScript } from "../src/kanvas_shot.js";
import { inlinePictures, SVG_JS } from "../src/kanvas_svg.js";
import { crc32, makeZip, uniqueNames } from "../src/zip.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-kexport-"));
  process.env.RAFFIA_WORKSPACE = ws;
  delete process.env.RAFFIA_AUTH_TOKEN;
});
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
  rmSync(ws, { recursive: true, force: true });
  if (savedEnv.ws === undefined) delete process.env.RAFFIA_WORKSPACE;
  else process.env.RAFFIA_WORKSPACE = savedEnv.ws;
  if (savedEnv.token === undefined) delete process.env.RAFFIA_AUTH_TOKEN;
  else process.env.RAFFIA_AUTH_TOKEN = savedEnv.token;
});

const put = (rel: string, text: string) => {
  const abs = path.join(ws, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
};

const PAGE = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="style.css">
  <style>.hero { padding: 40px; } .menu { display: grid; }</style>
</head>
<body>
  <section class="hero" data-section="Hero"><h1>Kopi sore</h1></section>
  <section class="menu" data-section="Menu" data-kv-scroll="reveal"><p>Menu</p></section>
</body>
</html>
`;

const base: ExportOptions = { root: "/w", rel: "desain/kopi/arah-a/index.html", device: "tablet", part: "page", format: "png", scale: 2, transparent: true };

describe("download options", () => {
  it("keeps what each format can do", () => {
    expect(normalizeExport({ ...base, format: "pdf" })).toMatchObject({ scale: 1, transparent: false });
    expect(normalizeExport({ ...base, format: "svg" })).toMatchObject({ scale: 1, transparent: true });
    expect(normalizeExport({ ...base, format: "jpg" })).toMatchObject({ scale: 2, transparent: false });
    expect(normalizeExport({ ...base, scale: 7 }).scale).toBe(1);
  });

  it("frames show the first screen of the phone or PC version, only for PNG / JPG of the whole board", () => {
    expect(normalizeExport({ ...base, frame: "hp" })).toMatchObject({ device: "hp", part: "screen", transparent: false });
    expect(normalizeExport({ ...base, frame: "laptop" })).toMatchObject({ device: "pc", part: "screen" });
    // A graphic keeps its own size (fitted into the frame's screen)
    expect(normalizeExport({ ...base, fixed: { w: 1080, h: 1080 }, frame: "hp" })).toMatchObject({ device: "tablet", part: "page" });
    expect(() => normalizeExport({ ...base, format: "pdf", frame: "hp" })).toThrow(ExportError);
    expect(() => normalizeExport({ ...base, part: "section", section: 0, frame: "laptop" })).toThrow(ExportError);
  });

  it("needs a section number or a part id", () => {
    expect(() => normalizeExport({ ...base, part: "section" })).toThrow(ExportError);
    expect(() => normalizeExport({ ...base, part: "part", id: 3, tag: "h1 onload" })).toThrow(ExportError);
    expect(normalizeExport({ ...base, part: "part", id: 3, tag: "h1" }).part).toBe("part");
  });

  it("lowers the sharpness of very long pages", () => {
    expect(fitScale(2, 1440, 3000)).toBe(2);
    expect(fitScale(3, 1440, 9000)).toBeLessThan(3);
    expect(fitScale(3, 1440, 9000) * 9000).toBeLessThanOrEqual(16_384);
    expect(fitScale(3, 1440, 9000) ** 2 * 1440 * 9000).toBeLessThanOrEqual(90_000_000);
  });

  it("names files after the board", () => {
    expect(exportName("desain/kopi/arah-a/index.html", "pdf")).toBe("kopi-arah-a-index.pdf");
    expect(exportName("desain/kopi/arah-a/index.html", "png", "Hero utama")).toBe("kopi-arah-a-index-Hero-utama.png");
  });
});

describe("device frames", () => {
  it("draws the phone and laptop around the picture, see-through for PNG", () => {
    const hp = frameLayout("hp", false).html("data:image/png;base64,AAAA");
    expect(hp).toContain("background:transparent");
    expect(hp).toContain("url(data:image/png;base64,AAAA)");
    const laptop = frameLayout("laptop", true);
    expect(laptop.html("x")).toContain("#eef0f3");
    expect(laptop.w).toBeGreaterThan(1440);
    expect(frameLayout("hp", false).h).toBeGreaterThan(844);
  });
});

describe("headless page helpers", () => {
  it("maps work-folder files to the headless host and back", () => {
    expect(boardUrl("desain/kopi/arah a/index.html")).toBe("http://raffia-kanvas.localhost/desain/kopi/arah%20a/index.html");
    expect(boardFileOf("http://raffia-kanvas.localhost/desain/kopi/img/a%20b.png")).toBe("desain/kopi/img/a b.png");
    expect(boardFileOf("https://example.com/a.png")).toBeNull();
  });

  it("puts the vh script first in <head>", () => {
    expect(withHeadScript("<!doctype html><html><head><title>x</title></head></html>", "<script>s</script>")).toBe("<!doctype html><html><head><script>s</script><title>x</title></head></html>");
    expect(withHeadScript("<!doctype html><p>x</p>", "<s>")).toBe("<!doctype html><s><p>x</p>");
  });
});

describe("SVG", () => {
  it("is plain browser JavaScript taking the region", () => {
    expect(SVG_JS.startsWith("(function (R) {")).toBe(true);
    expect(() => new Function(`return ${SVG_JS}`)).not.toThrow();
  });

  it("draws rotated / scaled parts with an SVG transform around their origin", () => {
    expect(SVG_JS).toContain("matrixOf(el, cs)");
    expect(SVG_JS).toContain('<g transform="translate(');
    expect(SVG_JS).toMatch(/setProperty\("transition", "none", "important"\)/);
  });

  it("inlines the work folder's pictures and leaves others alone", async () => {
    const svg = '<svg><image href="http://raffia-kanvas.localhost/desain/a.png"/><image href="https://cdn.example/b.png"/><image href="http://raffia-kanvas.localhost/desain/missing.png"/></svg>';
    const out = await inlinePictures(svg, boardFileOf, async (rel) => (rel === "desain/a.png" ? { data: Buffer.from("PNG"), type: "image/png" } : null));
    expect(out).toContain(`href="data:image/png;base64,${Buffer.from("PNG").toString("base64")}"`);
    expect(out).toContain('href="https://cdn.example/b.png"');
    expect(out).toContain('href="http://raffia-kanvas.localhost/desain/missing.png"');
  });
});

describe("Salin kode", () => {
  it("takes the section exactly as written in the file", () => {
    const id = boardElements(PAGE).findIndex((e) => e.el.attrs.some((a) => a.value === "Menu"));
    expect(partSource(PAGE, id, "section")).toBe('<section class="menu" data-section="Menu" data-kv-scroll="reveal"><p>Menu</p></section>');
    // Stale number (the file changed): nothing
    expect(partSource(PAGE, id, "header")).toBeNull();
    expect(partSource(PAGE, 99, "section")).toBeNull();
  });

  it("without a browser copies every CSS of the page, plus the motion script when effects are used", async () => {
    put("desain/kopi/arah-a/index.html", PAGE);
    put("desain/kopi/arah-a/style.css", "h1 { font-size: 64px; }");
    const id = boardElements(PAGE).findIndex((e) => e.el.attrs.some((a) => a.value === "Menu"));
    const code = await sectionCode(ws, "desain/kopi/arah-a/index.html", id, "section", { browser: false });
    expect(code.css).toContain(".hero { padding: 40px; }");
    expect(code.css).toContain("h1 { font-size: 64px; }");
    expect(code.js).toContain("__kvMotion");
    const text = codeText(code);
    expect(text.startsWith("<style>\n")).toBe(true);
    expect(text).toContain('<section class="menu"');
    const hero = await sectionCode(ws, "desain/kopi/arah-a/index.html", 0, "section", { browser: false });
    expect(hero.js).toBe("");
    await expect(sectionCode(ws, "desain/kopi/arah-a/index.html", 0, "footer", { browser: false })).rejects.toThrow(RangeError);
  });
});

describe("ZIP", () => {
  it("matches the standard CRC-32", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  it("writes files that unpack again (deflated or stored)", () => {
    const text = Buffer.from("halo ".repeat(200));
    const tiny = Buffer.from("x");
    const zip = makeZip([
      { name: "papan-a.svg", data: text },
      { name: "kecil.png", data: tiny },
    ]);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    // First entry: deflated
    expect(zip.readUInt16LE(8)).toBe(8);
    const size = zip.readUInt32LE(18);
    const nameLen = zip.readUInt16LE(26);
    expect(zip.subarray(30, 30 + nameLen).toString()).toBe("papan-a.svg");
    expect(inflateRawSync(zip.subarray(30 + nameLen, 30 + nameLen + size)).equals(text)).toBe(true);
    // Second entry: stored (deflate would be bigger)
    const second = 30 + nameLen + size;
    expect(zip.readUInt16LE(second + 8)).toBe(0);
    // End record: two entries
    const end = zip.length - 22;
    expect(zip.readUInt32LE(end)).toBe(0x06054b50);
    expect(zip.readUInt16LE(end + 10)).toBe(2);
  });

  it("keeps names unique", () => {
    expect(uniqueNames(["a.png", "A.png", "a.png", "b.png"])).toEqual(["a.png", "A-2.png", "a-3.png", "b.png"]);
  });
});

// ---------------------------------------------------------------- over HTTP (no browser needed)

async function startServer() {
  const store = createRaffiaDb(":memory:");
  const stream: StreamChatFn = async function* () {
    yield { type: "done", text: "" };
  };
  const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  disposers.push(() => server.close());
  return url;
}

describe("stage 4a over HTTP", () => {
  it("refuses paths that are not boards and impossible combinations", async () => {
    put("desain/kopi/arah-a/index.html", PAGE);
    const url = await startServer();
    const en = { headers: { "Accept-Language": "en" } };
    expect((await fetch(`${url}/api/kanvas/export?path=${encodeURIComponent("src/index.html")}`, en)).status).toBe(400);
    const framed = await fetch(`${url}/api/kanvas/export?path=${encodeURIComponent("desain/kopi/arah-a/index.html")}&format=pdf&frame=hp`, en);
    expect(framed.status).toBe(400);
    expect(((await framed.json()) as { error: string }).error).toContain("Device frames");
    const zip = await fetch(`${url}/api/kanvas/export-zip`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ boards: [{ path: "../x.html" }] }) });
    expect(zip.status).toBe(400);
  });

  it("Salin kode answers 409 for a part that changed, 400 for a bad tag", async () => {
    put("desain/kopi/arah-a/index.html", PAGE);
    const url = await startServer();
    const q = (id: number, tag: string) => fetch(`${url}/api/kanvas/code?path=${encodeURIComponent("desain/kopi/arah-a/index.html")}&id=${id}&tag=${encodeURIComponent(tag)}`);
    expect((await q(0, "footer")).status).toBe(409);
    expect((await q(0, "x y")).status).toBe(400);
  });
});
