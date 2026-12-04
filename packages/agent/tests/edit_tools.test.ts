import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile, symlink, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeDiff, diffLines, formatHunks, hunksToTexts, type FileDiff } from "@raffia/shared";
import { applyEdit, parseEdits, stripFence } from "../src/edit_tools.js";
import { runTool, type ToolContext } from "../src/tools.js";
import { resetSettings, updateSettings } from "../src/settings.js";
import { createRaffiaDb } from "../src/db.js";
import { diffContent, describeTool } from "../src/acp/bridge.js";

describe("line diff", () => {
  it("builds unified hunks with line numbers and counts", () => {
    const a = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join("\n") + "\n";
    const b = a.replace("l5\n", "L5\n").replace("l18\n", "l18\nnew\n");
    const d = computeDiff(a, b);
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.hunks).toHaveLength(2);
    expect(d.hunks[0]).toMatchObject({ oldStart: 2, oldLines: 7, newStart: 2, newLines: 7 });
    expect(d.hunks[0].lines).toEqual([" l2", " l3", " l4", "-l5", "+L5", " l6", " l7", " l8"]);
    expect(d.hunks[1].lines).toContain("+new");
    expect(formatHunks(d.hunks)).toMatch(/^@@ -2,7 \+2,7 @@\n l2/);
  });

  it("handles new files, deleted content and identical texts", () => {
    expect(computeDiff("", "a\nb\n")).toMatchObject({ added: 2, removed: 0, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2 }] });
    expect(computeDiff("a\nb\n", "")).toMatchObject({ added: 0, removed: 2 });
    expect(computeDiff("same\n", "same\n").hunks).toEqual([]);
  });

  it("finds a minimal diff and falls back for huge rewrites", () => {
    const ops = diffLines(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"]);
    expect(ops.map((o) => o.t + o.s)).toEqual([" a", "-b", "+x", " c", " d", "+e"]);
    const big1 = Array.from({ length: 3000 }, (_, i) => `old ${i}`);
    const big2 = Array.from({ length: 3000 }, (_, i) => `new ${i}`);
    const t0 = Date.now();
    const r = computeDiff(big1.join("\n"), big2.join("\n"));
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(r.added).toBe(3000);
    expect(r.removed).toBe(3000);
    expect(r.truncated).toBe(true);
  });

  it("random line diffs always rebuild both sides", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    for (let round = 0; round < 300; round++) {
      const a = Array.from({ length: rnd(40) }, () => "abcde"[rnd(5)]);
      const b = a.filter(() => rnd(4) > 0).flatMap((l) => (rnd(5) === 0 ? [l, "xyz"[rnd(3)]] : [l]));
      const ops = diffLines(a, b);
      expect(ops.filter((o) => o.t !== "+").map((o) => o.s)).toEqual(a);
      expect(ops.filter((o) => o.t !== "-").map((o) => o.s)).toEqual(b);
      const d = computeDiff(a.join("\n"), b.join("\n"), { context: 0 });
      expect(d.added).toBe(ops.filter((o) => o.t === "+").length);
      // hunk line numbers point at the right lines
      for (const h of d.hunks) {
        let o = h.oldStart;
        let n = h.newStart;
        for (const l of h.lines) {
          if (l[0] === "-") expect(a[o++ - 1]).toBe(l.slice(1));
          else if (l[0] === "+") expect(b[n++ - 1]).toBe(l.slice(1));
        }
      }
    }
  });

  it("rebuilds old/new excerpts from hunks", () => {
    const d = computeDiff("a\nb\nc\n", "a\nB\nc\n");
    expect(hunksToTexts(d.hunks)).toEqual({ oldText: "a\nb\nc", newText: "a\nB\nc" });
  });
});

describe("edit matching", () => {
  it("replaces a unique exact match and refuses ambiguous ones", () => {
    expect(applyEdit("const a = 1;\nconst b = 2;\n", { old_text: "b = 2", new_text: "b = 3" }, "\n").text).toBe("const a = 1;\nconst b = 3;\n");
    expect(() => applyEdit("x\nx\n", { old_text: "x", new_text: "y" }, "\n")).toThrow(/2 kali \(baris 1, 2\)/);
    expect(applyEdit("x\nx\n", { old_text: "x", new_text: "y", replace_all: true }, "\n")).toMatchObject({ text: "y\ny\n", count: 2 });
  });

  it("does not treat $ in new_text as a replacement pattern", () => {
    expect(applyEdit("price = 1\n", { old_text: "1", new_text: "$& $1 $$" }, "\n").text).toBe("price = $& $1 $$\n");
  });

  it("matches LF edits against CRLF files", () => {
    const r = applyEdit("a\r\nb\r\nc\r\n", { old_text: "a\nb", new_text: "a\nB\nb2" }, "\r\n");
    expect(r.text).toBe("a\r\nB\r\nb2\r\nc\r\n");
    expect(r.fuzzy).toBe(false);
  });

  it("falls back to whitespace-tolerant line matching and re-indents", () => {
    const file = "function f() {\n    if (x) {\n        return 1;\n    }\n}\n";
    const r = applyEdit(file, { old_text: "if (x) {\n    return 1;\n}", new_text: "if (x) {\n    return 2;\n}" }, "\n");
    expect(r.fuzzy).toBe(true);
    expect(r.text).toBe("function f() {\n    if (x) {\n        return 2;\n    }\n}\n");
    const del = applyEdit("a\n  b\n  c\nd\n", { old_text: "b\nc\n", new_text: "" }, "\n");
    expect(del).toMatchObject({ text: "a\nd\n", fuzzy: true });
    const quotes = applyEdit("say(\u201chi\u201d);\n", { old_text: 'say("hi");', new_text: 'say("bye");' }, "\n");
    expect(quotes.text).toBe('say("bye");\n');
  });

  it("explains where the text almost matched", () => {
    expect(() => applyEdit("a\nb\nc\n", { old_text: "b\nzzz", new_text: "q" }, "\n")).toThrow(/baris 2/);
    expect(() => applyEdit("a\n", { old_text: "nothing", new_text: "q" }, "\n", "en")).toThrow(/not found/);
    expect(() => applyEdit("a\n", { old_text: "a", new_text: "a" }, "\n")).toThrow(/sama persis/);
  });

  it("parses edits from arrays, JSON strings and single pairs", () => {
    expect(parseEdits({ edits: [{ old_text: "a", new_text: "b" }] })).toEqual([{ old_text: "a", new_text: "b", replace_all: false }]);
    expect(parseEdits({ edits: '[{"old_text":"a","new_text":"b","replace_all":true}]' })[0].replace_all).toBe(true);
    expect(parseEdits({ old_text: "a", new_text: "" })).toEqual([{ old_text: "a", new_text: "", replace_all: false }]);
    expect(parseEdits({ edits: [{ old_string: "a", new_string: "b" }] })[0].new_text).toBe("b");
    expect(() => parseEdits({})).toThrow();
  });

  it("unwraps a whole-file markdown fence except in markdown files", () => {
    expect(stripFence("```ts\nconst a = 1;\n```\n", "a.ts")).toBe("const a = 1;\n");
    expect(stripFence("```ts\nx\n```", "README.md")).toBe("```ts\nx\n```");
    expect(stripFence("plain\n", "a.ts")).toBe("plain\n");
  });
});

describe("edit tools", () => {
  let ws = "";
  let outside = "";
  const ctx = (extra: Partial<ToolContext> = {}): ToolContext => ({ workspaceDir: ws, mode: "workspace-write", ...extra });

  beforeEach(async () => {
    resetSettings();
    ws = await mkdtemp(path.join(os.tmpdir(), "raffia-edit-"));
    // "Outside" must not be in the temp dir (temp is allowed in Workspace mode): use a folder under home
    outside = await mkdtemp(path.join(os.homedir(), ".raffia-edit-out-"));
    await writeFile(path.join(ws, "a.txt"), "one\ntwo\nthree\n", "utf8");
  });

  afterEach(async () => {
    resetSettings();
    await rm(ws, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("write_file creates nested files and returns a create diff", async () => {
    const r = await runTool("write_file", { path: "src/deep/new.ts", content: "export const x = 1;\n" }, ctx());
    expect(await readFile(path.join(ws, "src/deep/new.ts"), "utf8")).toBe("export const x = 1;\n");
    expect(r.diffs?.[0]).toMatchObject({ path: "src/deep/new.ts", kind: "create", added: 1, removed: 0, oldText: null });
    expect(r.output).toBe("Membuat src/deep/new.ts (+1 −0)"); // the content is not echoed back to the model
    const same = await runTool("write_file", { path: "src/deep/new.ts", content: "export const x = 1;\n" }, ctx());
    expect(same.output).toContain("Tidak ada perubahan");
    expect(same.diffs).toBeUndefined();
  });

  it("write_file keeps the BOM and CRLF line endings of an existing file", async () => {
    await writeFile(path.join(ws, "win.txt"), "\uFEFFa\r\nb\r\n", "utf8");
    const r = await runTool("write_file", { path: "win.txt", content: "a\nc\n" }, ctx());
    expect(await readFile(path.join(ws, "win.txt"), "utf8")).toBe("\uFEFFa\r\nc\r\n");
    expect(r.diffs?.[0]).toMatchObject({ kind: "edit", added: 1, removed: 1 });
  });

  it("edit_file applies several edits at once and is atomic", async () => {
    const r = await runTool(
      "edit_file",
      { path: "a.txt", edits: [{ old_text: "one", new_text: "ONE" }, { old_text: "three\n", new_text: "three\nfour\n" }] },
      ctx({ lang: "en" })
    );
    expect(await readFile(path.join(ws, "a.txt"), "utf8")).toBe("ONE\ntwo\nthree\nfour\n");
    expect(r.output).toMatch(/^Edited a\.txt \(\+2 −1, 2 replacements\)/);
    expect(r.output).toContain("```diff");
    expect(r.diffs?.[0].hunks.length).toBe(1);

    const bad = await runTool(
      "edit_file",
      { path: "a.txt", edits: [{ old_text: "ONE", new_text: "1" }, { old_text: "missing", new_text: "x" }] },
      ctx()
    );
    expect(bad.output).toMatch(/Edit #2 gagal \(tidak ada yang ditulis\)/);
    expect(await readFile(path.join(ws, "a.txt"), "utf8")).toBe("ONE\ntwo\nthree\nfour\n");
  });

  it("edit_file explains missing files and refuses binary files", async () => {
    expect((await runTool("edit_file", { path: "nope.txt", edits: [{ old_text: "a", new_text: "b" }] }, ctx())).output).toMatch(/write_file/);
    const created = await runTool("edit_file", { path: "fresh.txt", edits: [{ old_text: "", new_text: "hi\n" }] }, ctx());
    expect(created.diffs?.[0].kind).toBe("create");
    await writeFile(path.join(ws, "b.bin"), Buffer.from([0, 1, 2]));
    expect((await runTool("edit_file", { path: "b.bin", edits: [{ old_text: "a", new_text: "b" }] }, ctx())).output).toMatch(/biner/);
  });

  it("move_file and delete_file", async () => {
    const moved = await runTool("move_file", { from: "a.txt", to: "docs/b.txt" }, ctx());
    expect(existsSync(path.join(ws, "a.txt"))).toBe(false);
    expect(await readFile(path.join(ws, "docs/b.txt"), "utf8")).toBe("one\ntwo\nthree\n");
    expect(moved.diffs?.[0]).toMatchObject({ kind: "move", path: "a.txt", newPath: "docs/b.txt" });

    await writeFile(path.join(ws, "c.txt"), "c\n");
    const clash = await runTool("move_file", { from: "c.txt", to: "docs/b.txt" }, ctx());
    expect(clash.output).toMatch(/overwrite: true/);
    const over = await runTool("move_file", { from: "c.txt", to: "docs/b.txt", overwrite: true }, ctx());
    expect(over.diffs?.[0].removed).toBe(3);
    expect(await readFile(path.join(ws, "docs/b.txt"), "utf8")).toBe("c\n");

    const del = await runTool("delete_file", { path: "docs/b.txt" }, ctx());
    expect(existsSync(path.join(ws, "docs/b.txt"))).toBe(false);
    expect(del.diffs?.[0]).toMatchObject({ kind: "delete", removed: 1 });
    await writeFile(path.join(ws, "docs/keep.txt"), "k");
    expect((await runTool("delete_file", { path: "docs" }, ctx())).output).toMatch(/tidak kosong/);
    expect((await runTool("delete_file", { path: "." }, ctx())).output).toMatch(/tidak boleh dihapus/);
  });

  it("read-only mode asks first (with the diff) and writes nothing when refused", async () => {
    const noChannel = await runTool("edit_file", { path: "a.txt", edits: [{ old_text: "two", new_text: "2" }] }, ctx({ mode: "read-only" }));
    expect(noChannel.output).toMatch(/ditolak oleh mode Read-only/);
    expect(await readFile(path.join(ws, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");

    const asked: { tool: string; reason?: string; diffs?: FileDiff[] }[] = [];
    const deny = await runTool(
      "edit_file",
      { path: "a.txt", edits: [{ old_text: "two", new_text: "2" }] },
      ctx({
        mode: "read-only",
        confirm: async (tool, _a, _args, reason, extra) => {
          asked.push({ tool, reason, diffs: extra?.diffs });
          return false;
        },
      })
    );
    expect(deny.output).toMatch(/ditolak pengguna/);
    expect(asked[0].tool).toBe("edit_file");
    expect(asked[0].reason).toMatch(/Mode Read-only/);
    expect(asked[0].diffs?.[0].hunks[0].lines).toContain("+2");
    expect(asked[0].diffs?.[0].oldText).toBeUndefined(); // the card gets hunks only
    expect(await readFile(path.join(ws, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");

    const ok = await runTool("edit_file", { path: "a.txt", edits: [{ old_text: "two", new_text: "2" }] }, ctx({ mode: "read-only", confirm: async () => true }));
    expect(ok.diffs).toHaveLength(1);
    expect(await readFile(path.join(ws, "a.txt"), "utf8")).toBe("one\n2\nthree\n");
  });

  it("workspace mode needs approval outside the workspace; full access does not", async () => {
    const target = path.join(outside, "x.txt");
    const refused = await runTool("write_file", { path: target, content: "x\n" }, ctx());
    expect(refused.output).toMatch(/di luar workspace/);
    expect(existsSync(target)).toBe(false);

    let asked = 0;
    await runTool("write_file", { path: target, content: "x\n" }, ctx({ confirm: async () => (asked++, true) }));
    expect(asked).toBe(1);
    expect(await readFile(target, "utf8")).toBe("x\n");

    const full = await runTool("write_file", { path: target, content: "y\n" }, ctx({ mode: "danger-full-access", confirm: async () => (asked++, false) }));
    expect(asked).toBe(1);
    expect(full.diffs?.[0]).toMatchObject({ path: target, absPath: target, kind: "edit" });
    expect(await readFile(target, "utf8")).toBe("y\n");

    // the temp folder counts as fine in Workspace mode (like the shell policy)
    const tmpFile = path.join(os.tmpdir(), `raffia-edit-tmp-${process.pid}.txt`);
    try {
      expect((await runTool("write_file", { path: tmpFile, content: "t\n" }, ctx())).diffs).toHaveLength(1);
    } finally {
      await rm(tmpFile, { force: true });
    }
  });

  it.skipIf(process.platform === "win32")("a symlink inside the workspace that points outside counts as outside", async () => {
    await symlink(outside, path.join(ws, "link"));
    const r = await runTool("write_file", { path: "link/evil.txt", content: "x" }, ctx());
    expect(r.output).toMatch(/di luar workspace/);
    expect(existsSync(path.join(outside, "evil.txt"))).toBe(false);
  });

  it("Settings → Shell → confirmEdits asks before every change", async () => {
    updateSettings(null, { shell: { confirmEdits: true } });
    let asked = 0;
    const r = await runTool("delete_file", { path: "a.txt" }, ctx({ mode: "danger-full-access", confirm: async () => (asked++, false) }));
    expect(asked).toBe(1);
    expect(r.output).toMatch(/ditolak pengguna/);
    expect((await stat(path.join(ws, "a.txt"))).isFile()).toBe(true);
    // unattended runs (no approval channel) still work when the mode allows the change
    expect((await runTool("delete_file", { path: "a.txt" }, ctx())).diffs).toHaveLength(1);
  });
});

describe("diff storage and editors", () => {
  it("stores diffs in tool_meta, shows them in history and keeps them in forks", () => {
    const store = createRaffiaDb(":memory:");
    const conv = store.createConversation(null, "t");
    const diff: FileDiff = { path: "a.txt", absPath: "/w/a.txt", kind: "edit", added: 1, removed: 1, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] };
    store.addMessage(conv.id, "user", "edit");
    store.addMessage(conv.id, "assistant", "", "edit_file", JSON.stringify({ path: "a.txt" }), null, "c1");
    store.addMessage(conv.id, "tool", "", null, null, "Mengedit a.txt", "c1", JSON.stringify({ diffs: [diff] }));
    store.addMessage(conv.id, "assistant", "done");
    const shown = store.getDisplayMessages(conv.id);
    expect(shown[1].activities?.[0].diffs).toEqual([diff]);
    const fork = store.forkConversation(conv.id)!;
    expect(store.getDisplayMessages(fork.id)[1].activities?.[0].diffs).toEqual([diff]);
    // the model only sees the text result
    expect(store.getAgentMessages(conv.id)[2]).toEqual({ role: "tool", content: "", toolResult: "Mengedit a.txt", toolCallId: "c1" });
    store.close();
  });

  it("maps file changes to ACP diff content and edit kinds", () => {
    const live: FileDiff = { path: "a.txt", absPath: "/w/a.txt", kind: "edit", added: 1, removed: 1, hunks: [], oldText: "a\n", newText: "b\n" };
    expect(diffContent([live])).toEqual([{ type: "diff", path: "/w/a.txt", oldText: "a\n", newText: "b\n" }]);
    const stored: FileDiff = { path: "n.txt", absPath: "/w/n.txt", kind: "create", added: 1, removed: 0, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ["+hi"] }] };
    expect(diffContent([stored])).toEqual([{ type: "diff", path: "/w/n.txt", oldText: null, newText: "hi" }]);
    expect(diffContent([{ path: "a", absPath: "/w/a", kind: "move", newPath: "b", newAbsPath: "/w/b", added: 0, removed: 0, hunks: [] }])).toEqual([]);
    expect(describeTool("edit_file", { path: "src/x.ts" }, "/w", "en")).toMatchObject({ kind: "edit", title: "Edit src/x.ts" });
    expect(describeTool("delete_file", { path: "x" }, "/w", "id").kind).toBe("delete");
    expect(describeTool("move_file", { from: "a", to: "b" }, "/w", "en")).toMatchObject({ kind: "move", title: "Move a → b" });
  });
});

