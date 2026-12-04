#!/usr/bin/env node
/**
 * `npm run acp` (from a clone of the repo): Raffia as an ACP agent for code editors, connected to the Raffia
 * server that is already running (`npm run server`, or set RAFFIA_URL / RAFFIA_AUTH_TOKEN).
 * The desktop app has the same thing built in: `Raffia acp` (see Settings → Editor).
 */
import { runAcp } from "./acp/main.js";

runAcp().then(
  () => process.exit(0),
  (e: unknown) => {
    process.stderr.write(`${(e as Error)?.stack ?? String(e)}\n`);
    process.exit(1);
  }
);
