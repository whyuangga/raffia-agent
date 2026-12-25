import type { ToolResult } from "@raffia/shared";
import type { ToolContext } from "./tools.js";
import { getSettings } from "./settings.js";
import { errMsg, pick } from "./i18n.js";
import { decodeEntities, fetchViaParallel, hostBlocked } from "./web_search.js";

const UA = "Mozilla/5.0 (compatible; RaffiaAgent/0.1; +https://github.com/whyuangga/raffia-agent)";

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
  let h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".internal") || h.endsWith(".ts.net")) return true;
  if (h.startsWith("::ffff:")) {
    const tail = h.slice(7);
    const hexV4 = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexV4) {
      const hi = parseInt(hexV4[1]!, 16);
      const lo = parseInt(hexV4[2]!, 16);
      h = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    } else {
      h = tail;
    }
  }
  if (!h.includes(".") && !h.includes(":")) return true; // single-label intranet name
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return h === "::" || h === "::1" || /^0(?::0){0,6}:0*1$/.test(h) || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80");
}

export async function webFetchTool(
  url: string,
  ctx: ToolContext,
  fetchImpl: typeof fetch = fetch
): Promise<ToolResult> {
  const s = getSettings().web;
  const L = (id: string, en: string) => pick(ctx.lang, id, en);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { output: L(`URL tidak valid: ${url}`, `Invalid URL: ${url}`) };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { output: L(`Protokol tidak didukung (${parsed.protocol}): hanya http/https.`, `Unsupported protocol (${parsed.protocol}): only http/https.`) };
  }
  if (hostBlocked(parsed.href, s.blockedDomains)) {
    return {
      output: L(
        `Domain ${parsed.hostname} diblokir di Settings → Plugins → Pencarian & ambil web.`,
        `The domain ${parsed.hostname} is blocked in Settings → Plugins → Web search & fetch.`
      ),
    };
  }

  const max = s.fetchMaxChars;
  const clip = (text: string) =>
    text.length > max ? `${text.slice(0, max)}\n…[${L(`dipotong, ${text.length - max} karakter lagi`, `cut, ${text.length - max} more characters`)}]` : text;

  const unreadable = (status: number, type: string, where: string) =>
    `Status ${status}\n${L(`Konten ${type} tidak bisa dibaca sebagai teks (${where}).`, `${type} content cannot be read as text (${where}).`)}`;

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
        return { output: unreadable(res.status, type, res.url || parsed.href), fallback: L("dokumen PDF/Office", "a PDF/Office document") };
      }
      if (/^(image|audio|video)\/|application\/(zip|octet-stream)/.test(type)) {
        return { output: unreadable(res.status, type, res.url || parsed.href), fallback: null };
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
      const finalUrl = res.url && res.url !== parsed.href ? `\n${L("URL akhir", "Final URL")}: ${res.url}` : "";
      const output = `Status ${res.status}${title ? ` · ${title}` : ""}${finalUrl}\n\n${clip(text) || L("(halaman kosong)", "(empty page)")}`;
      let fallback: string | null = null;
      if ([401, 403, 407, 429, 451, 999].includes(res.status) || res.status >= 500) fallback = `HTTP ${res.status}`;
      else if (looksHtml && text.length < 1500 && /captcha|enable javascript|aktifkan javascript|just a moment|are you a robot|access denied/i.test(raw))
        fallback = L("diblokir / butuh JavaScript", "blocked / needs JavaScript");
      else if (looksHtml && text.length < 250 && /<script\b/i.test(raw)) fallback = L("halaman hampir kosong (butuh JavaScript)", "the page is nearly empty (needs JavaScript)");
      return { output, fallback };
    } catch (e: unknown) {
      const err = e as Error;
      if (err?.name === "TimeoutError")
        return { output: L(`Gagal mengambil URL: timeout ${Math.round(s.fetchTimeoutMs / 1000)} detik.`, `Failed to fetch the URL: timed out after ${Math.round(s.fetchTimeoutMs / 1000)} s.`), fallback: "timeout" };
      return { output: L(`Gagal mengambil URL: ${err?.message ?? String(e)}`, `Failed to fetch the URL: ${err?.message ?? String(e)}`), fallback: ctx.signal?.aborted ? null : L("gagal terhubung", "could not connect") };
    }
  };

  const first = await direct();
  if (!first.fallback || !s.fetchFallback || ctx.signal?.aborted || isPrivateHost(parsed.hostname)) return { output: first.output };
  try {
    const page = await fetchViaParallel(parsed.href, fetchImpl, ctx.signal);
    const finalUrl = page.url && page.url !== parsed.href ? `\n${L("URL akhir", "Final URL")}: ${page.url}` : "";
    return {
      output: `${L(`Dibaca lewat Parallel (gratis) karena akses langsung ${first.fallback}`, `Read through Parallel (free) because direct access hit: ${first.fallback}`)}${page.title ? ` · ${page.title}` : ""}${finalUrl}\n\n${clip(page.content)}`,
    };
  } catch (e) {
    return { output: `${first.output}\n\n(${L("Cadangan Parallel juga gagal", "The Parallel fallback failed too")}: ${errMsg(e, ctx.lang)})` };
  }
}
