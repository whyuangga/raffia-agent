import { describe, expect, it } from "vitest";
import { counterText, escapeRegExp, findMatches, stepIndex } from "../src/chatSearch";

describe("search in the chat", () => {
  it("ignores upper/lower case and finds parts of words", () => {
    expect(findMatches("Tombol baru, tombol lama", "tomb")).toEqual([
      [0, 4],
      [13, 17],
    ]);
    expect(findMatches("ÉCOLE école", "école")).toEqual([
      [0, 5],
      [6, 11],
    ]);
  });

  it("takes special characters literally", () => {
    expect(escapeRegExp("a.b*(c)")).toBe("a\\.b\\*\\(c\\)");
    expect(findMatches("harga $5 (diskon) atau 5", "$5 (")).toEqual([[6, 10]]);
    expect(findMatches("file.ts dan fileXts", "file.ts")).toEqual([[0, 7]]);
  });

  it("finds nothing for an empty or blank query", () => {
    expect(findMatches("apa saja", "")).toEqual([]);
    expect(findMatches("apa saja", "   ")).toEqual([]);
    expect(findMatches("", "a")).toEqual([]);
  });

  it("goes round both ends", () => {
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(-1, 3, 1)).toBe(0);
    expect(stepIndex(-1, 3, -1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(-1);
  });

  it("shows the counter 1-based", () => {
    expect(counterText(0, 12)).toBe("1/12");
    expect(counterText(-1, 0)).toBe("0/0");
  });
});
