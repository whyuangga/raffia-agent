import os from "node:os";
import { createServer } from "./server.js";
import { config } from "./config.js";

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

const app = createServer();
app.listen(config.port, "0.0.0.0", () => {
  console.log(`Rune agent listening on http://localhost:${config.port}`);
  for (const url of getLanUrls(config.port)) {
    console.log(`Mobile / LAN URL: ${url}`);
  }
  if (!config.llmModel) {
    console.log("Info: LLM_MODEL kosong — pilih/ketik model di UI atau set LLM_MODEL di .env.");
  }
  if (!config.llmApiKey) {
    console.log("Info: LLM_API_KEY belum diset di .env — tambahkan provider di Settings → Models.");
  }
});
