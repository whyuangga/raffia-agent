import os from "node:os";
import { createServer } from "./server.js";
import { config, REPO_ROOT } from "./config.js";
import { migrateLegacyData } from "./legacy.js";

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

// Data from before the rename (rune.db, .rune/) is moved to the new names once.
const migration = migrateLegacyData(REPO_ROOT);
for (const m of migration.moved) console.log(`Migrasi nama lama: ${m}`);
for (const e of migration.errors) console.warn(`Migrasi nama lama gagal — ${e}`);

const app = createServer();
const host = config.host;
const server = app.listen(config.port, host, () => {
  console.log(`Raffia agent listening on http://localhost:${config.port}`);
  const lan = host === "0.0.0.0" || host === "::";
  for (const url of lan ? getLanUrls(config.port) : []) {
    console.log(`Mobile / LAN URL: ${url}`);
  }
  if (!lan) {
    console.log(`Hanya bisa diakses dari PC ini (RAFFIA_HOST=${host}).`);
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
