import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Same .env as the agent (repo root); the shell environment wins
const env = { ...loadEnv("development", path.resolve(__dirname, "../.."), ""), ...process.env };
const apiPort = Number(env.PORT || 3000);
const webPort = Number(env.WEB_PORT || 5173);
// Like the agent: this PC only unless RAFFIA_HOST=0.0.0.0 (phone/LAN; set RAFFIA_AUTH_TOKEN too)
const host = (env.RAFFIA_HOST ?? "").trim() || "127.0.0.1";

export default defineConfig({
  plugins: [react()],
  // The phone app compares this with the latest GitHub Release (src/mobileUpdate.ts); CI sets it per release
  define: {
    __RAFFIA_APP_VERSION__: JSON.stringify((env.RAFFIA_APP_VERSION ?? "").trim()),
  },
  resolve: {
    alias: {
      "@raffia/shared": path.resolve(__dirname, "../shared/src/index.ts"),
    },
  },
  server: {
    host,
    port: webPort,
    allowedHosts: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
      // Live website preview in the right panel
      "/preview": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
});
