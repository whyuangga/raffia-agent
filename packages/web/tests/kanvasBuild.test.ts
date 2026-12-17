import { describe, expect, it } from "vitest";
import type { KanvasProject } from "@raffia/shared";
import { buildBoards, buildDir, validBuildDir } from "../src/kanvas";

const project: KanvasProject = {
  slug: "kopi",
  name: "Kopi",
  kind: "web",
  tech: "html",
  pages: [
    {
      name: "Beranda",
      boards: [
        { path: "desain/kopi/arah-a/index.html", title: "arah-a" },
        { path: "desain/kopi/arah-b/index.html", title: "arah-b" },
      ],
    },
    {
      name: "Menu",
      boards: [
        { path: "desain/kopi/arah-a/menu.html", title: "arah-a" },
        { path: "desain/kopi/menu.html", title: "" },
      ],
    },
    { name: "Kontak", boards: [{ path: "desain/kopi/arah-b/kontak.html", title: "arah-b" }] },
    { name: "Kosong", boards: [] },
  ],
} as unknown as KanvasProject;

describe("Jadikan website: board per page", () => {
  it("takes ⭐ Utama first, then the direction of the picked board, then the first board", () => {
    expect(buildBoards(project, "desain/kopi/arah-b/index.html")).toEqual([
      "desain/kopi/arah-b/index.html",
      "desain/kopi/menu.html",
      "desain/kopi/arah-b/kontak.html",
    ]);
  });

  it("without a picked board uses the first board; empty pages are skipped", () => {
    expect(buildBoards(project, null)).toEqual(["desain/kopi/arah-a/index.html", "desain/kopi/menu.html", "desain/kopi/arah-b/kontak.html"]);
  });
});

describe("Jadikan website: folder", () => {
  it("suggests website/<slug> or aplikasi/<slug>", () => {
    expect(buildDir("kopi", "site")).toBe("website/kopi");
    expect(buildDir("kopi", "app")).toBe("aplikasi/kopi");
  });

  it("accepts normal folders inside the work folder", () => {
    for (const d of ["website/kopi", "./hasil", "situs saya/v2/", "a/b/c/d", "web\\kopi"]) expect(validBuildDir(d)).toBe(true);
  });

  it("refuses desain/, dot folders, going up, too deep and empty names", () => {
    for (const d of ["", "  ", "desain/kopi", "Desain", "../luar", "web/../x", ".git", "web/.cache", "a/b/c/d/e", "node_modules/x", "web/k<o>pi"])
      expect(validBuildDir(d)).toBe(false);
  });
});
