import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXPORT_DEFAULTS, exportAllows, exportFileName, loadExportPrefs, pngName, saveExportPrefs } from "../src/kanvas";

describe("Kanvas download names", () => {
  it("joins project, direction, file and the extra part", () => {
    expect(exportFileName("desain/kopi/arah-a/index.html", "jpg")).toBe("kopi-arah-a-index.jpg");
    expect(exportFileName("desain/kopi/arah-a/index.html", "pdf", "Hero Utama")).toBe("kopi-arah-a-index-hero-utama.pdf");
    expect(exportFileName("desain/kopi/index.html", "zip", "semua")).toBe("kopi-index-semua.zip");
  });

  it("keeps the old PNG names", () => {
    expect(pngName("desain/kopi/arah-a/index.html")).toBe("kopi-arah-a-index.png");
    expect(pngName("desain/kopi/arah-a/index.html", "footer")).toBe("kopi-arah-a-index-footer.png");
  });
});

describe("what each format allows", () => {
  it("only pictures get sharpness and frames; JPG and PDF are never see-through", () => {
    expect(exportAllows("png")).toEqual({ scale: true, transparent: true, frame: true });
    expect(exportAllows("jpg")).toEqual({ scale: true, transparent: false, frame: true });
    expect(exportAllows("pdf")).toEqual({ scale: false, transparent: false, frame: false });
    expect(exportAllows("svg")).toEqual({ scale: false, transparent: true, frame: false });
  });
});

describe("remembered download choices", () => {
  let store: Record<string, string>;
  beforeEach(() => {
    store = {};
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => void (store[k] = v),
      removeItem: (k: string) => void delete store[k],
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("starts from the defaults", () => {
    expect(loadExportPrefs()).toEqual(EXPORT_DEFAULTS);
  });

  it("saves and loads the choices", () => {
    saveExportPrefs({ format: "jpg", scale: 3, transparent: false, frame: "laptop" });
    expect(loadExportPrefs()).toEqual({ format: "jpg", scale: 3, transparent: false, frame: "laptop" });
  });

  it("ignores broken or unknown values", () => {
    store["raffia.kanvas.export"] = JSON.stringify({ format: "gif", scale: 9, transparent: "yes", frame: "tv" });
    expect(loadExportPrefs()).toEqual(EXPORT_DEFAULTS);
    store["raffia.kanvas.export"] = "{not json";
    expect(loadExportPrefs()).toEqual(EXPORT_DEFAULTS);
  });

  it("works when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(loadExportPrefs()).toEqual(EXPORT_DEFAULTS);
    expect(() => saveExportPrefs(EXPORT_DEFAULTS)).not.toThrow();
  });
});
