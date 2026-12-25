import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { listKanvasProjects } from "../src/kanvas.js";
import { applyBoardEdit, sanitizeBoardEdit } from "../src/kanvas_edit.js";
import { withProjectStyle } from "../src/kanvas_motion.js";
import { createFrame } from "../src/kanvas_parts.js";
import {
  NotesError,
  addMoodboard,
  applyProjectStyle,
  captureWebsiteReference,
  extractReferenceFromHtml,
  moodboardTool,
  readProjectStyle,
} from "../src/kanvas_notes.js";

// Minimal valid 1x1 PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

let ws: string;
beforeEach(() => {
  ws = mkdtempSync(path.join(os.tmpdir(), "raffia-kpolish-"));
});
afterEach(() => {
  rmSync(ws, { recursive: true, force: true });
});

describe("Project-wide style (Gaya Proyek)", () => {
  it("applies colours, Google Fonts, and corner radius across all boards and resets cleanly", async () => {
    const arahA = path.join(ws, "desain", "kopi-kita", "arah-a");
    const arahB = path.join(ws, "desain", "kopi-kita", "arah-b");
    mkdirSync(arahA, { recursive: true });
    mkdirSync(arahB, { recursive: true });
    const sample = "<!doctype html>\n<html>\n<head>\n  <title>Kopi</title>\n</head>\n<body><h1>Halo</h1><button>Pesan</button></body>\n</html>";
    writeFileSync(path.join(arahA, "index.html"), sample);
    writeFileSync(path.join(arahA, "menu.html"), sample);
    writeFileSync(path.join(arahB, "index.html"), sample);

    const res = await applyProjectStyle(ws, "kopi-kita", {
      primary: "#b4692e",
      accent: "#2a6f97",
      bg: "#faf7f2",
      text: "#1f1d1a",
      headingFont: "Playfair Display",
      bodyFont: "Plus Jakarta Sans",
      radius: "12px",
    });
    expect(res.updatedBoards).toBe(3);
    expect(await readProjectStyle(ws, "kopi-kita")).toMatchObject({
      primary: "#b4692e",
      headingFont: "Playfair Display",
      radius: "12px",
    });

    for (const file of [path.join(arahA, "index.html"), path.join(arahA, "menu.html"), path.join(arahB, "index.html")]) {
      const html = readFileSync(file, "utf8");
      expect(html).toContain("data-kv-project-style");
      expect(html).toContain("data-kv-project-fonts");
      expect(html).toContain("Playfair%20Display");
      expect(html).toContain("--primary: #b4692e;");
      expect(html).toContain("border-radius: 12px !important;");
    }

    const listed = await listKanvasProjects(ws);
    expect(listed[0]?.style?.headingFont).toBe("Playfair Display");

    // Newly drawn page inside the project automatically inherits Gaya Proyek
    const newPage = await createFrame(ws, {
      project: "kopi-kita",
      target: "page",
      dir: "arah-a",
      name: "Kontak",
      w: 1440,
      h: 900,
      lang: "id",
    });
    const newPageHtml = readFileSync(path.join(ws, newPage.path), "utf8");
    expect(newPageHtml).toContain("data-kv-project-style");
    expect(newPageHtml).toContain("--primary: #b4692e;");

    // Reset removes injected blocks cleanly
    const reset = await applyProjectStyle(ws, "kopi-kita", {});
    expect(reset.style).toEqual({});
    expect(readFileSync(path.join(arahA, "index.html"), "utf8")).toBe(sample);
    expect(readFileSync(path.join(ws, newPage.path), "utf8")).not.toContain("data-kv-project-style");
    expect(withProjectStyle(sample, {})).toBe(sample);
  });
});

describe("Website URL reference in Moodboard", () => {
  it("extracts title, OG preview image, palette colours, and fonts into moodboard & moodboard_view", async () => {
    const created = await addMoodboard(ws, { projectName: "Toko Baru", name: "Inspirasi" });
    const mockFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u === "https://example-design.com/") {
        return new Response(
          [
            "<!doctype html><html><head>",
            "<title>Studio Senja — Digital Craft</title>",
            '<meta name="theme-color" content="#e05a47">',
            '<meta property="og:image" content="/og-cover.png">',
            '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&display=swap">',
            '<link rel="stylesheet" href="/site.css">',
            "</head><body><h1>Studio Senja</h1></body></html>",
          ].join(""),
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      if (u === "https://example-design.com/site.css") {
        return new Response(
          "body { background: #141413; color: #f5f2eb; font-family: 'DM Sans', sans-serif; } .cta { background: #e05a47; color: #3a86ff; }",
          { status: 200, headers: { "content-type": "text/css" } }
        );
      }
      if (u === "https://example-design.com/og-cover.png") {
        return new Response(TINY_PNG, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("not found", { status: 404 });
    };

    const captured = await captureWebsiteReference(
      ws,
      { project: created.slug, moodboardId: created.id, url: "example-design.com", lang: "id" },
      { fetchImpl: mockFetch, skipBrowser: true }
    );
    expect(captured.host).toBe("example-design.com");
    expect(captured.title).toBe("Studio Senja — Digital Craft");
    expect(captured.colors).toContain("#e05a47");
    expect(captured.fonts).toEqual(expect.arrayContaining(["Space Grotesk", "DM Sans"]));
    expect(captured.image).toMatch(/^desain\/toko-baru\/moodboard\//);

    // AI moodboard_view sees the picture, palette swatches, and reference note
    const view = await moodboardTool({ project: created.slug, name: "Inspirasi" }, ws, true, "id");
    expect(view.output).toContain("Studio Senja");
    expect(view.output).toContain("#e05a47");
    expect(view.output).toContain("Space Grotesk");
    expect(view.images?.length).toBe(1);
  });

  it("blocks private/localhost URLs and redirects to private hosts (SSRF protection)", async () => {
    const created = await addMoodboard(ws, { projectName: "Aman", name: "Ref" });
    await expect(
      captureWebsiteReference(ws, { project: created.slug, moodboardId: created.id, url: "http://127.0.0.1:8080" }, { skipBrowser: true })
    ).rejects.toMatchObject({ code: "blocked" } satisfies Partial<NotesError>);
    await expect(
      captureWebsiteReference(ws, { project: created.slug, moodboardId: created.id, url: "http://192.168.1.10/" }, { skipBrowser: true })
    ).rejects.toMatchObject({ code: "blocked" } satisfies Partial<NotesError>);

    const redirectToLocal: typeof fetch = async () =>
      new Response(null, { status: 302, headers: { location: "http://localhost:3000/secret" } });
    await expect(
      captureWebsiteReference(
        ws,
        { project: created.slug, moodboardId: created.id, url: "https://public-site.example.com" },
        { fetchImpl: redirectToLocal, skipBrowser: true }
      )
    ).rejects.toMatchObject({ code: "blocked" } satisfies Partial<NotesError>);

    // DNS rebinding / wildcard DNS resolving to loopback or IPv4-mapped IPv6 loopback is blocked before fetch
    await expect(
      captureWebsiteReference(
        ws,
        { project: created.slug, moodboardId: created.id, url: "https://rebind.example.com" },
        {
          fetchImpl: async () => new Response("<html><title>leak</title></html>", { status: 200 }),
          lookupImpl: async () => [{ address: "::ffff:127.0.0.1" }],
          skipBrowser: true,
        }
      )
    ).rejects.toMatchObject({ code: "blocked" } satisfies Partial<NotesError>);

    expect(extractReferenceFromHtml("<title>X</title>", "h1 { color: #ff5500; font-family: 'Fraunces', serif; }")).toMatchObject({
      title: "X",
      colors: ["#ff5500"],
      fonts: ["Fraunces"],
    });
  });
});

describe("Kanvas board spacing & reorder", () => {
  it("allows padding, margin, gap, display inline styles and reorders any sibling element", () => {
    const html = [
      "<!doctype html><html><body>",
      "  <section data-section='hero'>",
      "    <h1>Judul</h1>",
      "    <p>Subjudul</p>",
      "    <button>Mulai</button>",
      "  </section>",
      "</body></html>",
    ].join("\n");

    const spaced = applyBoardEdit(html, {
      op: "style",
      id: 0,
      tag: "section",
      styles: { padding: "48px", margin: "16px", gap: "24px" },
    });
    expect(spaced.html).toContain('style="padding: 48px; margin: 16px; gap: 24px"');

    // Move <button> (id 3: section=0, h1=1, p=2, button=3) up before <p>
    const edit = sanitizeBoardEdit({ op: "reorder", id: 3, tag: "button", dir: -1 });
    expect(edit).toEqual({ op: "reorder", id: 3, tag: "button", dir: -1 });
    const reordered = applyBoardEdit(html, edit!);
    expect(reordered.html.indexOf("<button>Mulai</button>")).toBeLessThan(reordered.html.indexOf("<p>Subjudul</p>"));
    expect(reordered.select).toBe(2);
  });
});
