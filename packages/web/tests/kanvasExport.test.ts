import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXPORT_DEFAULTS, exportAllows, exportFileName, isMotionFormat, loadExportPrefs, pngName, recordFps, RECORD_WIDTH, saveExportPrefs } from "../src/kanvas";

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

  it("GIF and MP4 are recordings without sharpness, see-through or frames", () => {
    for (const f of ["gif", "mp4"] as const) {
      expect(isMotionFormat(f)).toBe(true);
      expect(exportAllows(f)).toEqual({ scale: false, transparent: false, frame: false });
    }
    expect(isMotionFormat("png")).toBe(false);
    expect(recordFps("gif")).toBe(15);
    expect(recordFps("mp4")).toBe(30);
    expect(RECORD_WIDTH).toEqual({ s: 480, m: 720, l: 1080 });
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
    saveExportPrefs({ ...EXPORT_DEFAULTS, format: "jpg", scale: 3, frame: "laptop" });
    expect(loadExportPrefs()).toEqual({ ...EXPORT_DEFAULTS, format: "jpg", scale: 3, frame: "laptop" });
    const rec = { ...EXPORT_DEFAULTS, format: "mp4", seconds: 10, speed: 0.5, size: "l", scroll: true } as const;
    saveExportPrefs(rec);
    expect(loadExportPrefs()).toEqual(rec);
  });

  it("older saved choices get the recording defaults", () => {
    store["raffia.kanvas.export"] = JSON.stringify({ format: "pdf", scale: 1, transparent: false, frame: "none" });
    expect(loadExportPrefs()).toEqual({ ...EXPORT_DEFAULTS, format: "pdf", scale: 1 });
  });

  it("ignores broken or unknown values", () => {
    store["raffia.kanvas.export"] = JSON.stringify({ format: "webm", scale: 9, transparent: "yes", frame: "tv", seconds: 60, speed: 4, size: "xl", scroll: "yes" });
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
