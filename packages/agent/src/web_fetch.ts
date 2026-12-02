import type { ToolResult } from "@rune/shared";
import type { ToolContext } from "./tools.js";
import { getSettings } from "./settings.js";
import { decodeEntities, hostBlocked } from "./web_search.js";

const UA = "Mozilla/5.0 (compatible; RuneAgent/0.1; +https://github.com/whyuangga/rune-agent)";

/** HTML → readable text: drops scripts/nav chrome, keeps paragraph breaks, prefers <main>/<article>. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim());
  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|iframe|canvas)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<head\b[\s\S]*?<\/head>/i, " ");
  const main = body.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2];
  if (main && main.replace(/<[^>]+>/g, "").trim().length > 400) body = main;
  else body = body.replace(/<(nav|footer|aside)\b[\s\S]*?<\/\1>/gi, " ");
  const text = decodeEntities(
    body
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n• ")
      .replace(/<\/(p|div|section|article|main|h[1-6]|li|tr|table|ul|ol|pre|blockquote|header)>/gi, "\n")
      .replace(/<(h[1-6])\b[^>]*>/gi, "\n\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text };
}

export async function webFetchTool(
  url: string,
  ctx: ToolContext,
  fetchImpl: typeof fetch = fetch
): Promise<ToolResult> {
  const s = getSettings().web;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { output: `URL tidak valid: ${url}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { output: `Protokol tidak didukung (${parsed.protocol}): hanya http/https.` };
  }
  if (hostBlocked(parsed.href, s.blockedDomains)) {
    return { output: `Domain ${parsed.hostname} diblokir di Settings → Plugins → Pencarian & ambil web.` };
  }

  try {
    const timeoutSignal = AbortSignal.timeout(s.fetchTimeoutMs);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeoutSignal]) : timeoutSignal;
    const res = await fetchImpl(parsed.toString(), {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5" },
      signal,
      redirect: "follow",
    });
    const type = (res.headers.get("content-type") ?? "").toLowerCase();
    if (/^(image|audio|video)\/|application\/(pdf|zip|octet-stream)/.test(type)) {
      return { output: `Status ${res.status}\nKonten ${type} tidak bisa dibaca sebagai teks (${res.url || parsed.href}).` };
    }
    const raw = await res.text();
    const max = s.fetchMaxChars;
    let title = "";
    let text: string;
    const looksHtml = type.includes("html") || /^\s*<(!doctype html|html|head|body)\b/i.test(raw);
    if (!looksHtml && (type.includes("json") || type.startsWith("text/") || type.includes("markdown"))) {
      text = raw.trim();
    } else {
      ({ title, text } = htmlToText(raw));
    }
    const finalUrl = res.url && res.url !== parsed.href ? `\nURL akhir: ${res.url}` : "";
    const cut = text.length > max ? `${text.slice(0, max)}\n…[dipotong, ${text.length - max} karakter lagi]` : text;
    return { output: `Status ${res.status}${title ? ` · ${title}` : ""}${finalUrl}\n\n${cut || "(halaman kosong)"}` };
  } catch (e: unknown) {
    const err = e as Error;
    if (err?.name === "TimeoutError") return { output: `Gagal mengambil URL: timeout ${Math.round(s.fetchTimeoutMs / 1000)} detik.` };
    return { output: `Gagal mengambil URL: ${err?.message ?? String(e)}` };
  }
}
