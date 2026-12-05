/**
 * Completeness checks for the English UI dictionary (src/i18n/en.ts).
 * The TypeScript `TKey` type already rejects t("…") keys that are missing from en.ts; these tests cover what the
 * compiler cannot see: placeholders, plurals, strings that arrive as data (tMaybe), and the runtime behaviour.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { PROVIDER_PRESETS } from "@raffia/shared";
import { en } from "../src/i18n/en";
import { getLang, locale, setLangPref, t, tMaybe } from "../src/i18n";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, "..", "src");
const entries = Object.entries(en) as [string, string][];
const names = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(",");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return f === "i18n" ? [] : sources(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

describe("en.ts dictionary", () => {
  it("has a non-empty English text for every key", () => {
    expect(entries.length).toBeGreaterThan(500);
    expect(entries.filter(([, v]) => !v.trim()).map(([k]) => k)).toEqual([]);
  });

  it("keeps the same placeholders in both languages (every plural form too)", () => {
    const bad: string[] = [];
    for (const [k, v] of entries) {
      const forms = k.includes("{n}") ? v.split("|") : [v]; // "|" is literal text unless a count is passed
      for (const form of forms) if (names(form) !== names(k)) bad.push(`${k} → ${form}`);
    }
    expect(bad).toEqual([]);
  });

  it("writes plurals as exactly two forms (one|other)", () => {
    const bad = entries.filter(([k, v]) => k.includes("{n}") && v.includes("|") && v.split("|").length !== 2);
    expect(bad.map(([k]) => k)).toEqual([]);
  });

  it("covers every key used in the source (including tMaybe and tk)", () => {
    const missing: string[] = [];
    const re = /\b(?:t|tk|tx|tMaybe)\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
    for (const file of sources(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(re)) {
        const lit = m[1];
        const key = lit.startsWith('"') ? JSON.parse(lit) : lit.slice(1, -1).replace(/\\'/g, "'");
        if (!(key in en)) missing.push(`${path.relative(SRC, file)}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("translates data that arrives from @raffia/shared and the agent", () => {
    const hints = PROVIDER_PRESETS.map((p) => p.hint).filter((h): h is string => Boolean(h));
    const ID_WORD = /\b(dan|atau|untuk|dengan|gratis|lokal|tanpa|bawaan|lewat|model|banyak)\b/i;
    expect(hints.filter((h) => ID_WORD.test(h) && !(h in en))).toEqual([]);
    expect(hints.filter((h) => h in en).length).toBeGreaterThan(0);

    // Shell picker labels/hints come from the agent (packages/agent/src/shells.ts)
    const shells = readFileSync(path.join(here, "..", "..", "agent", "src", "shells.ts"), "utf8");
    const shellTexts = [...shells.matchAll(/\b(?:hint|label): "([^"]+)"/g)].map((m) => m[1]).filter((s) => /\s/.test(s));
    const untranslated = shellTexts.filter((s) => !(s in en) && /\b(dari|bawaan|lintas|klasik|paling|sendiri|terbaik|sistem|di)\b/.test(s));
    expect(untranslated).toEqual([]);
  });
});

describe("t() at runtime", () => {
  it("returns Indonesian keys as is and English translations with placeholders and plurals", () => {
    setLangPref("id");
    expect(getLang()).toBe("id");
    expect(t("Simpan")).toBe("Simpan");
    expect(locale()).toBe("id-ID");

    setLangPref("en");
    expect(getLang()).toBe("en");
    expect(t("Simpan")).toBe(en["Simpan"]);
    const plural = entries.find(([k, v]) => k.includes("{n}") && v.includes("|"));
    expect(plural).toBeDefined();
    const [key, value] = plural!;
    const [one, other] = value.split("|");
    expect(t(key as keyof typeof en, { n: 1 })).toBe(one.replace("{n}", "1"));
    expect(t(key as keyof typeof en, { n: 3 })).toBe(other.replace("{n}", "3"));
    expect(tMaybe("teks bebas {x}", { x: 1 })).toBe("teks bebas 1");
    expect(tMaybe("toString")).toBe("toString");
    expect(locale()).toMatch(/^en/);
    setLangPref("id");
  });
});

describe("locale()", () => {
  it("never returns a tag that makes Intl throw (e.g. POSIX-style navigator.language)", () => {
    setLangPref("en");
    for (const nav of ["en-US@posix", "en_US", "en-GB", "en"]) {
      Object.defineProperty(navigator, "language", { value: nav, configurable: true });
      const tag = locale();
      expect(() => new Date(0).toLocaleString(tag)).not.toThrow();
      expect(() => (1234).toLocaleString(tag)).not.toThrow();
      expect(tag).toMatch(/^en/);
    }
    Object.defineProperty(navigator, "language", { value: "en-GB", configurable: true });
    expect(locale()).toBe("en-GB");
    setLangPref("id");
  });
});

describe("English dictionary on demand", () => {
  it("is loaded only when needed: Indonesian text until it arrives, then English", async () => {
    vi.resetModules();
    const i18n = await import("../src/i18n");
    i18n.setLangPref("id");
    expect(i18n.t("Simpan")).toBe("Simpan");
    i18n.setLangPref("en");
    // Switching starts the load; meanwhile the key (Indonesian) shows instead of an empty string
    expect(i18n.t("Simpan")).toBe("Simpan");
    expect(i18n.tMaybe("Simpan")).toBe("Simpan");
    await i18n.i18nReady();
    expect(i18n.t("Simpan")).toBe(en["Simpan"]);
    expect(i18n.tMaybe("Simpan")).toBe(en["Simpan"]);
    i18n.setLangPref("id");
    await expect(i18n.i18nReady()).resolves.toBeUndefined();
    expect(i18n.t("Simpan")).toBe("Simpan");
  });
});
