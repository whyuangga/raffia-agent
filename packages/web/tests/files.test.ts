/** Result files in the right panel (src/files.ts): what kind of view, which file opens first, the auto-open setting. */
import { afterEach, describe, expect, it, vi } from "vitest";

function storage(initial: [string, string][] = []) {
  const store = new Map<string, string>(initial);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("result files", () => {
  it("knows how to show a file", async () => {
    storage();
    const { fileKind } = await import("../src/files");
    expect(fileKind("site/index.HTML")).toBe("html");
    expect(fileKind("notes.md")).toBe("markdown");
    expect(fileKind("a/b/pic.webp")).toBe("image");
    expect(fileKind("laporan.xlsx")).toBe("office");
    expect(fileKind("surat.docx")).toBe("office");
    expect(fileKind("doc.pdf")).toBe("pdf");
    expect(fileKind("app.py")).toBe("text");
    expect(fileKind("Makefile")).toBe("text");
    expect(fileKind("archive.zip")).toBe("other");
  });

  it("opens the main result first: a web page (index.html first), then documents, pictures, code", async () => {
    storage();
    const { pickResultFile } = await import("../src/files");
    expect(pickResultFile(["src/app.js", "site/about.html", "site/index.html", "style.css"])).toBe("site/index.html");
    expect(pickResultFile(["build.py", "laporan.xlsx", "chart.png"])).toBe("laporan.xlsx");
    expect(pickResultFile(["main.ts", "logo.png"])).toBe("logo.png");
    // Among equals the newest (first) wins
    expect(pickResultFile(["b.ts", "a.ts"])).toBe("b.ts");
    expect(pickResultFile(["data.zip"])).toBe("data.zip");
    expect(pickResultFile([])).toBeNull();
  });

  it("never starts programs or scripts from the panel", async () => {
    storage();
    const { canOpenExternally } = await import("../src/files");
    expect(canOpenExternally("laporan.xlsx")).toBe(true);
    expect(canOpenExternally("index.html")).toBe(true);
    for (const f of ["setup.exe", "run.bat", "x.ps1", "a.sh", "main.py", "app.js", "x.lnk", "Raffia.AppImage", "site.url", "help.chm", "x.msc"]) expect(canOpenExternally(f)).toBe(false);
  });

  it("auto-open is on by default, can be turned off and is remembered", async () => {
    const store = storage();
    let files = await import("../src/files");
    expect(files.autoOpenEnabled()).toBe(true);
    files.setAutoOpen(false);
    expect(store.get("raffia.autoOpen")).toBe("off");
    vi.resetModules();
    files = await import("../src/files");
    expect(files.autoOpenEnabled()).toBe(false);
    files.setAutoOpen(true);
    expect(store.has("raffia.autoOpen")).toBe(false);
  });
});

describe("download folder setting (Settings → Browser)", () => {
  it("accepts full paths only, so a typo is caught before saving", async () => {
    const { looksLikeFolder } = await import("../src/files");
    for (const ok of ["~", "~/Unduhan", "/home/u/dl", "D:\\Unduhan", "c:/data", "\\\\nas\\share", '"D:\\Data Saya"']) expect(looksLikeFolder(ok)).toBe(true);
    for (const bad of ["", "  ", "Unduhan", "./dl", "D:", "D:Unduhan", "~user"]) expect(looksLikeFolder(bad)).toBe(false);
  });
});
