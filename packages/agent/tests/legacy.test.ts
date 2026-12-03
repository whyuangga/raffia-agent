import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { aliasLegacyEnv, migrateLegacyData, migrateLegacyDb, moveIfMissing } from "../src/legacy";
import { migrateLegacyProfile } from "@raffia/dsh-browser";

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "raffia-legacy-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("rename Rune → Raffia: env", () => {
  it("copies RUNE_* to RAFFIA_* only when the new name is unset", () => {
    const env: NodeJS.ProcessEnv = { RUNE_AUTH_TOKEN: "old", RUNE_HOST: "127.0.0.1", RAFFIA_HOST: "0.0.0.0", OTHER: "x" };
    expect(aliasLegacyEnv(env).sort()).toEqual(["RAFFIA_AUTH_TOKEN"]);
    expect(env.RAFFIA_AUTH_TOKEN).toBe("old");
    expect(env.RAFFIA_HOST).toBe("0.0.0.0"); // new name wins
    expect(env.OTHER).toBe("x");
  });
});

describe("rename Rune → Raffia: data", () => {
  it("moves rune.db with its WAL side files", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "rune.db"), "db");
    fs.writeFileSync(path.join(d, "rune.db-wal"), "wal");
    expect(migrateLegacyDb(d)).toBe(true);
    expect(fs.readFileSync(path.join(d, "raffia.db"), "utf8")).toBe("db");
    expect(fs.readFileSync(path.join(d, "raffia.db-wal"), "utf8")).toBe("wal");
    expect(fs.existsSync(path.join(d, "rune.db"))).toBe(false);
  });

  it("never overwrites an existing raffia.db or .raffia folder", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "rune.db"), "old");
    fs.writeFileSync(path.join(d, "raffia.db"), "new");
    fs.mkdirSync(path.join(d, ".rune", "skills"), { recursive: true });
    fs.mkdirSync(path.join(d, ".raffia"));
    const r = migrateLegacyData(d, {});
    expect(r.moved).toEqual([]);
    expect(fs.readFileSync(path.join(d, "raffia.db"), "utf8")).toBe("new");
    expect(fs.existsSync(path.join(d, ".rune", "skills"))).toBe(true);
  });

  it("moves .rune/ → .raffia/ and skips the db when RAFFIA_DB_PATH is set", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "rune.db"), "old");
    fs.mkdirSync(path.join(d, ".rune", "plugins"), { recursive: true });
    const r = migrateLegacyData(d, { RAFFIA_DB_PATH: path.join(d, "x.db") });
    expect(r.moved).toEqual([".rune/ → .raffia/"]);
    expect(fs.existsSync(path.join(d, ".raffia", "plugins"))).toBe(true);
    expect(fs.existsSync(path.join(d, "rune.db"))).toBe(true);
  });

  it("moveIfMissing is a no-op without a source", () => {
    const d = tmp();
    expect(moveIfMissing(path.join(d, "nope"), path.join(d, "dest"))).toBe(false);
  });

  it("moves the old Chrome profile once, never into a custom folder", () => {
    const d = tmp();
    const legacy = path.join(d, ".rune-chrome-profile");
    const target = path.join(d, ".raffia-chrome-profile");
    fs.mkdirSync(path.join(legacy, "Default"), { recursive: true });
    expect(migrateLegacyProfile(target, legacy)).toBe(true);
    expect(fs.existsSync(path.join(target, "Default"))).toBe(true);
    expect(migrateLegacyProfile(target, legacy)).toBe(false);
  });
});
