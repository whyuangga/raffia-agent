/**
 * Runs inside an Electron utility process (packaged app). The agent is an ES module, so it is loaded
 * with a dynamic import — this file itself is CommonJS (Node16 keeps `import()` as-is).
 */
import { pathToFileURL } from "node:url";

const entry = process.env.RAFFIA_AGENT_ENTRY;
if (!entry) {
  console.error("RAFFIA_AGENT_ENTRY kosong — tidak tahu file server yang harus dijalankan.");
  process.exit(1);
}

import(pathToFileURL(entry).href).catch((err: unknown) => {
  console.error((err as Error)?.stack ?? String(err));
  process.exit(1);
});
