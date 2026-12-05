import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@raffia/shared";
import { fixMessage, lastTurnChangedFiles, outputTail, type CheckDone } from "../src/check";
import { setLangPref } from "../src/i18n";

const edit = { tool: "edit_file", label: "edit", diffs: [{ path: "src/a.ts", kind: "edit", added: 2, removed: 1 }] };
const user = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: "user", content, ...extra });
const reply = (extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: "assistant", content: "Selesai", ...extra });

describe("Cek sekarang: when it is offered", () => {
  it("only when the last turn changed files", () => {
    expect(lastTurnChangedFiles([])).toBe(false);
    expect(lastTurnChangedFiles([user("hai"), reply()])).toBe(false);
    expect(lastTurnChangedFiles([user("ubah"), reply({ activities: [edit] as never })])).toBe(true);
    // files written by the shell count too (result files)
    expect(lastTurnChangedFiles([user("buat"), reply({ files: ["catatan.txt"] })])).toBe(true);
    // an older turn's changes don't count
    expect(lastTurnChangedFiles([user("ubah"), reply({ activities: [edit] as never }), user("terima kasih"), reply()])).toBe(false);
  });

  it("a message slipped in while the agent worked stays part of the turn", () => {
    const msgs = [user("ubah"), reply({ activities: [edit] as never }), user("pakai tab", { steered: true }), reply()];
    expect(lastTurnChangedFiles(msgs)).toBe(true);
  });
});

describe("Cek sekarang: the fix request", () => {
  const failed: CheckDone = { status: "done", command: "npm test", source: "guess", ok: false, exitCode: 1, durationMs: 4200, output: "FAIL src/a.test.ts\nexpected 2, got 3" };

  it("names the command and the exit code and carries the output", () => {
    setLangPref("id");
    const m = fixMessage(failed);
    expect(m).toContain("`npm test`");
    expect(m).toContain("kode keluar 1");
    expect(m).toContain("```\nFAIL src/a.test.ts\nexpected 2, got 3\n```");
  });

  it("says when the tests were stopped for taking too long", () => {
    const m = fixMessage({ ...failed, exitCode: null, timedOut: true, output: "" });
    expect(m).toContain("terlalu lama");
    expect(m).not.toContain("```");
  });

  it("follows the app language", () => {
    setLangPref("en");
    expect(fixMessage(failed)).toContain("failed after the last changes (`npm test`, exit code 1)");
    expect(fixMessage(failed)).toContain("Test output (the end):");
    setLangPref("auto");
  });

  it("uses another fence when the output has one", () => {
    expect(fixMessage({ ...failed, output: "```js\nx\n```" })).toContain("~~~~\n```js");
  });

  it("keeps only the end of a long output, from a line start", () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `baris ${i}`).join("\n");
    const tail = outputTail(lines, 300);
    expect(tail.length).toBeLessThanOrEqual(302);
    expect(tail.startsWith("…\nbaris ")).toBe(true);
    expect(tail.endsWith("baris 1999")).toBe(true);
    expect(outputTail("  pendek \n")).toBe("pendek");
  });
});
