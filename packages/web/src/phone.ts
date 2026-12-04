/**
 * Phone access helpers: the link inside the QR code shown in Settings → Phone access, and reading it back
 * (the phone app's scanner, or a phone browser that opened the link from its camera app).
 *
 * The link is the server address with the Access Token in the URL fragment, e.g.
 *   http://100.101.2.3:8787/#raffia-token=abc123
 * The fragment never leaves the browser (not sent to the server, not in its logs).
 */
import qrcode from "qrcode-generator";

export const TOKEN_PARAM = "raffia-token";

/** http://host:port[/#raffia-token=…] */
export function connectLink(url: string, token: string): string {
  const base = url.trim().replace(/\/+$/, "");
  const tok = token.trim();
  return tok ? `${base}/#${TOKEN_PARAM}=${encodeURIComponent(tok)}` : `${base}/`;
}

/**
 * Server address + token from a scanned QR / pasted link; null when it is not a Raffia server link.
 * `strict` (camera scans): a QR from Raffia always has the token or an explicit port, so other QR codes
 * around the house (websites, menus, payment) are ignored instead of replacing the saved server.
 */
export function parseConnectLink(text: string, opts: { strict?: boolean } = {}): { url: string; token: string } | null {
  const raw = text.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  const hash = new URLSearchParams(u.hash.replace(/^#/, ""));
  const token = (hash.get(TOKEN_PARAM) ?? "").trim();
  if (opts.strict && !token && !u.port) return null;
  // The server lives at the root: drop any path / query / fragment
  return { url: u.origin, token };
}

/**
 * A phone browser opened the QR link: keep the token (same server, so no Server URL needed) and remove it
 * from the address bar / history. Returns true when a token was taken.
 */
export function takeTokenFromLocation(save: (token: string) => void, loc: Location = window.location, hist: History = window.history): boolean {
  if (!loc.hash.includes(`${TOKEN_PARAM}=`)) return false;
  const params = new URLSearchParams(loc.hash.replace(/^#/, ""));
  const token = (params.get(TOKEN_PARAM) ?? "").trim();
  params.delete(TOKEN_PARAM);
  const rest = params.toString();
  try {
    hist.replaceState(hist.state, "", `${loc.pathname}${loc.search}${rest ? `#${rest}` : ""}`);
  } catch {
    /* ignore */
  }
  if (!token) return false;
  save(token);
  return true;
}

/** QR code as an SVG path (1 unit per module, quiet zone included). */
export function qrPath(text: string, margin = 4): { size: number; d: string } {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const parts: string[] = [];
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.isDark(r, c)) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && qr.isDark(r, c)) c++;
      parts.push(`M${start + margin} ${r + margin}h${c - start}v1h-${c - start}z`);
    }
  }
  return { size: n + margin * 2, d: parts.join("") };
}
