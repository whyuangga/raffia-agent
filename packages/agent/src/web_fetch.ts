import type { ToolResult } from "@rune/shared";
import type { ToolContext } from "./tools.js";
import { getSettings } from "./settings.js";
import { decodeEntities, fetchViaParallel, hostBlocked } from "./web_search.js";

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

/** Hosts only reachable from this machine / LAN: never handed to an outside reader. */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".internal") || h.endsWith(".ts.net")) return true;
  if (!h.includes(".") && !h.includes(":")) return true; // single-label intranet name
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80");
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

  const max = s.fetchMaxChars;
  const clip = (text: string) => (text.length > max ? `${text.slice(0, max)}\n…[dipotong, ${text.length - max} karakter lagi]` : text);

  /** Direct request; `fallback` says why Parallel may do better (null = the direct answer is good). */
  const direct = async (): Promise<{ output: string; fallback: string | null }> => {
    try {
      const timeoutSignal = AbortSignal.timeout(s.fetchTimeoutMs);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeoutSignal]) : timeoutSignal;
      const res = await fetchImpl(parsed.toString(), {
        headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5" },
        signal,
        redirect: "follow",
      });
      const type = (res.headers.get("content-type") ?? "").toLowerCase();
      if (/application\/(pdf|msword|vnd\.openxmlformats|vnd\.ms-)/.test(type)) {
        return { output: `Status ${res.status}\nKonten ${type} tidak bisa dibaca sebagai teks (${res.url || parsed.href}).`, fallback: "dokumen PDF/Office" };
      }
      if (/^(image|audio|video)\/|application\/(zip|octet-stream)/.test(type)) {
        return { output: `Status ${res.status}\nKonten ${type} tidak bisa dibaca sebagai teks (${res.url || parsed.href}).`, fallback: null };
      }
      const raw = await res.text();
      let title = "";
      let text: string;
      const looksHtml = type.includes("html") || /^\s*<(!doctype html|html|head|body)\b/i.test(raw);
      if (!looksHtml && (type.includes("json") || type.startsWith("text/") || type.includes("markdown"))) {
        text = raw.trim();
      } else {
        ({ title, text } = htmlToText(raw));
      }
      const finalUrl = res.url && res.url !== parsed.href ? `\nURL akhir: ${res.url}` : "";
      const output = `Status ${res.status}${title ? ` · ${title}` : ""}${finalUrl}\n\n${clip(text) || "(halaman kosong)"}`;
      let fallback: string | null = null;
      if ([401, 403, 407, 429, 451, 999].includes(res.status) || res.status >= 500) fallback = `HTTP ${res.status}`;
      else if (looksHtml && text.length < 1500 && /captcha|enable javascript|aktifkan javascript|just a moment|are you a robot|access denied/i.test(raw))
        fallback = "diblokir / butuh JavaScript";
      else if (looksHtml && text.length < 250 && /<script\b/i.test(raw)) fallback = "halaman hampir kosong (butuh JavaScript)";
      return { output, fallback };
    } catch (e: unknown) {
      const err = e as Error;
      if (err?.name === "TimeoutError")
        return { output: `Gagal mengambil URL: timeout ${Math.round(s.fetchTimeoutMs / 1000)} detik.`, fallback: "timeout" };
      return { output: `Gagal mengambil URL: ${err?.message ?? String(e)}`, fallback: ctx.signal?.aborted ? null : "gagal terhubung" };
    }
  };

  const first = await direct();
  if (!first.fallback || !s.fetchFallback || ctx.signal?.aborted || isPrivateHost(parsed.hostname)) return { output: first.output };
  try {
    const page = await fetchViaParallel(parsed.href, fetchImpl, ctx.signal);
    const finalUrl = page.url && page.url !== parsed.href ? `\nURL akhir: ${page.url}` : "";
    return {
      output: `Dibaca lewat Parallel (gratis) karena akses langsung ${first.fallback}${page.title ? ` · ${page.title}` : ""}${finalUrl}\n\n${clip(page.content)}`,
    };
  } catch (e) {
    return { output: `${first.output}\n\n(Cadangan Parallel juga gagal: ${(e as Error)?.message ?? String(e)})` };
  }
}
