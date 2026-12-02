import type { ToolResult } from "@rune/shared";
import type { ToolContext } from "./tools.js";

export async function webFetchTool(
  url: string,
  ctx: ToolContext,
  fetchImpl: typeof fetch = fetch
): Promise<ToolResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { output: `URL tidak valid: ${url}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { output: `Protokol tidak didukung (${parsed.protocol}): hanya http/https.` };
  }

  try {
    const timeoutSignal = AbortSignal.timeout(15_000);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeoutSignal]) : timeoutSignal;
    const res = await fetchImpl(parsed.toString(), {
      headers: { "User-Agent": "RuneAgent/0.1" },
      signal,
    });
    const raw = await res.text();
    const clean = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/\s+/g, " ")
      .trim();
    return { output: `Status ${res.status}\n${clean.slice(0, 8000)}` };
  } catch (e: unknown) {
    return { output: `Gagal mengambil URL: ${(e as Error)?.message ?? String(e)}` };
  }
}
