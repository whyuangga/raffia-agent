// Kanvas stage 6b: existing projects (file names from the picker, plain-language problems)
import { describe, expect, it } from "vitest";
import { devProblemText, srcParts } from "../src/components/KanvasDev";

describe("existing projects", () => {
  it("shortens where a clicked part is written", () => {
    expect(srcParts("src/App.tsx:12:5", "web-lama")).toEqual({ file: "src/App.tsx", line: 12 });
    expect(srcParts("/home/a/ws/apps/toko/app/page.tsx:3:9", "apps/toko")).toEqual({ file: "app/page.tsx", line: 3 });
    expect(srcParts("C:\\ws\\toko\\src\\Hero.jsx:40:1", "toko")).toEqual({ file: "src/Hero.jsx", line: 40 });
    expect(srcParts("nonsense", ".")).toBeNull();
  });

  it("explains every problem in plain words", () => {
    const all = (["node", "install", "deps", "env", "port", "timeout", "crash", undefined] as const).map(devProblemText);
    expect(new Set(all).size).toBe(7); // crash and unknown share the same words
    expect(devProblemText("env")).toContain(".env");
    expect(devProblemText("node")).toContain("nodejs.org");
  });
});
