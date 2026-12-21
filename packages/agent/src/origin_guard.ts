/**
 * Without an access token (the usual setup on one PC) any web page open in the user's browser could send
 * requests to Raffia's local server (http://127.0.0.1:<port>/api/...) and start chats, change settings or run
 * tools. Browsers say where a request comes from (Origin, Sec-Fetch-Site); requests from other websites are
 * refused here. Raffia's own screens (same address), the desktop and phone apps and local dev servers
 * (localhost) keep working. With an access token (LAN mode) the token already protects the API.
 */

export interface RequestFacts {
  origin?: string;
  host?: string;
  secFetchSite?: string;
  secFetchMode?: string;
}

export interface GuardOptions {
  /** Interface the server listens on (127.0.0.1 = this PC only) */
  bindHost: string;
  /** Extra origins allowed (RAFFIA_ALLOWED_ORIGINS, comma separated) */
  extraOrigins?: string[];
}

/** Origins of Raffia's phone app (Capacitor) */
const APP_ORIGINS = new Set(["capacitor://localhost", "ionic://localhost", "https://localhost", "http://localhost"]);

/** localhost, 127.x.x.x, ::1 */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

/** Hostname of a Host header ("127.0.0.1:8787" → "127.0.0.1", "[::1]:80" → "::1") */
function hostnameOf(host: string): string {
  const m = /^\[([^\]]+)\](?::\d+)?$/.exec(host.trim());
  if (m) return m[1];
  return host.trim().replace(/:\d+$/, "");
}

/** Why the request is refused, or null when it may go on. */
export function crossSiteReason(r: RequestFacts, o: GuardOptions): "host" | "origin" | "site" | null {
  // DNS rebinding: a website whose name points at 127.0.0.1 would look "same origin". A server that only
  // listens on this PC is only ever reached under a local name.
  if (r.host && isLoopbackHost(o.bindHost) && !isLoopbackHost(hostnameOf(r.host))) return "host";
  const origin = (r.origin ?? "").trim();
  if (origin) {
    if (origin === "null") return "origin";
    if (APP_ORIGINS.has(origin.toLowerCase())) return null;
    if (o.extraOrigins?.some((x) => x.trim() && x.trim().toLowerCase() === origin.toLowerCase())) return null;
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return "origin";
    }
    if (isLoopbackHost(url.hostname)) return null;
    if (r.host && url.host.toLowerCase() === r.host.trim().toLowerCase()) return null;
    return "origin";
  }
  // No Origin (e.g. an <img> or <script> pointing at the API): refused when the browser says another site sent it.
  // Opening a link (navigation) is allowed: the page can't read the answer.
  if (r.secFetchSite === "cross-site" && r.secFetchMode !== "navigate") return "site";
  return null;
}
