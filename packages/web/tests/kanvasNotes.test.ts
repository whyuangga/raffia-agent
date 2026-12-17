// Kanvas stage 6a helpers: Pen lines, notes and moodboards on the canvas
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardUnder, fitPicture, sheetBounds, sheetKey, simplifyStroke, strokeBox, strokePath, emptySheet } from "../src/kanvas";
import { loadKanvasState, saveKanvasState } from "../src/kanvas";

afterEach(() => vi.unstubAllGlobals());

describe("Pen lines", () => {
  it("drops points that are too close and keeps both ends", () => {
    const pts = [0, 0, 0.5, 0, 1, 0, 5, 0, 5.2, 0, 10, 0, 10.3, 0.1];
    expect(simplifyStroke(pts, 3)).toEqual([0, 0, 5, 0, 10, 0, 10.3, 0.1]);
    expect(simplifyStroke([1.234, 2.345], 3)).toEqual([1.2, 2.3]);
  });

  it("measures a line and turns it into an SVG path", () => {
    expect(strokeBox([10, 20, 30, 5, -4, 8])).toEqual({ x: -4, y: 5, w: 34, h: 15 });
    expect(strokeBox([])).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(strokePath([0, 0, 10, 10, 20, 0])).toBe("M0 0Q10 10 15 5L20 0");
    expect(strokePath([3, 4])).toBe("M3 4h0.1");
  });

  it("finds the board a circled spot sits on most", () => {
    const boxes = [
      { x: 0, w: 1440, h: 3000 },
      { x: 1560, w: 1440, h: 2000 },
    ];
    expect(boardUnder(boxes, { x: 100, y: 100, w: 50, h: 50 })).toBe(0);
    expect(boardUnder(boxes, { x: 1400, y: 100, w: 400, h: 50 })).toBe(1);
    expect(boardUnder(boxes, { x: 100, y: 3500, w: 50, h: 50 })).toBe(-1);
    expect(boardUnder([], { x: 0, y: 0, w: 5, h: 5 })).toBe(-1);
  });
});

describe("notes and moodboards", () => {
  it("keys a page's notes by its file name", () => {
    expect(sheetKey({ boards: [{ path: "desain/kopi/arah-a/menu.html" }] })).toBe("menu.html");
    expect(sheetKey({ boards: [] })).toBeNull();
    expect(sheetKey(null)).toBeNull();
  });

  it("sizes pictures by their own shape", () => {
    expect(fitPicture(1600, 800, 320)).toEqual({ w: 320, h: 160 });
    expect(fitPicture(100, 200, 320)).toEqual({ w: 100, h: 200 });
    expect(fitPicture(0, 0, 200)).toEqual({ w: 200, h: 200 });
  });

  it("measures what a moodboard holds for Fit", () => {
    expect(sheetBounds(emptySheet(true))).toEqual({ x: 0, y: 0, w: 1200, h: 800 });
    const s = { ...emptySheet(true), notes: [{ id: "n", x: -100, y: 50, w: 200, h: 150, text: "", color: "yellow" as const }], items: [{ id: "i", kind: "image" as const, x: 400, y: 0, w: 300, h: 600 }] };
    expect(sheetBounds(s)).toEqual({ x: -100, y: 0, w: 800, h: 600 });
  });

  it("remembers the open moodboard per chat", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    saveKanvasState("chat-m", { open: true, project: "kopi", mood: "abc" });
    expect(loadKanvasState("chat-m").mood).toBe("abc");
    saveKanvasState("chat-m", { mood: "" });
    expect(loadKanvasState("chat-m").mood).toBeUndefined();
  });
});
