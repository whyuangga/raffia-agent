/**
 * Safety rules of the browser plugin:
 * - blocked sites the agent may never open, read or act on (default: Indonesian internet banking);
 * - card numbers are masked as •••• before anything reaches the model;
 * - passwords and one-time codes are typed by the user, never by the agent ("Ambil alih sebentar").
 */
/** Default blocked sites: Indonesian internet banking. The user can edit the list in Settings. */
export declare const DEFAULT_BLOCKED_HOSTS: string[];
export declare const MASK = "\u2022\u2022\u2022\u2022";
/** Host of a URL, lower-case; "" for about:blank, data:, chrome:// and broken URLs. */
export declare function hostOf(url: string): string;
/** The blocked entry that matches this host (the host itself or a parent domain), or null. */
export declare function blockedBy(host: string, blocked: string[]): string | null;
/** Clean up a user-entered host list: lower-case, no scheme/path/"www.", no duplicates. */
export declare function cleanHosts(list: unknown[]): string[];
/** Luhn checksum: true for plausible payment-card numbers (13–19 digits). */
export declare function luhn(digits: string): boolean;
/** Replace card numbers in free text (spaces or dashes between groups allowed) with ••••. */
export declare function maskCards(text: string): string;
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
export declare function secretFieldReason(f: FieldInfo): "password" | "otp" | null;
