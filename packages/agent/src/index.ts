import os from "node:os";
import { createServer } from "./server.js";
import { config } from "./config.js";
import { installLifeline } from "./lifeline.js";

function getLanUrls(port: number): string[] {
  const urls: string[] = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

// A forgotten promise somewhere (a plugin, an MCP callback, a timer) must not take the whole server down:
// log it and keep serving. Real crashes (uncaught exceptions) still stop the process.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection (server keeps running):", reason);
});

// Stop together with the Raffia app (crash / killed) and run the exit hooks on a stop signal
installLifeline();

const app = createServer();
const host = config.host;
const server = app.listen(config.port, host, () => {
  console.log(`Raffia agent listening on http://localhost:${config.port}`);
  const lan = host === "0.0.0.0" || host === "::";
  for (const url of lan ? getLanUrls(config.port) : []) {
    console.log(`Mobile / LAN URL: ${url}`);
  }
  if (!lan) {
    console.log(`Hanya bisa diakses dari PC ini. Untuk HP/LAN: RAFFIA_HOST=0.0.0.0 + RAFFIA_AUTH_TOKEN di .env.`);
  } else if (!config.authToken) {
    console.log("Peringatan: server terbuka ke jaringan tanpa RAFFIA_AUTH_TOKEN — siapa pun di Wi-Fi yang sama bisa memakainya.");
  }
  if (!config.llmModel) {
    console.log("Info: LLM_MODEL kosong — pilih/ketik model di UI atau set LLM_MODEL di .env.");
  }
  if (!config.llmApiKey) {
    console.log("Info: LLM_API_KEY belum diset di .env — tambahkan provider di Settings → Models.");
  }
});

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${config.port} sudah dipakai aplikasi lain. Set PORT ke angka lain (mis. PORT=3001).`);
  } else {
    console.error(`Server gagal jalan: ${err.message}`);
  }
  process.exit(1);
});
