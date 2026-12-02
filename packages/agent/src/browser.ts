import { chromium, type Browser, type BrowserContext } from "playwright";
import type { ToolResult } from "@rune/shared";
import { config } from "./config.js";
import type { ToolContext } from "./tools.js";

let cachedBrowser: Browser | null = null;

export type ConnectOverCDPFn = (endpointURL: string) => Promise<Browser>;

async function getBrowser(connectFn: ConnectOverCDPFn): Promise<Browser> {
  if (cachedBrowser && cachedBrowser.isConnected()) {
    return cachedBrowser;
  }
  cachedBrowser = await connectFn(config.cdpTarget);
  cachedBrowser.on?.("disconnected", () => {
    cachedBrowser = null;
  });
  return cachedBrowser;
}

export function resetBrowserCache(): void {
  cachedBrowser = null;
}

// Risky actions mutate user's live desktop browser session and require explicit confirmation.
const RISKY_ACTIONS = new Set(["open_url", "navigate", "click", "type"]);

export async function browserTool(
  args: Record<string, unknown>,
  ctx: ToolContext,
  connectFn: ConnectOverCDPFn = (endpoint) => chromium.connectOverCDP(endpoint)
): Promise<ToolResult> {
  const action = String(args.action ?? "");

  if (RISKY_ACTIONS.has(action)) {
    if (ctx.confirm) {
      const approved = await ctx.confirm("browser", action, args);
      if (!approved) {
        return { output: `Aksi browser '${action}' ditolak oleh pengguna.` };
      }
    } else if (!ctx.trusted) {
      return {
        output: `Aksi browser berisiko ('${action}') membutuhkan konfirmasi pengguna atau Workspace terpercaya.`,
      };
    }
  }

  try {
    const browser = await getBrowser(connectFn);
    const context: BrowserContext = browser.contexts()[0] ?? (await browser.newContext());
    const pages = context.pages();

    switch (action) {
      case "list_tabs": {
        if (!pages.length) return { output: "(tidak ada tab terbuka)" };
        const lines = await Promise.all(
          pages.map(async (p, i) => {
            const title = await p.title().catch(() => "");
            return `${i}: ${title ? `${title} — ` : ""}${p.url()}`;
          })
        );
        return { output: lines.join("\n") };
      }
      case "open_url": {
        const url = String(args.url ?? "about:blank");
        const page = await context.newPage();
        await page.goto(url, { timeout: 20_000, waitUntil: "domcontentloaded" });
        return { output: `Membuka tab baru: ${url}` };
      }
      case "navigate": {
        const url = String(args.url ?? "about:blank");
        const page = pages[0] ?? (await context.newPage());
        await page.goto(url, { timeout: 20_000, waitUntil: "domcontentloaded" });
        return { output: `Navigasi ke: ${url}` };
      }
      case "click": {
        const selector = String(args.selector ?? "");
        const page = pages[0] ?? (await context.newPage());
        await page.click(selector, { timeout: 10_000 });
        return { output: `Klik elemen: ${selector}` };
      }
      case "type": {
        const selector = String(args.selector ?? "");
        const text = String(args.text ?? "");
        const page = pages[0] ?? (await context.newPage());
        await page.fill(selector, text, { timeout: 10_000 });
        return { output: `Mengetik ke elemen: ${selector}` };
      }
      case "get_text": {
        const page = pages[0];
        if (!page) return { output: "(tidak ada tab aktif)" };
        const text = ((await page.innerText("body").catch(() => page.textContent("body"))) ?? "")
          .replace(/\s+/g, " ")
          .trim();
        return { output: text.slice(0, 8000) || "(halaman kosong)" };
      }
      case "screenshot": {
        const page = pages[0];
        if (!page) return { output: "(tidak ada tab aktif)" };
        const buf = await page.screenshot({ type: "png" });
        return {
          output: `Screenshot berhasil diambil (${buf.length} bytes) dari ${page.url()}`,
        };
      }
      default:
        return { output: `Aksi browser tidak dikenal: ${action}` };
    }
  } catch (e: unknown) {
    cachedBrowser = null;
    return {
      output:
        `Browser tidak terhubung ke ${config.cdpTarget}: ${(e as Error)?.message ?? String(e)}\n` +
        "Jalankan browser berbasis Chromium (Chrome/Edge/Brave) dengan --remote-debugging-port=9222 (lihat scripts/launch-chrome.sh atau scripts/launch-chrome.ps1).",
    };
  }
}
