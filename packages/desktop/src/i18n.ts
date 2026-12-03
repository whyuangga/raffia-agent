/**
 * Desktop strings (tray, dialogs, splash/error pages) in Indonesian or English.
 *
 * Follows the language chosen in the app (Settings → General → Language, read from the window's localStorage).
 * When that is Auto, it follows the Windows display language: Indonesian Windows → Indonesian, anything else → English.
 */
export type Lang = "id" | "en";

let lang: Lang = "id";

/** "id", "id-ID", "in" → Indonesian; everything else → English (same rule as the web UI's Auto). */
export function langFromLocale(locale: string | undefined | null): Lang {
  return /^(id|in)([-_]|$)/i.test(String(locale ?? "").trim()) ? "id" : "en";
}

/** The app's stored choice ("id" | "en" | null = Auto) wins over the system locale. */
export function resolveLang(stored: unknown, systemLocale: string): Lang {
  return stored === "id" || stored === "en" ? stored : langFromLocale(systemLocale);
}

export function setLang(l: Lang): boolean {
  const changed = l !== lang;
  lang = l;
  return changed;
}

export function getLang(): Lang {
  return lang;
}

/** Pick the Indonesian or English text. */
export function L(id: string, en: string): string {
  return lang === "en" ? en : id;
}
