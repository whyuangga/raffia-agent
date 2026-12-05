/** Settings → General → Performance (desktop app): start-up time and memory as text. */
import { afterEach, describe, expect, it } from "vitest";
import { perfRows } from "../src/desktop";
import { setLangPref } from "../src/i18n";

const perf = { openMs: 2381, serverMs: 912, memoryMb: 1322, parts: { app: 80, window: 160, server: 60, other: 22 } };

afterEach(() => setLangPref("id"));

describe("performance card", () => {
  it("shows the start-up time with the server part, the memory and its breakdown (both languages)", () => {
    setLangPref("id");
    expect(perfRows(perf)).toEqual({
      open: "2,4 dtk (server siap 0,9 dtk)",
      memory: "1.322 MB",
      parts: "Aplikasi 80 · Jendela 160 · Server 60 · Lainnya 22 MB",
    });
    setLangPref("en");
    expect(perfRows(perf).open).toBe("2.4 s (server ready in 0.9 s)");
    expect(perfRows(perf).parts).toBe("App 80 · Window 160 · Server 60 · Other 22 MB");
  });

  it("still opening, or no server mark (development run)", () => {
    setLangPref("id");
    expect(perfRows({ ...perf, openMs: null }).open).toBe("Masih membuka…");
    expect(perfRows({ ...perf, serverMs: null }).open).toBe("2,4 dtk");
  });
});
