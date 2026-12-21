/**
 * Environment for programs Raffia starts for the user or the model (shell tool, terminals).
 * Raffia's own settings (RAFFIA_*: access token, paths, desktop key), Electron's "run as Node" switch and
 * Raffia's server port are left out: a dev server started there must not pick up Raffia's port, and a script
 * must not read the access token.
 */
export function childEnv(base: NodeJS.ProcessEnv, raffiaPort?: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (/^RAFFIA_/i.test(k) || k === "ELECTRON_RUN_AS_NODE") continue;
    if (k === "PORT" && raffiaPort !== undefined && String(v) === String(raffiaPort)) continue;
    env[k] = v;
  }
  return env;
}
