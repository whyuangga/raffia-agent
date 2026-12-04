#!/usr/bin/env node
/**
 * `npm run acp` (from a clone of the repo): Raffia as an ACP agent for code editors, connected to the Raffia
 * server that is already running (`npm run dev` / `npm start`, or set RAFFIA_URL / RAFFIA_AUTH_TOKEN).
 * Reads the repo's .env like the server does (PORT, RAFFIA_AUTH_TOKEN); the editor's env wins.
 * The desktop app has the same thing built in: `Raffia acp` (see Settings → Editor).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { runAcp } from "./acp/main.js";

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.env"), quiet: true });

runAcp().then(
  () => process.exit(0),
  (e: unknown) => {
    process.stderr.write(`${(e as Error)?.stack ?? String(e)}\n`);
    process.exit(1);
  }
);
