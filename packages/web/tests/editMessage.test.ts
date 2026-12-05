import { describe, expect, it } from "vitest";
import { joinEdited, needsStoredCopy, splitForEdit } from "../src/editMessage";

describe("editing a sent message", () => {
  it("edits only the typed part and sends attached files along unchanged", () => {
    const stored = "ringkas file ini\n\n--- File: a.txt ---\nisi a\n\n--- File: b.md ---\n# b";
    const parts = splitForEdit(stored);
    expect(parts.text).toBe("ringkas file ini");
    expect(parts.files).toBe("\n\n--- File: a.txt ---\nisi a\n\n--- File: b.md ---\n# b");
    expect(joinEdited("  ringkas singkat saja ", parts.files)).toBe("ringkas singkat saja\n\n--- File: a.txt ---\nisi a\n\n--- File: b.md ---\n# b");
  });

  it("a message without files is edited whole", () => {
    expect(splitForEdit("halo\n\nbaris dua")).toEqual({ text: "halo\n\nbaris dua", files: "" });
    expect(joinEdited("halo lagi", "")).toBe("halo lagi");
  });

  it("nothing to send when the text is emptied and there are no files; files alone still go", () => {
    expect(joinEdited("   ", "")).toBeNull();
    expect(joinEdited("", "\n\n--- File: a.txt ---\nx")).toBe("\n\n--- File: a.txt ---\nx");
  });

  it("knows when the chat only shows the short form of a message with attachments", () => {
    expect(needsStoredCopy("ringkas\n\n📎 a.txt, b.md")).toBe(true);
    expect(needsStoredCopy("biasa saja")).toBe(false);
  });
});
