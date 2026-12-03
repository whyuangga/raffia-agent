import type { AccentTheme } from "@raffia/shared";

/**
 * Per-accent brand assets (packages/web/public/assets/favicon_<accent>*).
 * Each set shares the same Raffia mark (braided-rope R), recolored to the accent:
 *   primal #F42992 · abyssal #E03A3E · chaos #3B82F6
 */
export function accentIconSet(accent: AccentTheme) {
  const base = `/assets/favicon_${accent}`;
  return {
    svg: `${base}.svg`,
    ico: `${base}.ico`,
    png16: `${base}-16.png`,
    png32: `${base}-32.png`,
    png48: `${base}-48.png`,
    png180: `${base}-180.png`,
    png512: `${base}-512.png`,
  };
}

/** Swap every <link> icon in <head> to the given accent's set. */
export function applyAccentIcons(accent: AccentTheme): void {
  const set = accentIconSet(accent);
  const map: Record<string, string> = {
    "fav-svg": set.svg,
    "fav-32": set.png32,
    "fav-16": set.png16,
    "fav-ico": set.ico,
    "fav-apple": set.png180,
  };
  for (const [id, href] of Object.entries(map)) {
    const el = document.getElementById(id) as HTMLLinkElement | null;
    if (el && el.getAttribute("href") !== href) el.setAttribute("href", href);
  }
}
