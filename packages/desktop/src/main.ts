/**
 * Entry of the Raffia desktop app.
 *
 * - `Raffia acp` / `Raffia --acp`: a code editor (Zed, JetBrains, …) started Raffia as an ACP agent →
 *   acp-host.ts (no window, no tray; talks to the Raffia app that runs in the tray)
 * - anything else: the normal app (app.ts)
 */
import { isAcpLaunch } from "./acp-args.js";

if (isAcpLaunch(process.argv)) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require("./acp-host.js") as typeof import("./acp-host.js")).runAcpHost();
} else {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("./app.js");
}
