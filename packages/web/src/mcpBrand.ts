import { BRAND_ICONS, type BrandIcon } from "./brandIcons";

/** Catalog presets → brand glyph. A preset that is listed with `null` (or not listed) keeps the letter badge. */
const CATALOG_ICON: Record<string, string | null> = {
  framer: "framer",
  "figma-desktop": "figma",
  notion: "notion",
  linear: "linear",
  github: "github",
  supabase: "supabase",
  sentry: "sentry",
  stripe: "stripe",
  huggingface: "huggingface",
  "cloudflare-docs": "cloudflare",
  "chrome-devtools": "googlechrome",
  // Reference servers published by the Model Context Protocol project.
  filesystem: "modelcontextprotocol",
  memory: "modelcontextprotocol",
  "sequential-thinking": "modelcontextprotocol",
  everything: "modelcontextprotocol",
  // No glyph available (or not the publisher's own mark): letter badge.
  context7: null,
  deepwiki: null,
  "microsoft-learn": null,
  playwright: null,
};

/** Other names that clearly mean a brand (domains, npm scopes, registry namespaces). */
const ALIASES: Record<string, string> = {
  githubcopilot: "github",
  hf: "huggingface",
  postgres: "postgresql",
  chrome: "googlechrome",
  googlechrome: "googlechrome",
  chromedevtools: "googlechrome",
  atlassiancom: "atlassian",
  mongodbatlas: "mongodb",
  gcp: "googlecloud",
  googledrive: "googledrive",
  gdrive: "googledrive",
  gcal: "googlecalendar",
};

const brand = (key: string | null | undefined): BrandIcon | null => {
  if (!key) return null;
  const k = ALIASES[key] ?? key;
  return BRAND_ICONS[k] ?? null;
};

/** Labels that never identify a brand on their own. */
const NOISE = new Set([
  "mcp", "api", "www", "app", "server", "servers", "remote", "sse", "com", "io", "ai", "dev", "net", "org", "so", "sh",
  "co", "cloud", "run", "workers", "localhost", "official",
]);

function hostTokens(url: string | undefined): string[] {
  if (!url) return [];
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return [];
  }
  if (/^[\d.]+$/.test(host) || host === "localhost") return [];
  // Only the registrable name (the label before the TLD) counts: mcp.notion.com → notion.
  // Sub-domains are ignored so e.g. notion.example.com does not get the Notion mark.
  const labels = host.split(".");
  const main = labels.length >= 2 ? labels[labels.length - 2] : labels[0];
  return [main.replace(/[^a-z0-9]/g, "")];
}

/** Registry names: com.notion/mcp → notion; io.github.upstash/context7 → upstash. */
function registryTokens(id: string | undefined): string[] {
  if (!id) return [];
  const [ns] = id.toLowerCase().split("/");
  const parts = ns.split(".");
  if (parts[0] === "io" && parts[1] === "github" && parts[2]) return [parts[2].replace(/[^a-z0-9]/g, "")];
  return parts.filter((p) => !NOISE.has(p)).map((p) => p.replace(/[^a-z0-9]/g, ""));
}

/** npm scopes in a stdio command: @supabase/mcp-server-supabase → supabase. */
function scopeTokens(args: string[] | undefined): string[] {
  const out: string[] = [];
  for (const a of args ?? []) {
    const m = /^@([a-z0-9-]+)\//i.exec(a);
    if (m) out.push(m[1].toLowerCase().replace(/[^a-z0-9]/g, ""));
  }
  return out;
}

/** A server name that is just the brand (e.g. "framer", "Notion MCP", "supabase-server"). */
function nameToken(name: string | undefined): string[] {
  if (!name) return [];
  const n = name
    .toLowerCase()
    .replace(/\b(mcp|server|remote|official)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
  return n ? [n] : [];
}

export interface BrandHint {
  catalogId?: string;
  url?: string;
  /** Registry server name, e.g. com.notion/mcp */
  registryId?: string;
  args?: string[];
  name?: string;
}

/** The brand glyph for a server, or null for the letter badge. Only exact, unambiguous matches count. */
export function brandIconFor(h: BrandHint): BrandIcon | null {
  if (h.catalogId && h.catalogId in CATALOG_ICON) return brand(CATALOG_ICON[h.catalogId]);
  for (const tokens of [hostTokens(h.url), registryTokens(h.registryId), scopeTokens(h.args), nameToken(h.name)]) {
    for (const t of tokens) {
      const b = brand(t);
      if (b) return b;
    }
  }
  return null;
}

/** Dark glyph on light badges (e.g. Hugging Face yellow), white otherwise. */
export function glyphColor(bg: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(bg.trim());
  if (!m) return "#fff";
  const n = parseInt(m[1], 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.45 ? "#111" : "#fff";
}
