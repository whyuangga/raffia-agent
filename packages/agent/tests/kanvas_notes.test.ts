// Kanvas stage 6a: sticky notes, Pen strokes and moodboards (storage, checks, the moodboard_view tool, HTTP)
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRaffiaDb } from "../src/db.js";
import type { StreamChatFn } from "../src/llm.js";
import { createServer } from "../src/server.js";
import { resetSettings } from "../src/settings.js";
import { blockedInDesign, listKanvasProjects } from "../src/kanvas.js";
import { addMoodboard, cleanNotes, imageExt, moodboardTool, NOTES_FILE, NotesError, readNotes, saveMoodImage, writeNotes } from "../src/kanvas_notes.js";

let ws: string;
const disposers: (() => void)[] = [];
const savedEnv = { ws: process.env.RAFFIA_WORKSPACE, token: process.env.RAFFIA_AUTH_TOKEN };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

function project(slug: string, html = true) {
  const dir = path.join(ws, "desain", slug);
  mkdirSync(path.join(dir, "arah-a"), { recursive: true });
  writeFileSync(path.join(dir, "kanvas.json"), JSON.stringify({ name: slug, kind: "web", tech: "html", pages: [] }));
  if (html) writeFileSync(path.join(dir, "arah-a", "index.html"), "<!doctype html><title>x</title><h1>Hi</h1>");
  return dir;
}

beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-knotes-"));
  process.env.RAFFIA_WORKSPACE = ws;
  delete process.env.RAFFIA_AUTH_TOKEN;
});
afterEach(() => {
  while (disposers.length) disposers.pop()!();
  resetSettings();
  rmSync(ws, { recursive: true, force: true });
  if (savedEnv.ws === undefined) delete process.env.RAFFIA_WORKSPACE;
  else process.env.RAFFIA_WORKSPACE = savedEnv.ws;
  if (savedEnv.token !== undefined) process.env.RAFFIA_AUTH_TOKEN = savedEnv.token;
});

describe("cleanNotes", () => {
  it("keeps good notes, strokes and items and fixes or drops bad ones", () => {
    const n = cleanNotes(
      {
        pages: {
          "index.html": {
            notes: [{ id: "a1", x: 10.26, y: -5, w: 5, h: 99999, text: "x".repeat(5000), color: "red" }],
            strokes: [{ id: "s1", points: [0, 0, 10, 10, 20], color: "javascript:x", width: 999 }, { points: [1, 2] }],
          },
          "../etc.html": { notes: [{ text: "no" }] },
          "empty.html": { notes: [], strokes: [] },
        },
        moodboards: [
          {
            id: "m1",
            name: "  Kopi   pagi ",
            sheet: {
              notes: [],
              strokes: [],
              items: [
                { kind: "image", src: "desain/kopi/moodboard/a.png", x: 1, y: 2, w: 100, h: 50 },
                { kind: "image", src: "desain/lain/moodboard/a.png" },
                { kind: "image", src: "desain/kopi/moodboard/../../x.png" },
                { kind: "color", color: "#ABCDEF" },
                { kind: "color", color: "red" },
                { kind: "text", text: "Hangat" },
                { kind: "video" },
              ],
            },
          },
          { id: "m1", name: "dup" },
        ],
      },
      "kopi"
    );
    expect(Object.keys(n.pages)).toEqual(["index.html"]);
    const note = n.pages["index.html"]!.notes[0]!;
    expect(note).toMatchObject({ id: "a1", x: 10.3, y: -5, w: 80, h: 2000, color: "yellow" });
    expect(note.text.length).toBe(2000);
    expect(n.pages["index.html"]!.strokes).toEqual([{ id: "s1", points: [0, 0, 10, 10], color: "#e5484d", width: 40 }]);
    expect(n.moodboards).toHaveLength(1);
    const mb = n.moodboards[0]!;
    expect(mb.name).toBe("Kopi pagi");
    expect(mb.sheet.items!.map((i) => i.kind)).toEqual(["image", "color", "color", "text"]);
    expect(mb.sheet.items![1]!.color).toBe("#abcdef");
    expect(mb.sheet.items![2]!.color).toBe("#888888");
  });

  it("knows picture types by their bytes", () => {
    expect(imageExt(PNG)).toBe("png");
    expect(imageExt(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe("jpg");
    expect(imageExt(Buffer.from("GIF89a......"))).toBe("gif");
    expect(imageExt(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(imageExt(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
  });
});

describe("notes storage", () => {
  it("saves in the project's dot folder, which the AI cannot write", async () => {
    project("kopi");
    expect(await readNotes(ws, "kopi")).toEqual({ pages: {}, moodboards: [] });
    await writeNotes(ws, "kopi", { pages: { "index.html": { notes: [{ id: "n1", x: 1, y: 2, w: 200, h: 150, text: "Lebih hangat", color: "pink" }], strokes: [] } }, moodboards: [] });
    const file = path.join(ws, "desain", "kopi", NOTES_FILE);
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).pages["index.html"].notes[0].text).toBe("Lebih hangat");
    expect((await readNotes(ws, "kopi")).pages["index.html"]!.notes[0]!.color).toBe("pink");
    // Design mode keeps the AI out of it
    expect(await blockedInDesign("write_file", { path: `desain/kopi/${NOTES_FILE}` }, ws)).not.toBeNull();
    // A broken file reads as empty
    writeFileSync(file, "{nope");
    expect(await readNotes(ws, "kopi")).toEqual({ pages: {}, moodboards: [] });
  });

  it("refuses unknown projects, the library folder and path tricks", async () => {
    project("kopi");
    for (const bad of ["nope", "_lib", "../kopi", "kopi/arah-a", ""]) {
      await expect(readNotes(ws, bad)).rejects.toBeInstanceOf(NotesError);
    }
  });

  it("makes moodboards (also in a new project) and lists them with the projects", async () => {
    project("kopi");
    const a = await addMoodboard(ws, { project: "kopi", name: "Suasana", lang: "id" });
    expect(a.slug).toBe("kopi");
    const b = await addMoodboard(ws, { projectName: "Toko Bunga", name: "", lang: "en" });
    expect(b.slug).toBe("toko-bunga");
    const list = await listKanvasProjects(ws);
    const kopi = list.find((p) => p.slug === "kopi")!;
    expect(kopi.moodboards).toEqual([{ id: a.id, name: "Suasana" }]);
    // A project with only a moodboard (no boards yet) is still listed
    const toko = list.find((p) => p.slug === "toko-bunga")!;
    expect(toko.pages).toEqual([]);
    expect(toko.name).toBe("Toko Bunga");
    expect(toko.moodboards).toEqual([{ id: b.id, name: "Moodboard 1" }]);
    // Projects without notes stay without the field
    project("polos");
    expect((await listKanvasProjects(ws)).find((p) => p.slug === "polos")!.moodboards).toBeUndefined();
  });

  it("saves moodboard pictures in moodboard/ with safe names", async () => {
    project("kopi");
    const src = await saveMoodImage(ws, "kopi", PNG, "Foto Saya!.PNG");
    expect(src).toBe("desain/kopi/moodboard/foto-saya.png");
    expect(await saveMoodImage(ws, "kopi", PNG, "Foto Saya!.PNG")).toBe("desain/kopi/moodboard/foto-saya-2.png");
    await expect(saveMoodImage(ws, "kopi", Buffer.from("<svg/>"), "x.svg")).rejects.toMatchObject({ code: "image" });
    // Pictures do not become boards
    expect((await listKanvasProjects(ws)).find((p) => p.slug === "kopi")!.pages).toHaveLength(1);
  });
});

describe("moodboard_view", () => {
  it("describes the moodboard and attaches pictures for vision models", async () => {
    project("kopi");
    const src = await saveMoodImage(ws, "kopi", PNG, "biji.png");
    const { id } = await addMoodboard(ws, { project: "kopi", name: "Suasana" });
    const notes = await readNotes(ws, "kopi");
    notes.moodboards[0]!.sheet = {
      notes: [{ id: "n1", x: 0, y: 300, w: 200, h: 150, text: "Nuansa pagi, tenang", color: "yellow" }],
      strokes: [{ id: "s1", points: [0, 0, 5, 5], color: "#e5484d", width: 3 }],
      items: [
        { id: "i1", kind: "image", src, x: 0, y: 0, w: 200, h: 200, text: "biji kopi" },
        { id: "i2", kind: "color", color: "#6b3e26", x: 220, y: 0, w: 100, h: 120 },
        { id: "i3", kind: "text", text: "Hangat & lembut", x: 0, y: 220, w: 300, h: 50 },
      ],
    };
    await writeNotes(ws, "kopi", notes);
    const r = await moodboardTool({ project: "desain/kopi" }, ws, true, "en");
    expect(r.output).toContain('Moodboard "Suasana" (project kopi)');
    expect(r.output).toContain(`1. ${src} — biji kopi`);
    expect(r.output).toContain("#6b3e26");
    expect(r.output).toContain('"Hangat & lembut"');
    expect(r.output).toContain("- Nuansa pagi, tenang");
    expect(r.output).toContain("1 pen strokes");
    expect(r.images).toHaveLength(1);
    expect(r.images![0]!.mimeType).toBe("image/png");
    // A model without vision gets the names only
    const plain = await moodboardTool({ project: "kopi", name: "suasana" }, ws, false, "en");
    expect(plain.images).toBeUndefined();
    expect(plain.output).toContain("cannot see images");
    expect(id).toBeTruthy();
    expect((await moodboardTool({ project: "kopi", name: "lain" }, ws, true, "en")).output).toContain("Available: Suasana");
    expect((await moodboardTool({ project: "nope" }, ws, true, "id")).output).toContain("Proyek tidak ditemukan");
  });
});

async function startServer() {
  const store = createRaffiaDb(":memory:");
  const stream: StreamChatFn = async function* () {
    yield { type: "done", text: "" };
  };
  const server: Server = createServer({ store, streamFn: stream, plugins: null, mcp: null, scheduler: null }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  disposers.push(() => server.close());
  return base;
}

describe("stage 6a over HTTP", () => {
  it("reads and writes notes, makes moodboards and saves pictures", async () => {
    project("kopi");
    const base = await startServer();
    const H = { "Content-Type": "application/json", "Accept-Language": "en" };
    const empty = await fetch(`${base}/api/kanvas/notes?project=kopi`);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ pages: {}, moodboards: [] });
    const put = await fetch(`${base}/api/kanvas/notes?project=kopi`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ pages: { "index.html": { notes: [{ id: "n1", x: 0, y: 0, w: 200, h: 150, text: "hai", color: "blue" }], strokes: [] } }, moodboards: [] }),
    });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { pages: Record<string, unknown> }).pages["index.html"]).toBeTruthy();
    const nope = await fetch(`${base}/api/kanvas/notes?project=nope`, { headers: H });
    expect(nope.status).toBe(404);
    expect(((await nope.json()) as { error: string }).error).toBe("Kanvas project not found.");

    const mb = await fetch(`${base}/api/kanvas/moodboard`, { method: "POST", headers: H, body: JSON.stringify({ projectName: "Baru", name: "Ide" }) });
    expect(mb.status).toBe(200);
    const { slug } = (await mb.json()) as { slug: string; id: string };
    expect(slug).toBe("baru");

    const up = await fetch(`${base}/api/kanvas/moodboard/image?project=baru&name=ref.png`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: PNG });
    expect(up.status).toBe(200);
    expect(((await up.json()) as { src: string }).src).toBe("desain/baru/moodboard/ref.png");
    const bad = await fetch(`${base}/api/kanvas/moodboard/image?project=baru`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "Accept-Language": "en" }, body: "<svg/>" });
    expect(bad.status).toBe(400);
  });
});
