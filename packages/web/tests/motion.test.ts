/**
 * Animation level (src/motion.ts) and the guarantee that "Minimal" is exactly the original UI:
 * every animated rule in motion.css must be scoped to :root[data-motion="full"].
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));

function setup({ stored, reduce }: { stored?: string; reduce?: boolean } = {}) {
  const store = new Map<string, string>(stored ? [["raffia.motion", stored]] : []);
  const html = { dataset: {} as Record<string, string> };
  const mq = { matches: Boolean(reduce), addEventListener: vi.fn() };
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  vi.stubGlobal("document", { documentElement: html });
  vi.stubGlobal("window", { matchMedia: () => mq });
  return { store, html, mq };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("motion preference", () => {
  it("defaults to full and marks <html data-motion>", async () => {
    const { html } = setup();
    const m = await import("../src/motion");
    expect(m.getMotionPref()).toBe("full");
    expect(m.motionEnabled()).toBe(true);
    expect(html.dataset.motion).toBe("full");
  });

  it("switches to minimal, persists it, and restores it on the next start", async () => {
    const { html, store } = setup();
    const m = await import("../src/motion");
    m.setMotionPref("minimal");
    expect(html.dataset.motion).toBe("minimal");
    expect(store.get("raffia.motion")).toBe("minimal");
    expect(m.motionEnabled()).toBe(false);

    vi.resetModules();
    const again = setup({ stored: "minimal" });
    const m2 = await import("../src/motion");
    expect(m2.getMotionPref()).toBe("minimal");
    expect(again.html.dataset.motion).toBe("minimal");
  });

  it("the OS 'reduce motion' setting always forces minimal", async () => {
    const { html } = setup({ reduce: true });
    const m = await import("../src/motion");
    expect(m.getMotionPref()).toBe("full");
    expect(m.osReducesMotion()).toBe(true);
    expect(m.effectiveMotion()).toBe("minimal");
    expect(html.dataset.motion).toBe("minimal");
  });
});

/** Split a selector list on top-level commas (not the ones inside :not(…) / :is(…)). */
function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

describe("motion.css", () => {
  const css = readFileSync(path.join(here, "..", "src", "motion.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  // Elements that only exist in full mode (or are inert placeholders) may carry base styles.
  const BASE_OK = new Set([
    ":root",
    ".working-mark",
    ".working-halo",
    ".voice-wave",
    ".voice-wave i",
    ".voice-status.listening",
    ".voice-wave.idle i",
  ]);

  it("only animates under :root[data-motion=\"full\"] (Minimal = the original UI)", () => {
    const offenders: string[] = [];
    // Rules: "<selectors> { <body> }" without nested braces (keyframe steps are skipped below)
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = m[1]!.trim();
      if (/^(from|to|[\d.%,\s]+)$/.test(selectors)) continue; // keyframe step
      for (const sel of splitSelectors(selectors)) {
        if (sel.startsWith(':root[data-motion="full"]') || BASE_OK.has(sel)) continue;
        offenders.push(sel);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("is loaded after the base styles", () => {
    const main = readFileSync(path.join(here, "..", "src", "main.tsx"), "utf8");
    expect(main.indexOf('import "./motion.css"')).toBeGreaterThan(main.indexOf('import "./styles.css"'));
  });
});

describe("scramble text (Home title)", () => {
  const seq = () => {
    let i = 0;
    return () => ((i++ * 7) % 10) / 10;
  };

  it("starts hidden/scrambled, ends exactly on the real text, never scrambles spaces", async () => {
    setup();
    const { scrambleFrame, SCRAMBLE_GLYPHS } = await import("../src/motion");
    const text = "What should we do?";

    const first = scrambleFrame(text, 0, seq());
    expect(first).toHaveLength(text.length);
    expect(first.filter((c) => c.ch !== " ").every((c) => c.state !== "done")).toBe(true);

    const mid = scrambleFrame(text, 0.5, seq());
    expect(mid.some((c) => c.state === "done")).toBe(true);
    expect(mid.some((c) => c.state === "scramble")).toBe(true);
    for (const c of mid) {
      if (c.ch === " ") expect(c).toEqual({ ch: " ", glyph: " ", state: "done" });
      if (c.state === "scramble") expect(SCRAMBLE_GLYPHS).toContain(c.glyph);
      if (c.state === "scramble") expect(c.glyph).toMatch(/^[\u16A0-\u16F8]$/u); // runic, covered by Noto Sans Runic
      expect(c.ch).toBe(text[mid.indexOf(c)]);
    }

    const end = scrambleFrame(text, 1, seq());
    expect(end.every((c) => c.state === "done")).toBe(true);
    expect(end.map((c) => c.glyph).join("")).toBe(text);
  });

  it("locks letters left to right", async () => {
    setup();
    const { scrambleFrame } = await import("../src/motion");
    const text = "abcdefgh";
    let prevDone = 0;
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const cells = scrambleFrame(text, p, seq());
      const done = cells.findIndex((c) => c.state !== "done");
      const count = done === -1 ? cells.length : done;
      expect(cells.slice(count).every((c) => c.state !== "done")).toBe(true);
      expect(count).toBeGreaterThanOrEqual(prevDone);
      prevDone = count;
    }
    expect(prevDone).toBe(text.length);
  });
});
