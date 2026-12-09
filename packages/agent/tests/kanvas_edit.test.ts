import { describe, expect, it } from "vitest";
import { BoardUndo, applyBoardEdit, boardElements, parseStyle, sanitizeBoardEdit, tagBoardIds } from "../src/kanvas_edit.js";
import { KANVAS_EDITOR } from "../src/kanvas_editor.js";

const PAGE = `<!doctype html>
<html><head><style>h1{color:red}</style></head>
<body>
  <header data-section="Navbar"><a href="#">Kopi</a></header>
  <section data-section="Hero" style="padding: 40px; background: url(a;b.png)">
    <h1 class="t">Kopi <em>Senja</em></h1>
    <p>Hangat &amp; manis</p>
  </section>
  <footer>Footer</footer>
  <script>console.log(1)</script>
</body></html>`;

const tags = (html: string) => boardElements(html).map((e) => e.el.tagName);

describe("board element numbers", () => {
  it("numbers the source elements of <body> in document order", () => {
    expect(tags(PAGE)).toEqual(["header", "a", "section", "h1", "em", "p", "footer", "script"]);
    const tagged = tagBoardIds(PAGE);
    expect(tagged).toContain('<header data-kv="0" data-section="Navbar">');
    expect(tagged).toContain('<p data-kv="5">');
    expect(tagged).not.toContain('<style data-kv');
    // The same numbers come back when the tagged page is read again (nothing else moved)
    expect(tagBoardIds(PAGE).replace(/ data-kv="\d+"/g, "")).toBe(PAGE);
  });
});

describe("direct edits keep the rest of the file", () => {
  it("retypes text-only elements and refuses mixed ones", () => {
    const out = applyBoardEdit(PAGE, { op: "text", id: 5, tag: "p", text: "Baru <b>\nbaris" });
    expect(out.html).toContain("<p>Baru &lt;b&gt;<br>baris</p>");
    expect(out.html.replace("<p>Baru &lt;b&gt;<br>baris</p>", "<p>Hangat &amp; manis</p>")).toBe(PAGE);
    expect(() => applyBoardEdit(PAGE, { op: "text", id: 3, tag: "h1", text: "x" })).toThrow(/mixed/);
  });

  it("merges inline styles and refuses unsafe values", () => {
    const out = applyBoardEdit(PAGE, { op: "style", id: 2, tag: "section", styles: { color: "#fff", "font-family": '"Playfair Display", serif' } });
    expect(out.html).toContain('style="padding: 40px; background: url(a;b.png); color: #fff; font-family: &quot;Playfair Display&quot;, serif"');
    const added = applyBoardEdit(PAGE, { op: "style", id: 5, tag: "p", styles: { "text-align": "center" } });
    expect(added.html).toContain('<p style="text-align: center">');
    expect(() => applyBoardEdit(PAGE, { op: "style", id: 2, tag: "section", styles: { color: "red;}</style>" } })).toThrow();
    expect(() => applyBoardEdit(PAGE, { op: "style", id: 2, tag: "section", styles: { position: "fixed" } })).toThrow();
    expect(parseStyle("a: 1; b: url(x;y); c: 'q;r'")).toEqual([
      ["a", "1"],
      ["b", "url(x;y)"],
      ["c", "'q;r'"],
    ]);
  });

  it("deletes, duplicates and moves whole lines", () => {
    const del = applyBoardEdit(PAGE, { op: "delete", id: 5, tag: "p" });
    expect(del.html).not.toContain("Hangat");
    expect(del.html.split("\n").length).toBe(PAGE.split("\n").length - 1);
    expect(del.select).toBeNull();

    const dup = applyBoardEdit(PAGE, { op: "duplicate", id: 2, tag: "section" });
    expect(tags(dup.html)).toEqual(["header", "a", "section", "h1", "em", "p", "section", "h1", "em", "p", "footer", "script"]);
    expect(dup.select).toBe(6);

    const up = applyBoardEdit(PAGE, { op: "move", id: 6, tag: "footer", before: 0 });
    expect(up.html.split("\n").slice(2, 5)).toEqual(["<body>", "  <footer>Footer</footer>", '  <header data-section="Navbar"><a href="#">Kopi</a></header>']);
    expect(up.select).toBe(0);
    const down = applyBoardEdit(PAGE, { op: "move", id: 0, tag: "header", after: 6 });
    expect(tags(down.html).slice(0, 7)).toEqual(["section", "h1", "em", "p", "footer", "header", "a"]);
    expect(down.select).toBe(5);
    // Only between siblings
    expect(() => applyBoardEdit(PAGE, { op: "move", id: 5, tag: "p", before: 0 })).toThrow(/siblings/);
  });

  it("sets section heights and adds empty space after a section", () => {
    expect(applyBoardEdit(PAGE, { op: "height", id: 2, tag: "section", mode: "full" }).html).toContain("height: auto; min-height: 100vh");
    expect(applyBoardEdit(PAGE, { op: "height", id: 2, tag: "section", mode: "fixed", px: 500 }).html).toContain("height: 500px; min-height: 0; overflow: hidden");
    const sp = applyBoardEdit(PAGE, { op: "space", after: 6, px: 300, name: "Ruang kosong" });
    expect(sp.html).toContain('  <footer>Footer</footer>\n  <section data-section="Ruang kosong" data-kv-space style="height: 300px"></section>');
    expect(sp.select).toBe(7);
  });

  it("refuses edits when the file changed under the page (numbers no longer match)", () => {
    expect(() => applyBoardEdit(PAGE, { op: "delete", id: 2, tag: "div" })).toThrow(/stale/);
    expect(() => applyBoardEdit(PAGE, { op: "delete", id: 99, tag: "p" })).toThrow(/stale/);
  });
});

describe("edit requests", () => {
  it("keeps only valid edits", () => {
    expect(sanitizeBoardEdit({ op: "text", id: 1, tag: "p", text: "x" })).toEqual({ op: "text", id: 1, tag: "p", text: "x" });
    expect(sanitizeBoardEdit({ op: "style", id: 1, tag: "p", styles: { color: "red", position: "fixed" } })).toEqual({ op: "style", id: 1, tag: "p", styles: { color: "red" } });
    expect(sanitizeBoardEdit({ op: "move", id: 1, tag: "p", before: 2, after: 3 })).toBeNull();
    expect(sanitizeBoardEdit({ op: "delete", id: -1, tag: "p" })).toBeNull();
    expect(sanitizeBoardEdit({ op: "delete", id: 1, tag: "<p>" })).toBeNull();
    expect(sanitizeBoardEdit({ op: "rm", id: 1, tag: "p" })).toBeNull();
    expect(sanitizeBoardEdit({ op: "space", px: 200, name: "x" })).toEqual({ op: "space", px: 200, name: "x" });
  });

  it("remembers earlier versions per board for undo", () => {
    const u = new BoardUndo(2);
    u.push("a", "1", "2");
    u.push("a", "2", "3");
    u.push("a", "3", "4");
    expect(u.size("a", "4")).toBe(2);
    expect(u.pop("a", "4")).toBe("3");
    expect(u.pop("a", "3")).toBe("2");
    expect(u.pop("a", "2")).toBeUndefined();
  });

  it("never undoes over a change made elsewhere (e.g. by the AI)", () => {
    const u = new BoardUndo();
    u.push("a", "v1", "v2");
    // The AI rewrote the file after the hand edit
    expect(u.size("a", "v3-ai")).toBe(0);
    expect(u.pop("a", "v3-ai")).toBe("changed");
    expect(u.size("a", "v3-ai")).toBe(0);
    // A hand edit after an outside change starts a fresh history
    u.push("a", "x1", "x2");
    u.push("a", "y1", "y2");
    expect(u.size("a", "y2")).toBe(1);
    expect(u.pop("a", "y2")).toBe("y1");
  });

  it("does not retype code or raw-text elements", () => {
    const html = "<html><body><p>Hi</p><script>var a = 1;</script><textarea>t</textarea></body></html>";
    expect(() => applyBoardEdit(html, { op: "text", id: 1, tag: "script", text: "x" })).toThrow();
    expect(() => applyBoardEdit(html, { op: "text", id: 2, tag: "textarea", text: "x" })).toThrow();
    expect(applyBoardEdit(html, { op: "text", id: 0, tag: "p", text: "Halo" }).html).toContain("<p>Halo</p>");
  });

  it("ships the in-page editor as one script", () => {
    expect(KANVAS_EDITOR.startsWith("<script>(function")).toBe(true);
    expect(KANVAS_EDITOR.indexOf("</script>")).toBe(KANVAS_EDITOR.length - "</script>".length);
    expect(() => new Function(KANVAS_EDITOR.slice("<script>".length, -"</script>".length))).not.toThrow();
  });
});
