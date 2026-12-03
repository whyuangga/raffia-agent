import fs from "node:fs";
import path from "node:path";

/**
 * The app was called "Rune" before it became Raffia Agent. These helpers keep existing installs working:
 * old RUNE_* environment variables are still honoured, and data saved under the old names is moved over once.
 */

export const LEGACY_ENV_PREFIX = "RUNE_";
export const ENV_PREFIX = "RAFFIA_";

/** Copy every RUNE_<X> to RAFFIA_<X> when RAFFIA_<X> is not set. The new name always wins. Returns the names copied. */
export function aliasLegacyEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const copied: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith(LEGACY_ENV_PREFIX) || v === undefined) continue;
    const next = ENV_PREFIX + k.slice(LEGACY_ENV_PREFIX.length);
    if (env[next] === undefined) {
      env[next] = v;
      copied.push(next);
    }
  }
  return copied;
}

/** Move `from` to `to` when `from` exists and `to` does not. Falls back to copy + delete across devices. */
export function moveIfMissing(from: string, to: string): boolean {
  if (!fs.existsSync(from) || fs.existsSync(to)) return false;
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
  return true;
}

/** rune.db (+ its -wal/-shm/-journal side files) → raffia.db, in the given folder. */
export function migrateLegacyDb(dir: string, oldName = "rune.db", newName = "raffia.db"): boolean {
  const main = path.join(dir, oldName);
  const target = path.join(dir, newName);
  if (!fs.existsSync(main) || fs.existsSync(target)) return false;
  // Side files first so SQLite never sees a main file without its WAL.
  for (const suffix of ["-wal", "-shm", "-journal"]) moveIfMissing(main + suffix, target + suffix);
  return moveIfMissing(main, target);
}

export interface LegacyMigration {
  moved: string[];
  errors: string[];
}

/**
 * One-time move of the repo-root data of a source install: rune.db → raffia.db and .rune/ → .raffia/.
 * Only the default locations are touched; paths set explicitly through env vars are left alone.
 */
export function migrateLegacyData(
  root: string,
  env: NodeJS.ProcessEnv = process.env
): LegacyMigration {
  const res: LegacyMigration = { moved: [], errors: [] };
  const step = (label: string, fn: () => boolean) => {
    try {
      if (fn()) res.moved.push(label);
    } catch (e) {
      res.errors.push(`${label}: ${(e as Error).message}`);
    }
  };
  if (!env.RAFFIA_DB_PATH) step("rune.db → raffia.db", () => migrateLegacyDb(root));
  if (!env.RAFFIA_PLUGINS_DIR || !env.RAFFIA_SKILLS_DIR) {
    step(".rune/ → .raffia/", () => moveIfMissing(path.join(root, ".rune"), path.join(root, ".raffia")));
  }
  return res;
}
