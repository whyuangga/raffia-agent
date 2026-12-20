/** Review panel helpers (src/review.ts) and the built-in terminal's keys (src/terminalKeys.ts). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DiffHunk } from "@raffia/shared";
import { hunkKey, lineNumbers, reviewMessage } from "../src/review";
import { keyToInput, terminalSnippet } from "../src/terminalKeys";
import { setLangPref } from "../src/i18n";

afterEach(() => setLangPref("id"));

const hunk: DiffHunk = { oldStart: 10, oldLines: 3, newStart: 12, newLines: 3, lines: [" a", "-b", "+B", " c"] };

describe("review helpers", () => {
  beforeEach(() => setLangPref("id"));
  it("line numbers of a hunk on both sides", () => {
    expect(lineNumbers(hunk)).toEqual([
      [10, 12],
      [11, null],
      [null, 13],
      [12, 14],
    ]);
  });

  it("a hunk key changes when the hunk's lines change", () => {
    expect(hunkKey("a.ts", hunk)).toBe(hunkKey("a.ts", { ...hunk }));
    expect(hunkKey("a.ts", hunk)).not.toBe(hunkKey("b.ts", hunk));
    expect(hunkKey("a.ts", hunk)).not.toBe(hunkKey("a.ts", { ...hunk, lines: [" a", "-b", "+BB", " c"] }));
  });

  it("builds the chat message from line comments", () => {
    const msg = reviewMessage([
      { path: "src/a.ts", line: 13, removed: false, code: "  const B = 1;", text: "rename to total" },
      { path: "src/a.ts", line: 11, removed: true, code: "b", text: "keep this line\nit is still used" },
    ]);
    expect(msg).toContain("Tolong tindak lanjuti komentar review ini");
    expect(msg).toContain("1. `src/a.ts` baris 13:\n   > const B = 1;\n   rename to total");
    expect(msg).toContain("2. `src/a.ts` baris lama 11:\n   > b\n   keep this line\n   it is still used");
    setLangPref("en");
    expect(reviewMessage([{ path: "x", line: 1, removed: false, code: "", text: "hi" }])).toBe(
      "Please act on these review comments about the changes in the work folder:\n\n1. `x` line 1:\n   hi"
    );
  });
});

describe("terminal keys", () => {
  it("special keys, Ctrl and Alt combinations", () => {
    expect(keyToInput({ key: "Enter" })).toBe("\r");
    expect(keyToInput({ key: "Backspace" })).toBe("\x7f");
    expect(keyToInput({ key: "ArrowUp" })).toBe("\x1b[A");
    expect(keyToInput({ key: "Tab", shiftKey: true })).toBe("\x1b[Z");
    expect(keyToInput({ key: "c", ctrlKey: true })).toBe("\x03");
    expect(keyToInput({ key: "D", ctrlKey: true })).toBe("\x04");
    expect(keyToInput({ key: "l", ctrlKey: true })).toBe("\x0c");
    expect(keyToInput({ key: "b", altKey: true })).toBe("\x1bb");
  });

  it("leaves plain typing, paste and copy shortcuts to the browser", () => {
    expect(keyToInput({ key: "a" })).toBeNull();
    expect(keyToInput({ key: "v", ctrlKey: true })).toBeNull();
    expect(keyToInput({ key: "C", ctrlKey: true, shiftKey: true })).toBeNull();
    expect(keyToInput({ key: "c", metaKey: true })).toBeNull();
    expect(keyToInput({ key: "Shift" })).toBeNull();
  });

  it("terminal output as a chat code block", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    const s = terminalSnippet(text, 3);
    expect(s).toBe("```\nline 97\nline 98\nline 99\n```");
    expect(terminalSnippet("a ``` b")).not.toContain("a ``` b");
  });
});
