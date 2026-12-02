import { createServer } from "./server.js";
import { config } from "./config.js";

const app = createServer();
app.listen(config.port, "0.0.0.0", () => {
  console.log(`Rune agent listening on http://0.0.0.0:${config.port}`);
  if (!config.llmModel) {
    console.log("Info: LLM_MODEL kosong — pilih/ketik model di UI atau set LLM_MODEL di .env.");
  }
  if (!config.llmApiKey) {
    console.log("Info: LLM_API_KEY belum diset di .env.");
  }
});
