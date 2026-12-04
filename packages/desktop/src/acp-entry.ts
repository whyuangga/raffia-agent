/**
 * Runs as plain Node (ELECTRON_RUN_AS_NODE, started by acp-host.ts) with the editor's stdin/stdout:
 * loads the ACP bridge of the bundled agent (an ES module, hence the dynamic import).
 */
import { pathToFileURL } from "node:url";

const entry = process.env.RAFFIA_AGENT_ACP;
if (!entry) {
  process.stderr.write("RAFFIA_AGENT_ACP is empty: the ACP bridge of the agent was not found.\n");
  process.exit(1);
}

import(pathToFileURL(entry).href)
  .then((m: { runAcp: () => Promise<void> }) => m.runAcp())
  .then(
    () => process.exit(0),
    (err: unknown) => {
      process.stderr.write(`${(err as Error)?.stack ?? String(err)}\n`);
      process.exit(1);
    }
  );
