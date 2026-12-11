import { describe, expect, it } from "vitest";
import {
  DEFAULT_DESIGN,
  cssColorHex,
  dropIndex,
  firstFont,
  fontValue,
  moveFor,
  partLabel,
  sectionAt,
  designSummary,
  isAllAuto,
  kindLabel,
  designRequest,
  fitRect,
  layoutRow,
  loadDesign,
  nextMode,
  pickProject,
  pngName,
  presetOf,
  projectOfPath,
  zoomAt,
  zoomStep,
} from "../src/kanvas";
import type { KanvasProject } from "@raffia/shared";

describe("chat-box modes", () => {
  it("Shift+Tab cycles Agent → Rencana → Desain → Agent", () => {
    expect(nextMode("agent")).toBe("plan");
    expect(nextMode("plan")).toBe("design");
    expect(nextMode("design")).toBe("agent");
  });
});

describe("Desain settings", () => {
  it("falls back to defaults for broken or old values", () => {
    expect(loadDesign(null)).toEqual({ kind: "auto", tech: "auto", libs: "auto", variants: 3 });
    expect(loadDesign("{oops")).toEqual({ kind: "auto", tech: "auto", libs: "auto", variants: 3 });
    expect(loadDesign(JSON.stringify({ kind: "graphic", tech: "react", libs: ["gsap", "x", "gsap"], variants: 1, size: { w: 99999, h: 5 } }))).toEqual({
      kind: "graphic",
      tech: "react",
      libs: ["gsap"],
      variants: 1,
      size: { w: 8000, h: 16 },
    });
  });

  it("sends the size only for graphics, with the preset name", () => {
    expect(designRequest({ kind: "web", tech: "html", libs: [], variants: 3, size: { w: 1080, h: 1080 } })).toEqual({ kind: "web", tech: "html", libs: [], variants: 3 });
    // No size chosen: the AI picks one
    expect(designRequest({ kind: "graphic", tech: "html", libs: [], variants: 3 }).size).toBeUndefined();
    const g = designRequest({ kind: "graphic", tech: "html", libs: [], variants: 3, size: { w: 1080, h: 1080 } });
    expect(g.size).toMatchObject({ w: 1080, h: 1080 });
    expect(g.size?.label).toBeTruthy();
    expect(designRequest({ kind: "graphic", tech: "html", libs: [], variants: 3, size: { w: 777, h: 333 } }).size).toEqual({ w: 777, h: 333 });
    expect(presetOf({ w: 1080, h: 1920 })).toBe("story");
    expect(presetOf({ w: 1, h: 2 })).toBe("free");
    expect(presetOf(undefined)).toBe("auto");
  });

  it("starts on Otomatis and sums up manual choices on the Desain button", () => {
    expect(isAllAuto(DEFAULT_DESIGN)).toBe(true);
    expect(designSummary(DEFAULT_DESIGN)).toBe(kindLabel("auto"));
    expect(designSummary({ ...DEFAULT_DESIGN, kind: "web", tech: "react" })).toBe(`${kindLabel("web")} · React`);
    expect(designSummary({ kind: "graphic", tech: "auto", libs: ["gsap"], variants: 1, size: { w: 1080, h: 1920 } })).toContain("GSAP");
    expect(designSummary({ ...DEFAULT_DESIGN, libs: [] })).not.toBe(kindLabel("auto"));
  });
});

describe("boards", () => {
  it("lays boards out in a row with a gap", () => {
    expect(layoutRow([1440, 1440, 390], 100)).toEqual([0, 1540, 3080]);
  });

  it("knows which project a changed file belongs to", () => {
    expect(projectOfPath("desain/kopi/arah-a/index.html")).toBe("kopi");
    expect(projectOfPath("desain\\kopi\\kanvas.json")).toBe("kopi");
    expect(projectOfPath("desain/_lib/gsap/gsap.min.js")).toBeNull();
    expect(projectOfPath("desain/x.html")).toBeNull();
    expect(projectOfPath("src/app.ts")).toBeNull();
  });

  it("names PNG downloads after the board and section", () => {
    expect(pngName("desain/kopi/arah-a/index.html")).toBe("kopi-arah-a-index.png");
    expect(pngName("desain/kopi/arah-b/index.html", "Hero Utama")).toBe("kopi-arah-b-index-hero-utama.png");
  });

  it("keeps the saved project, else the newest", () => {
    const p = (slug: string) => ({ slug, name: slug, kind: "web", tech: "html", pages: [], updatedAt: 0 }) as KanvasProject;
    expect(pickProject([p("a"), p("b")], "b")?.slug).toBe("b");
    expect(pickProject([p("a"), p("b")], "gone")?.slug).toBe("a");
    expect(pickProject([], "a")).toBeNull();
  });
});

describe("camera", () => {
  it("zooms around the pointer", () => {
    const c = zoomAt({ x: 0, y: 0, z: 1 }, 2, 100, 50);
    expect(c).toEqual({ x: -100, y: -50, z: 2 });
    // the world point under the pointer stays put
    expect((100 - c.x) / c.z).toBe(100);
  });

  it("fits a rectangle without zooming in past 100%", () => {
    const c = fitRect({ x: 0, y: 0, w: 3000, h: 900 }, 1000, 600, 50);
    expect(c.z).toBeCloseTo(0.3);
    expect(fitRect({ x: 0, y: 0, w: 100, h: 100 }, 1000, 600).z).toBe(1);
  });

  it("steps the zoom buttons", () => {
    expect(zoomStep(1, 1)).toBe(1.25);
    expect(zoomStep(1, -1)).toBe(0.75);
    expect(zoomStep(0.3, 1)).toBe(0.33);
  });
});

describe("direct edits", () => {
  it("reads page colours and fonts for the edit panel", () => {
    expect(cssColorHex("rgb(12, 34, 56)")).toBe("#0c2238");
    expect(cssColorHex("rgba(255, 255, 255, 0.5)")).toBe("#ffffff");
    expect(cssColorHex("rgba(0, 0, 0, 0)")).toBeNull();
    expect(cssColorHex("color(srgb 1 0 0)")).toBeNull();
    expect(firstFont('"Playfair Display", Georgia, serif')).toBe("Playfair Display");
    expect(fontValue("Playfair Display", "Inter, sans-serif")).toBe('"Playfair Display", serif');
    expect(fontValue("Inter", "Georgia, serif")).toBe("Inter, serif");
    expect(fontValue("monospace", "x")).toBe("monospace");
  });

  it("describes the picked part for the AI", () => {
    expect(partLabel({ tag: "h1", cls: "hero title big extra", text: "Kopi yang hangat" })).toBe('<h1 class="hero title big"> "Kopi yang hangat"');
    expect(partLabel({ tag: "img", cls: "", text: "" })).toBe("<img>");
    expect(partLabel({ tag: "p", cls: "", text: "x".repeat(80) }, 10)).toBe(`<p> "${"x".repeat(9)}…"`);
  });

  it("works out where a dragged section lands", () => {
    const secs = [
      { top: 0, height: 100, kv: 1 },
      { top: 100, height: 300, kv: 5 },
      { top: 400, height: 200, kv: 9 },
    ];
    expect(sectionAt(secs, 150)).toBe(1);
    expect(sectionAt(secs, 700)).toBe(-1);
    // Hero (index 1) dragged above the navbar / below the footer / barely moved
    expect(dropIndex(secs, 1, 20)).toBe(0);
    expect(moveFor(secs, 1, 0)).toEqual({ before: 1 });
    expect(dropIndex(secs, 1, 560)).toBe(3);
    expect(moveFor(secs, 1, 3)).toEqual({ after: 9 });
    expect(moveFor(secs, 1, dropIndex(secs, 1, 260))).toBeNull();
  });
});

describe("stage 3a: Tambah, Bingkai, Rapikan untuk HP", () => {
  it("knows the parts and labels them", async () => {
    const k = await import("../src/kanvas");
    expect(k.FREE_PARTS.map((p) => p.kind)).toEqual(["text", "heading", "button", "image", "box", "circle", "card"]);
    expect(k.isFreePart("card")).toBe(true);
    expect(k.isFreePart("navbar")).toBe(false);
    expect(k.isBlockPart("navbar")).toBe(true);
    expect(k.addLabel("testimonials")).toBe("Testimonials");
    expect(k.addLabel("upload")).toBe("Upload picture…");
  });

  it("keeps only short theme strings from a board", async () => {
    const { dropTheme } = await import("../src/kanvas");
    expect(dropTheme({ font: "Inter", fg: 3, accent: "x".repeat(300), radius: "8px", evil: "y" })).toEqual({ font: "Inter", radius: "8px" });
    expect(dropTheme(null)).toEqual({});
  });

  it("turns a drawn box into a frame size (and snaps to presets)", async () => {
    const { drawnSize, snapToPreset } = await import("../src/kanvas");
    expect(drawnSize({ x: 0, y: 0 }, { x: 10, y: 10 }, 0.5)).toBeNull();
    expect(drawnSize({ x: 500, y: 300 }, { x: -580.4, y: 1400 }, 0.5)).toEqual({ w: 1080, h: 1100 });
    expect(snapToPreset({ w: 1070, h: 1090 })).toEqual({ w: 1080, h: 1080, id: "ig-square" });
    expect(snapToPreset({ w: 700, h: 300 })).toEqual({ w: 700, h: 300, id: "free" });
  });

  it("finds directions, pages and files", async () => {
    const { directionsOf, pageOf, boardFile } = await import("../src/kanvas");
    const pr = {
      slug: "kopi",
      name: "Kopi",
      kind: "web",
      tech: "html",
      updatedAt: 0,
      pages: [
        { name: "index", boards: [{ path: "desain/kopi/arah-b/index.html", title: "arah-b" }, { path: "desain/kopi/arah-a/index.html", title: "arah-a" }] },
        { name: "harga", boards: [{ path: "desain/kopi/arah-a/harga.html", title: "arah-a" }] },
      ],
    } as const;
    expect(directionsOf(pr as never)).toEqual(["arah-a", "arah-b"]);
    expect(pageOf(pr as never, "desain/kopi/arah-a/harga.html")).toBe(1);
    expect(pageOf(pr as never, "desain/kopi/x.html")).toBe(-1);
    expect(boardFile("desain/kopi/arah-a/harga.html")).toBe("harga.html");
  });

  it("asks the AI to tidy one board for phones without touching the PC look", async () => {
    const { tidyPrompt } = await import("../src/kanvas");
    const text = tidyPrompt("@desain/kopi/arah-a/index.html");
    expect(text.startsWith("@desain/kopi/arah-a/index.html ")).toBe(true);
    expect(text).toMatch(/390 px/);
    expect(text).toMatch(/data-kv-free/);
  });
});

describe("Kanvas stage 3b helpers", () => {
  it("checks a board's look message", async () => {
    const { readLook } = await import("../src/kanvas");
    const look = readLook({ colors: ["#D08A4A", "#d08a4a", "red", "#2f5d50", 5], sections: ["#1f1611", null, "x"], body: "#ffffff", flow: { mode: "gradient", a: "#111111", b: "nope" } });
    expect(look).toEqual({ colors: ["#d08a4a", "#2f5d50"], sections: ["#1f1611", null, null], body: "#ffffff", flow: { mode: "gradient", a: "#111111", b: null } });
    expect(readLook({}).flow).toBeNull();
  });

  it("starts the continuous background from the board", async () => {
    const { flowDefaults } = await import("../src/kanvas");
    expect(flowDefaults(null)).toEqual({ a: "#ffffff", b: "#ffffff" });
    expect(flowDefaults({ colors: ["#ff0000"], sections: [null, "#111111", null, "#222222"], body: "#ffffff", flow: null })).toEqual({ a: "#111111", b: "#222222" });
    expect(flowDefaults({ colors: ["#ff0000"], sections: [null], body: "#fafafa", flow: null })).toEqual({ a: "#fafafa", b: "#ff0000" });
    expect(flowDefaults({ colors: [], sections: [], body: null, flow: { mode: "solid", a: "#123456", b: null } })).toEqual({ a: "#123456", b: "#123456" });
    expect(flowDefaults({ colors: [], sections: ["#1a120d", "#2a1c14", "#f5ebe0", "#1a120d"], body: null, flow: null })).toEqual({ a: "#1a120d", b: "#f5ebe0" });
  });

  it("names every preset and knows them", async () => {
    const { ANIM_PRESETS, SCROLL_PRESETS, animLabel, scrollLabel, isAnimPreset, isScrollPreset } = await import("../src/kanvas");
    const none = animLabel("");
    for (const v of ANIM_PRESETS) expect(animLabel(v)).not.toBe(none);
    for (const v of SCROLL_PRESETS) expect(scrollLabel(v)).not.toBe(scrollLabel(""));
    expect(isAnimPreset("rise")).toBe(true);
    expect(isAnimPreset("pin")).toBe(false);
    expect(isScrollPreset("pin")).toBe(true);
    expect(isScrollPreset("<x>")).toBe(false);
  });
});
