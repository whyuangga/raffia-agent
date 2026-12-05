import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CheckpointRow } from "../src/db.js";
import { filesField } from "../src/db.js";
import { parseFileChanges, turnFileChanges } from "../src/turn_changes.js";
import { getWorkspaceChanges } from "../src/workspace.js";

let dir: string;
let id = 0;
const lines = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p} ${i + 1}`).join("\n") + "\n";
const abs = (p: string) => path.join(dir, p);

/** A checkpoint row as the edit tools record it (state before the change) */
function row(op: CheckpointRow["op"], p: string, before: string | null | Buffer, toPath?: string): CheckpointRow {
  const data = before === null ? null : Buffer.isBuffer(before) ? before : Buffer.from(before);
  return {
    id: ++id,
    conversation_id: "c",
    turn_id: 1,
    op,
    path: abs(p),
    to_path: toPath ? abs(toPath) : null,
    before_kind: before === null ? "absent" : "file",
    before: data,
    after_hash: null,
    created_at: 0,
  };
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "raffia-turn-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("turnFileChanges", () => {
  it("counts a new file once: lines added and removed again cancel out", async () => {
    // write 5 lines, add 3, remove those 3 again
    await writeFile(abs("catatan.txt"), lines(5, "baris"));
    const rows = [
      row("write", "catatan.txt", null),
      row("write", "catatan.txt", lines(5, "baris")),
      row("write", "catatan.txt", lines(5, "baris") + "a\nb\nc\n"),
    ];
    expect(await turnFileChanges(rows, dir, null, null, ["catatan.txt"])).toEqual([{ path: "catatan.txt", kind: "create", added: 5 }]);
  });

  it("leaves out a file made and deleted again, and one put back exactly as it was", async () => {
    await writeFile(abs("data.txt"), "satu\ndua\n");
    const rows = [
      row("write", "sementara.txt", null),
      row("delete", "sementara.txt", lines(10, "isi")),
      row("write", "data.txt", "satu\ndua\n"),
      row("write", "data.txt", "SATU\ndua\n"),
    ];
    expect(await turnFileChanges(rows, dir, null, null, [])).toEqual([]);
  });

  it("a deleted file shows the lines it had; an edited one its net diff", async () => {
    await writeFile(abs("b.txt"), "x\nq\n");
    const rows = [row("delete", "a.txt", lines(4, "l")), row("write", "b.txt", "x\ny\nz\n"), row("write", "b.txt", "x\nY\n")];
    expect(await turnFileChanges(rows, dir, null, null, ["b.txt"])).toEqual([
      { path: "b.txt", kind: "edit", added: 1, removed: 2 },
      { path: "a.txt", kind: "delete", removed: 4 },
    ]);
  });

  it("a moved file keeps its old path; edited after the move it is compared with the original", async () => {
    await mkdir(abs("src"));
    await writeFile(abs("src/baru.ts"), "a\nb\nC\n");
    await writeFile(abs("pindah.txt"), "tetap\n");
    const rows = [row("move", "lama.ts", null, "src/baru.ts"), row("write", "src/baru.ts", "a\nb\nc\n"), row("move", "x.txt", null, "pindah.txt")];
    expect(await turnFileChanges(rows, dir, null, null, ["src/baru.ts"])).toEqual([
      { path: "src/baru.ts", from: "lama.ts", kind: "edit", added: 1, removed: 1 },
      { path: "pindah.txt", from: "x.txt", kind: "edit" },
    ]);
  });

  it("a file made in the reply and then moved is just a new file", async () => {
    await writeFile(abs("akhir.txt"), "a\nb\n");
    const rows = [row("write", "awal.txt", null), row("move", "awal.txt", null, "akhir.txt")];
    expect(await turnFileChanges(rows, dir, null, null, ["akhir.txt"])).toEqual([{ path: "akhir.txt", kind: "create", added: 2 }]);
  });

  it("files from shell commands: new ones count their lines, changed ones get no (unknown) counts", async () => {
    await writeFile(abs("dari_terminal.txt"), "a\nb\nc\n");
    await writeFile(abs("data.txt"), "satu\nx\n");
    const before = new Map([["data.txt", { mtimeMs: 1, size: 5 }]]);
    const after = new Map([
      ["data.txt", { mtimeMs: 2, size: 7 }],
      ["dari_terminal.txt", { mtimeMs: 2, size: 6 }],
    ]);
    expect(await turnFileChanges([], dir, before, after, ["dari_terminal.txt", "data.txt"])).toEqual([
      { path: "dari_terminal.txt", kind: "create", added: 3 },
      { path: "data.txt", kind: "edit" },
    ]);
    // Without a scan (big folder) a result file cannot be called new
    expect(await turnFileChanges([], dir, null, null, ["dari_terminal.txt"])).toEqual([{ path: "dari_terminal.txt", kind: "edit" }]);
  });

  it("binary files: no line counts, and unchanged bytes are left out", async () => {
    const bin = Buffer.from([0, 1, 2, 3]);
    await writeFile(abs("gambar.png"), bin);
    await writeFile(abs("lain.png"), Buffer.from([0, 9]));
    await writeFile(abs("baru.png"), bin);
    const rows = [row("write", "gambar.png", bin), row("write", "lain.png", bin), row("write", "baru.png", null)];
    expect(await turnFileChanges(rows, dir, null, null, [])).toEqual([
      { path: "lain.png", kind: "edit" },
      { path: "baru.png", kind: "create" },
    ]);
  });

  it("orders the result files first (newest first), then the rest", async () => {
    await writeFile(abs("a.txt"), "1\n");
    await writeFile(abs("b.txt"), "1\n");
    const rows = [row("write", "a.txt", null), row("write", "b.txt", null), row("delete", "c.txt", "x\n")];
    const out = await turnFileChanges(rows, dir, null, null, ["b.txt", "a.txt"]);
    expect(out.map((c) => c.path)).toEqual(["b.txt", "a.txt", "c.txt"]);
  });
});

describe("stored fileChanges", () => {
  it("are read back field by field; junk is dropped and an empty list kept", () => {
    const meta = JSON.stringify({
      files: ["a.txt"],
      fileChanges: [{ path: "a.txt", kind: "create", added: 3 }, { path: "b", kind: "weird" }, { path: "c", kind: "edit", added: -1, from: "d" }, 5],
    });
    expect(filesField(meta)).toEqual({
      files: ["a.txt"],
      fileChanges: [
        { path: "a.txt", kind: "create", added: 3 },
        { path: "c", kind: "edit", from: "d" },
      ],
    });
    expect(filesField(JSON.stringify({ fileChanges: [] }))).toEqual({ fileChanges: [] });
    expect(filesField(JSON.stringify({ files: ["x"] }))).toEqual({ files: ["x"] });
    expect(parseFileChanges("nope")).toBeUndefined();
  });
});

describe("getWorkspaceChanges", () => {
  it("says when the work folder is not a git repo", async () => {
    await writeFile(abs("a.txt"), "x\n");
    expect(await getWorkspaceChanges(dir)).toEqual({ repo: false, files: [] });
  });
});
