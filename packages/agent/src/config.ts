import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

// Load .env from repo root first, then current working directory if different.
dotenv.config({ path: path.join(repoRoot, ".env") });
dotenv.config();

export const config = {
  get llmApiKey(): string {
    return process.env.LLM_API_KEY ?? "";
  },
  get llmBaseUrl(): string {
    return process.env.LLM_BASE_URL || "https://openrouter.ai/api/v1";
  },
  // Intentionally NO default model — user configures LLM_MODEL or selects in UI.
  get llmModel(): string {
    return process.env.LLM_MODEL ?? "";
  },
  // Approximate model context window (tokens) used for the UI context-usage ring.
  get contextWindow(): number {
    const n = Number(process.env.LLM_CONTEXT_WINDOW || 128000);
    return Number.isFinite(n) && n > 0 ? n : 128000;
  },
  get cdpTarget(): string {
    return process.env.CDP_TARGET || "http://127.0.0.1:9222";
  },
  get port(): number {
    return Number(process.env.PORT || 3000);
  },
  get webPort(): number {
    return Number(process.env.WEB_PORT || 5173);
  },
  get authToken(): string {
    return (process.env.RAFFIA_AUTH_TOKEN ?? "").trim();
  },
  get workspaceDir(): string {
    return process.env.RAFFIA_WORKSPACE ? path.resolve(process.env.RAFFIA_WORKSPACE) : repoRoot;
  },
  get dbPath(): string {
    return process.env.RAFFIA_DB_PATH || path.join(repoRoot, "raffia.db");
  },
  /** Where DSH plugins are npm-installed (own package.json + node_modules). */
  get pluginsDir(): string {
    return process.env.RAFFIA_PLUGINS_DIR
      ? path.resolve(process.env.RAFFIA_PLUGINS_DIR)
      : path.join(repoRoot, ".raffia", "plugins");
  },
  /** Agent Skills (SKILL.md folders) live here: <skillsDir>/<namespace>/<name>/SKILL.md */
  get skillsDir(): string {
    return process.env.RAFFIA_SKILLS_DIR
      ? path.resolve(process.env.RAFFIA_SKILLS_DIR)
      : path.join(repoRoot, ".raffia", "skills");
  },
  /** Git worktrees of "Sesi terpisah" sessions: next to the database, or <repo>/.raffia/worktrees in development. */
  get worktreeDir(): string {
    if (process.env.RAFFIA_WORKTREE_DIR) return path.resolve(process.env.RAFFIA_WORKTREE_DIR);
    const db = process.env.RAFFIA_DB_PATH;
    return db && db !== ":memory:" ? path.join(path.dirname(path.resolve(db)), "worktrees") : path.join(repoRoot, ".raffia", "worktrees");
  },
  /** Local backups (Settings → Data): next to the database, or <repo>/.raffia/backups in development. */
  get backupDir(): string {
    if (process.env.RAFFIA_BACKUP_DIR) return path.resolve(process.env.RAFFIA_BACKUP_DIR);
    const db = process.env.RAFFIA_DB_PATH;
    return db && db !== ":memory:" ? path.join(path.dirname(path.resolve(db)), "backups") : path.join(repoRoot, ".raffia", "backups");
  },
  /** Built-in terminals and their last output (restored at the next start): next to the database. */
  get terminalsFile(): string {
    if (process.env.RAFFIA_TERMINALS_FILE) return path.resolve(process.env.RAFFIA_TERMINALS_FILE);
    const db = process.env.RAFFIA_DB_PATH;
    return db && db !== ":memory:" ? path.join(path.dirname(path.resolve(db)), "terminals.json") : path.join(repoRoot, ".raffia", "terminals.json");
  },
  /** Kanvas libraries downloaded once (GSAP, three.js, …): next to the database, or <repo>/.raffia/kanvas-lib in development. */
  get kanvasLibDir(): string {
    if (process.env.RAFFIA_KANVAS_LIB_DIR) return path.resolve(process.env.RAFFIA_KANVAS_LIB_DIR);
    const db = process.env.RAFFIA_DB_PATH;
    return db && db !== ":memory:" ? path.join(path.dirname(path.resolve(db)), "kanvas-lib") : path.join(repoRoot, ".raffia", "kanvas-lib");
  },
  /** RAFFIA_DISABLE_PLUGINS=1 turns the plugin system off (no install, no loading). */
  get pluginsEnabled(): boolean {
    return !/^(1|true|yes|on)$/i.test(process.env.RAFFIA_DISABLE_PLUGINS ?? "");
  },
  /** RAFFIA_DISABLE_MCP=1 turns MCP servers off (nothing is started or connected). */
  get mcpEnabled(): boolean {
    return !/^(1|true|yes|on)$/i.test(process.env.RAFFIA_DISABLE_MCP ?? "");
  },
  /**
   * Plugins and MCP connections start this long after the server (RAFFIA_STARTUP_DEFER_MS), so the first screen is
   * served first. 0 in tests: they expect everything loaded right away.
   */
  get startupDeferMs(): number {
    const raw = Number(process.env.RAFFIA_STARTUP_DEFER_MS);
    if (Number.isFinite(raw) && raw >= 0) return Math.min(raw, 30_000);
    return process.env.VITEST ? 0 : 1500;
  },
  /** Built web UI served on the same port (RAFFIA_WEB_DIST overrides, used by the desktop app). */
  get webDistDir(): string {
    return process.env.RAFFIA_WEB_DIST ? path.resolve(process.env.RAFFIA_WEB_DIST) : path.join(repoRoot, "packages/web/dist");
  },
  /** Interface to bind. 127.0.0.1 (default) = this PC only; 0.0.0.0 = reachable from LAN/Tailscale (set RAFFIA_AUTH_TOKEN too). */
  get host(): string {
    return (process.env.RAFFIA_HOST ?? "").trim() || "127.0.0.1";
  },
};
