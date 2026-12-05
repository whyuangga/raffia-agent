/**
 * Safety rules of the browser plugin:
 * - blocked sites the agent may never open, read or act on (default: Indonesian internet banking);
 * - card numbers are masked as •••• before anything reaches the model;
 * - passwords and one-time codes are typed by the user, never by the agent ("Ambil alih sebentar").
 */

/** Default blocked sites: Indonesian internet banking. The user can edit the list in Settings. */
export const DEFAULT_BLOCKED_HOSTS = [
  "klikbca.com",
  "bca.co.id",
  "bri.co.id",
  "bankmandiri.co.id",
  "bni.co.id",
  "btn.co.id",
  "bankbsi.co.id",
  "cimbniaga.co.id",
  "danamon.co.id",
  "permatabank.com",
  "ocbc.id",
  "jenius.com",
  "maybank.co.id",
];

export const MASK = "••••";

/** Host of a URL, lower-case; "" for about:blank, data:, chrome:// and broken URLs. */
export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase() : "";
  } catch {
    return "";
  }
}

/** The blocked entry that matches this host (the host itself or a parent domain), or null. */
export function blockedBy(host: string, blocked: string[]): string | null {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!h) return null;
  return blocked.find((b) => h === b || h.endsWith(`.${b}`)) ?? null;
}

/** Clean up a user-entered host list: lower-case, no scheme/path/"www.", no duplicates. */
export function cleanHosts(list: unknown[]): string[] {
  const out = new Set<string>();
  for (const v of list) {
    if (typeof v !== "string") continue;
    let s = v.trim().toLowerCase();
    if (!s || s.startsWith("#")) continue;
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/^\*\./, "").replace(/^www\./, "");
    if (/^[a-z0-9.-]+$/.test(s) && (s.includes(".") || s === "localhost")) out.add(s);
  }
  return [...out];
}

/** Luhn checksum: true for plausible payment-card numbers (13–19 digits). */
export function luhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Replace card numbers in free text (spaces or dashes between groups allowed) with ••••. */
export function maskCards(text: string): string {
  return text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, (m) => (luhn(m.replace(/[ -]/g, "")) ? MASK : m));
}

/** Attributes of a form field, as read in the page. */
export interface FieldInfo {
  tag: string;
  type: string;
  autocomplete: string;
  name: string;
  id: string;
  label: string;
}

/**
 * Why the agent must not type into this field, or null. Passwords and one-time codes (OTP, SMS / e-mail /
 * authenticator codes) are always entered by the user through handoff.
 */
export function secretFieldReason(f: FieldInfo): "password" | "otp" | null {
  const type = f.type.toLowerCase();
  const ac = f.autocomplete.toLowerCase();
  if (type === "password" || ac.includes("current-password") || ac.includes("new-password")) return "password";
  if (ac.includes("one-time-code")) return "otp";
  const words = `${f.name} ${f.id} ${f.label}`.toLowerCase();
  if (/(?<![a-z])(otp|totp|2fa|mfa)(?![a-z])|one[\s_-]?time|verification[\s_-]?code|verify[\s_-]?code|kode[\s_-]?(verifikasi|otp|keamanan)|security[\s_-]?code/.test(words)) return "otp";
  return null;
}
