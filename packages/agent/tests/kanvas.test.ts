/** Kanvas (Desain mode): options, the desain/ write limit, project discovery, board previews, offline libraries. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { blockedInDesign, designModePrompt, designWritable, isBoardPath, libsFor,
  libsReferenced, listKanvasProjects, rewriteHtmlVh, rewriteVh, sanitizeDesign } from "../src/kanvas.js";
import { ensureKanvasLibs, integrityOf, KANVAS_LIBS, untar } from "../src/kanvas_lib.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-kanvas-"));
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

describe("design options", () => {
  it("keeps only valid choices", () => {
    expect(sanitizeDesign(null)).toBeNull();
    expect(sanitizeDesign({})).toEqual({ kind: "auto", tech: "auto", libs: "auto", variants: 3 });
    expect(sanitizeDesign({ kind: "graphic", tech: "react", libs: ["gsap", "evil", "gsap", "three"], variants: 1, size: { w: 1080, h: 1350, label: "IG" } })).toEqual({
      kind: "graphic",
      tech: "react",
      libs: ["gsap", "three"],
      variants: 1,
      size: { w: 1080, h: 1350, label: "IG" },
    });
    expect(sanitizeDesign({ size: { w: 99999, h: 10 } })?.size).toBeUndefined();
    expect(libsFor({ kind: "web", tech: "react", libs: ["lenis"], variants: 3 })).toEqual(["lenis", "react"]);
    // "auto" libraries are fetched later, when a design first refers to them
    expect(libsFor({ kind: "auto", tech: "auto", libs: "auto", variants: 3 })).toEqual([]);
    expect(libsReferenced('<script src="../../_lib/gsap/gsap.min.js"></script><script src="../../_lib/lenis/lenis.min.js">')).toEqual(["gsap", "lenis"]);
    expect(libsReferenced("no libraries")).toEqual([]);
  });

  it("lets the AI choose (and ask with option cards) when everything is Otomatis", () => {
    const p = designModePrompt({ options: { kind: "auto", tech: "auto", libs: "auto", variants: 3 }, libs: {}, projects: [], vision: true });
    expect(p).toContain("CHOICES MARKED AUTO");
    expect(p).toContain("ask_user");
    expect(p).toContain("_lib/gsap/gsap.min.js");
    expect(p).toContain("_lib/three/");
    const fixed = designModePrompt({ options: { kind: "web", tech: "html", libs: [], variants: 3 }, libs: {}, projects: [], vision: true });
    expect(fixed).not.toContain("CHOICES MARKED AUTO");
  });

  it("writes a prompt with the folder rules, ready libraries and the missing ones", () => {
    const p = designModePrompt({ options: { kind: "app", tech: "html", libs: ["gsap", "three"], variants: 3 }, libs: { gsap: true, three: false }, projects: ["kopi"], vision: true });
    expect(p).toContain("DESIGN MODE");
    expect(p).toContain("arah-a/, arah-b/ and arah-c/");
    expect(p).toContain("_lib/gsap/gsap.min.js");
    expect(p).toContain("NOT AVAILABLE");
    expect(p).toContain("three");
    expect(p).toContain("Existing projects: kopi");
    expect(p).toContain("sample data");
    const g = designModePrompt({ options: { kind: "graphic", tech: "html", libs: [], variants: 1, size: { w: 1080, h: 1920, label: "Story" } }, libs: {}, projects: [], vision: false });
    expect(g).toContain("1080×1920 px (Story)");
    expect(g).toContain("cannot see images");
  });
});

describe("Desain mode limits", () => {
  it("allows writes only inside desain/<project>/ (not desain/_lib)", async () => {
    expect(await designWritable(ws, "desain/kopi/arah-a/index.html")).toBe(true);
    expect(await designWritable(ws, "desain/kopi/kanvas.json")).toBe(true);
    expect(await designWritable(ws, "desain/index.html")).toBe(false);
    expect(await designWritable(ws, "desain/_lib/gsap/gsap.min.js")).toBe(false);
    expect(await designWritable(ws, "desain/kopi/.git/x")).toBe(false);
    expect(await designWritable(ws, "src/app.ts")).toBe(false);
    expect(await designWritable(ws, "../luar/desain/a/b.html")).toBe(false);
    expect(await designWritable(ws, path.join(ws, "desain/kopi/arah-b/index.html"))).toBe(true);
  });

  it("refuses shell and writes elsewhere, allows looking tools", async () => {
    expect(await blockedInDesign("shell", { command: "ls" }, ws, "en")).toMatch(/Agent mode/);
    expect(await blockedInDesign("write_file", { path: "README.md" }, ws, "en")).toMatch(/only change files inside desain/);
    expect(await blockedInDesign("move_file", { from: "desain/a/arah-a/x.html", to: "x.html" }, ws)).toMatch(/Mode Desain/);
    expect(await blockedInDesign("write_file", { path: "desain/a/arah-a/index.html" }, ws)).toBeNull();
    expect(await blockedInDesign("read_file", { path: "README.md" }, ws)).toBeNull();
    expect(await blockedInDesign("design_check", { path: "desain/a/arah-a/index.html" }, ws)).toBeNull();
  });

  it("knows board paths", () => {
    expect(isBoardPath("desain/kopi/arah-a/index.html")).toBe(true);
    expect(isBoardPath("desain/kopi/index.html")).toBe(true);
    expect(isBoardPath("desain/_lib/x.html")).toBe(false);
    expect(isBoardPath("desain/kopi/../../x.html")).toBe(false);
    expect(isBoardPath("src/index.html")).toBe(false);
    expect(isBoardPath("desain/kopi/arah-a/style.css")).toBe(false);
  });
});

describe("projects on disk", () => {
  it("finds boards and pages, with names and order from kanvas.json", async () => {
    put("desain/kopi/kanvas.json", JSON.stringify({ name: "Kopi Senja", kind: "app", pages: [{ file: "dashboard.html", name: "Dasbor" }] }));
    put("desain/kopi/arah-a/index.html", "<p>a</p>");
    put("desain/kopi/arah-b/index.html", "<p>b</p>");
    put("desain/kopi/arah-a/dashboard.html", "<p>d</p>");
    put("desain/kopi/arah-a/style.css", "p{}");
    put("desain/post/kanvas.json", JSON.stringify({ kind: "graphic", size: { w: 1080, h: 1080 } }));
    put("desain/post/arah-a/slide-10.html", "x");
    put("desain/post/arah-a/slide-2.html", "x");
    put("desain/_lib/gsap/x.html", "x");
    put("desain/kosong/catatan.txt", "x");
    const list = await listKanvasProjects(ws);
    expect(list.map((p) => p.slug).sort()).toEqual(["kopi", "post"]);
    const kopi = list.find((p) => p.slug === "kopi")!;
    expect(kopi.name).toBe("Kopi Senja");
    expect(kopi.kind).toBe("app");
    expect(kopi.pages.map((p) => p.name)).toEqual(["Dasbor", "index"]);
    expect(kopi.pages[1].boards.map((b) => b.path)).toEqual(["desain/kopi/arah-a/index.html", "desain/kopi/arah-b/index.html"]);
    expect(kopi.pages[1].boards[0].title).toBe("arah-a");
    expect(kopi.pages[1].boards[0].updatedAt).toBeGreaterThan(0);
    const post = list.find((p) => p.slug === "post")!;
    expect(post.kind).toBe("graphic");
    expect(post.pages.map((p) => p.name)).toEqual(["slide-2", "slide-10"]);
    expect(post.pages[0].boards[0]).toMatchObject({ w: 1080, h: 1080 });
  });
});

describe("board previews", () => {
  it("pins vh units to the device height", () => {
    expect(rewriteVh("min-height:100vh;height:50dvh;top:-10svh;x:.5vh")).toBe(
      "min-height:calc(100 * var(--kanvas-vh));height:calc(50 * var(--kanvas-vh));top:calc(-10 * var(--kanvas-vh));x:calc(.5 * var(--kanvas-vh))"
    );
    expect(rewriteVh("#a1vh{color:red} .h-100vh{}")).toBe("#a1vh{color:red} .h-100vh{}");
    expect(rewriteHtmlVh('<style>.h{height:100vh}</style><p style="height:50vh">100vh in text</p>')).toBe(
      '<style>.h{height:calc(100 * var(--kanvas-vh))}</style><p style="height:calc(50 * var(--kanvas-vh))">100vh in text</p>'
    );
  });
});

describe("offline libraries", () => {
  function tar(files: Record<string, string>): Buffer {
    const parts: Buffer[] = [];
    for (const [name, text] of Object.entries(files)) {
      const body = Buffer.from(text);
      const h = Buffer.alloc(512);
      h.write(name, 0);
      h.write(body.length.toString(8).padStart(11, "0"), 124);
      h.write("0", 156);
      parts.push(h, body, Buffer.alloc(Math.ceil(body.length / 512) * 512 - body.length));
    }
    parts.push(Buffer.alloc(1024));
    return Buffer.concat(parts);
  }

  it("reads the wanted files of a tar archive", () => {
    const out = untar(tar({ "package/a.js": "A", "package/b.js": "B".repeat(700) }), new Set(["package/b.js"]));
    expect([...out.keys()]).toEqual(["package/b.js"]);
    expect(out.get("package/b.js")!.length).toBe(700);
  });

  it("refuses a download whose checksum does not match, and copies from the cache when it has the files", async () => {
    const cacheDir = path.join(ws, ".cache");
    const fakeTgz = gzipSync(tar({ "package/dist/gsap.min.js": "x" }));
    expect(integrityOf(fakeTgz)).not.toBe(KANVAS_LIBS.gsap[0].integrity);
    const fetchFn = (async () => new Response(fakeTgz)) as unknown as typeof fetch;
    expect(await ensureKanvasLibs(ws, ["gsap"], { cacheDir, fetchFn })).toEqual({ gsap: false });
    expect(existsSync(path.join(ws, "desain/_lib/gsap/gsap.min.js"))).toBe(false);

    const spec = KANVAS_LIBS.lenis[0];
    for (const to of Object.values(spec.files)) {
      const p = path.join(cacheDir, `lenis@${spec.version}`, to);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, `cached ${to}`);
    }
    const noNet = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await ensureKanvasLibs(ws, ["lenis"], { cacheDir, fetchFn: noNet })).toEqual({ lenis: true });
    expect(readFileSync(path.join(ws, "desain/_lib/lenis/lenis.min.js"), "utf8")).toBe("cached lenis/lenis.min.js");
  });
});

// ---------------------------------------------------------------- over HTTP

async function startServer(stream: StreamChatFn) {
  const store = createRaffiaDb(":memory:");
  const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  disposers.push(() => server.close());
  return { store, base };
}

type Call = { name: string; args: Record<string, unknown> };

function scripted(calls: Call[]) {
  const offered: string[][] = [];
  const systems: string[] = [];
  const outputs: string[] = [];
  let i = 0;
  const stream: StreamChatFn = async function* (messages, tools) {
    offered.push(tools.map((t) => t.function.name));
    systems.push(String((messages[0] as { content: unknown }).content));
    const last = messages[messages.length - 1] as { role: string; content: unknown };
    if (last.role === "tool") outputs.push(String(last.content));
    if (i < calls.length) {
      const c = calls[i++];
      yield { type: "tool_call", name: c.name, args: c.args };
      yield { type: "done", text: "" };
    } else {
      yield { type: "text", text: "Selesai" };
      yield { type: "done", text: "Selesai" };
    }
  };
  return { stream, offered, systems, outputs };
}

describe("Desain mode over HTTP", () => {
  it("adds the design prompt, offers design tools only and keeps writes inside desain/", async () => {
    const m = scripted([
      { name: "write_file", args: { path: "desain/kopi/arah-a/index.html", content: "<h1>Kopi</h1>" } },
      { name: "write_file", args: { path: "index.html", content: "no" } },
      { name: "shell", args: { command: "echo x > y.txt" } },
    ]);
    const { base } = await startServer(m.stream);
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m", accessMode: "danger-full-access", message: "desain landing kopi", design: { kind: "web", tech: "html", libs: [], variants: 1 } }),
    });
    await res.text();
    expect(m.systems[0]).toContain("DESIGN MODE");
    expect(m.offered[0]).toContain("design_check");
    expect(m.offered[0]).not.toContain("shell");
    expect(readFileSync(path.join(ws, "desain/kopi/arah-a/index.html"), "utf8")).toBe("<h1>Kopi</h1>");
    expect(existsSync(path.join(ws, "index.html"))).toBe(false);
    expect(existsSync(path.join(ws, "y.txt"))).toBe(false);
    expect(m.outputs[1]).toMatch(/Mode Desain/);
    expect(m.outputs[2]).toMatch(/Mode Desain/);

    // The project shows up for the canvas
    const projects = (await (await fetch(`${base}/api/kanvas/projects`)).json()) as { slug: string }[];
    expect(projects.map((p) => p.slug)).toEqual(["kopi"]);
  });

  it("Agent mode gets a short Kanvas hint once designs exist, and no design tools", async () => {
    put("desain/kopi/arah-a/index.html", "x");
    const m = scripted([]);
    const { base } = await startServer(m.stream);
    await (await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "m", message: "halo" }) })).text();
    expect(m.systems[0]).toContain("Kanvas designs live in desain/");
    expect(m.systems[0]).not.toContain("DESIGN MODE");
    expect(m.offered[0]).not.toContain("design_check");
  });

  it("serves boards with the size reporter and vh pinned, and plain previews unchanged", async () => {
    put("desain/kopi/arah-a/index.html", "<!doctype html><html><head><style>.hero{min-height:100vh}</style></head><body></body></html>");
    put("desain/kopi/arah-a/style.css", ".a{height:100vh}");
    const { base } = await startServer(scripted([]).stream);
    const { base: prev } = (await (await fetch(`${base}/api/workspace/preview`)).json()) as { base: string };
    const board = await (await fetch(`${base}${prev}~kanvas/desain/kopi/arah-a/index.html?kh=900`)).text();
    expect(board).toContain('postMessage({kanvas:1,type:"size"');
    expect(board).toContain("min-height:calc(100 * var(--kanvas-vh))");
    const css = await (await fetch(`${base}${prev}~kanvas/desain/kopi/arah-a/style.css`)).text();
    expect(css).toBe(".a{height:calc(100 * var(--kanvas-vh))}");
    const plain = await (await fetch(`${base}${prev}desain/kopi/arah-a/index.html`)).text();
    expect(plain).not.toContain("kanvas-vh");
    expect(plain).toContain("min-height:100vh");
    // Outside desain/ the prefix does nothing special
    expect((await fetch(`${base}${prev}~kanvas/../secret.txt`)).status).toBe(404);
  });

  it("PNG export refuses paths that are not boards", async () => {
    const { base } = await startServer(scripted([]).stream);
    const res = await fetch(`${base}/api/kanvas/png?path=${encodeURIComponent("src/index.html")}`);
    expect(res.status).toBe(400);
  });
});
