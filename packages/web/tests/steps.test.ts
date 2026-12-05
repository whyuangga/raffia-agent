/** Plain-language tool steps, their summary and "Worked for" (steps.ts). */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolActivity } from "@raffia/shared";

function storage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function load(lang: "id" | "en") {
  storage();
  const i18n = await import("../src/i18n");
  i18n.setLangPref(lang);
  return import("../src/steps");
}

const step = (name: string, args: Record<string, unknown>, status: ToolActivity["status"] = "done"): ToolActivity => ({ name, args, status });

describe("tool steps in plain words", () => {
  it("says what happens now and what was done, with short names", async () => {
    const { stepLabel } = await load("id");
    expect(stepLabel(step("read_file", { path: "docs/laporan.docx" }, "running"))).toBe("Membaca laporan.docx");
    expect(stepLabel(step("read_file", { path: "docs\\laporan.docx" }))).toBe("Dibaca laporan.docx");
    expect(stepLabel(step("edit_file", { path: "src/app.ts" }))).toBe("Diedit app.ts");
    expect(stepLabel(step("move_file", { from: "a/x.txt", to: "b/y.txt" }))).toBe("Dipindahkan x.txt ke y.txt");
    expect(stepLabel(step("web_search", { query: "berita hari ini" }, "running"))).toBe("Mencari di web “berita hari ini”");
    expect(stepLabel(step("web_fetch", { url: "https://www.kompas.com/tren/abc?x=1" }))).toBe("Dibuka kompas.com/tren/abc");
    expect(stepLabel(step("shell", { command: "npm   test" }))).toBe("Dijalankan npm test");
    expect(stepLabel(step("mcp__notion__create_page", { title: "x" }))).toBe("Dipakai notion · create page");
    // unknown tools / missing arguments keep the technical label
    expect(stepLabel(step("memory", { action: "list" }))).toBe("memory(list)");
    expect(stepLabel(step("read_file", {}))).toBe("Read");

    const en = await (async () => {
      vi.resetModules();
      return load("en");
    })();
    expect(en.stepLabel(step("read_file", { path: "a/b.md" }, "running"))).toBe("Reading b.md");
    expect(en.stepLabel(step("write_file", { path: "out.csv" }))).toBe("Wrote out.csv");
    expect(en.stepLabel(step("search_files", { pattern: "TODO" }))).toBe("Searched for “TODO”");
  });

  it("sums up a reply's steps, each file once", async () => {
    const { stepsSummary } = await load("id");
    const acts = [
      step("read_file", { path: "a.md" }),
      step("read_file", { path: "a.md" }),
      step("read_file", { path: "b.md" }),
      step("search_files", { pattern: "x" }),
      step("web_search", { query: "y" }),
      step("edit_file", { path: "a.md" }),
      step("write_file", { path: "a.md" }),
      step("shell", { command: "ls" }),
      step("memory", { action: "list" }),
    ];
    expect(stepsSummary(acts)).toBe("2 file dibaca, 2 pencarian, 1 file diubah, 1 perintah, 1 langkah lain");
    expect(stepsSummary([step("memory", {}), step("list_tasks", {})])).toBe("2 langkah");

    vi.resetModules();
    const en = await load("en");
    expect(en.stepsSummary(acts)).toBe("2 files read, 2 searches, 1 file changed, 1 command, 1 other step");
    expect(en.stepsSummary([step("web_fetch", { url: "https://a.b" })])).toBe("1 web page opened");
  });

  it("formats the work time and only shows it when it means something", async () => {
    const { formatWorked, showWorked } = await load("id");
    expect(formatWorked(400)).toBe("1 dtk");
    expect(formatWorked(45_200)).toBe("45 dtk");
    expect(formatWorked(134_000)).toBe("2 mnt 14 dtk");
    expect(formatWorked(120_000)).toBe("2 mnt");
    expect(formatWorked(3_780_000)).toBe("1 jam 3 mnt");
    expect(showWorked(5_000, 2)).toBe(true);
    expect(showWorked(5_000, 0)).toBe(false); // a quick plain answer
    expect(showWorked(12_000, 0)).toBe(true);
    expect(showWorked(500, 3)).toBe(false);
    expect(showWorked(undefined, 3)).toBe(false);

    vi.resetModules();
    const en = await load("en");
    expect(en.formatWorked(134_000)).toBe("2m 14s");
    expect(en.formatWorked(3_780_000)).toBe("1h 3m");
  });
});
