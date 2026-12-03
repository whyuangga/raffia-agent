/**
 * MCP server catalog: a curated list of popular servers (one click in Settings → MCP → +)
 * and a search over the official MCP Registry (registry.modelcontextprotocol.io).
 *
 * Every Indonesian text here has an English sibling (descriptionEn / labelEn / noteEn); the web UI picks one.
 */
import type { McpCatalogItem, McpKeyValue, McpRegistryItem, McpRegistryResult, McpTemplate, McpTemplateField, McpTransport } from "@raffia/shared";

type CatalogEntry = Omit<McpCatalogItem, "added">;

const tokenField = (o: Partial<McpTemplateField> & { label: string; labelEn: string }): McpTemplateField => ({
  key: "token",
  kind: "header",
  name: "Authorization",
  template: "Bearer {value}",
  secret: true,
  required: true,
  ...o,
});

/** Popular servers, checked against each vendor's own docs (Dec 2026). */
export const MCP_CATALOG: CatalogEntry[] = [
  {
    id: "framer",
    name: "Framer",
    category: "design",
    transport: "http",
    url: "https://mcp.framer.com/mcp",
    auth: "oauth",
    color: "#0055FF",
    description: "Buat & edit halaman, layout, komponen, dan CMS di project Framer kamu. Perubahan tetap di project sampai di-publish.",
    descriptionEn: "Create and edit pages, layouts, components and CMS in your Framer projects. Changes stay in the project until you publish.",
    note: "Login dengan akun Framer. Tempel link project Framer di chat.",
    noteEn: "Sign in with your Framer account. Paste the Framer project link in the chat.",
    homepage: "https://www.framer.com/mcp/",
  },
  {
    id: "figma-desktop",
    name: "Figma (Desktop)",
    category: "design",
    transport: "http",
    url: "http://127.0.0.1:3845/mcp",
    auth: "none",
    color: "#A259FF",
    description: "Konteks desain dari file Figma (komponen, variabel, layout) lewat server MCP lokal aplikasi Figma Desktop.",
    descriptionEn: "Design context from Figma files (components, variables, layout) through the Figma Desktop app's local MCP server.",
    note: "Butuh aplikasi Figma Desktop dengan server MCP desktop diaktifkan (Dev Mode). Server Figma online hanya menerima aplikasi yang disetujui Figma.",
    noteEn: "Needs the Figma Desktop app with its desktop MCP server turned on (Dev Mode). Figma's online server only accepts apps Figma has approved.",
    homepage: "https://help.figma.com/hc/en-us/articles/32132100833559",
  },
  {
    id: "webflow",
    name: "Webflow",
    category: "design",
    transport: "http",
    url: "https://mcp.webflow.com/mcp",
    auth: "oauth",
    color: "#146EF5",
    description: "Kelola site Webflow: elemen, komponen, style, variabel, halaman, CMS, aset, dan publish.",
    descriptionEn: "Manage Webflow sites: elements, components, styles, variables, pages, CMS, assets and publishing.",
    note: "Login dengan akun Webflow lalu pilih site yang boleh diakses. Fitur yang butuh kanvas (seleksi, snapshot) perlu Webflow Designer terbuka dengan MCP Bridge App. Workspace EU: ganti URL ke mcp.eu.webflow.com.",
    noteEn: "Sign in with your Webflow account and pick the sites it may access. Canvas features (selection, snapshots) need the Webflow Designer open with the MCP Bridge App. EU workspaces: change the URL to mcp.eu.webflow.com.",
    homepage: "https://developers.webflow.com/mcp/reference/getting-started",
  },
  {
    id: "notion",
    name: "Notion",
    category: "work",
    transport: "http",
    url: "https://mcp.notion.com/mcp",
    auth: "oauth",
    color: "#191919",
    description: "Cari, baca, dan edit halaman & database di workspace Notion.",
    descriptionEn: "Search, read and edit pages and databases in your Notion workspace.",
    homepage: "https://developers.notion.com/docs/get-started-with-mcp",
  },
  {
    id: "linear",
    name: "Linear",
    category: "work",
    transport: "http",
    url: "https://mcp.linear.app/mcp",
    auth: "oauth",
    color: "#5E6AD2",
    description: "Cari, buat, dan perbarui issue, project, dan komentar Linear.",
    descriptionEn: "Find, create and update Linear issues, projects and comments.",
    homepage: "https://linear.app/docs/mcp",
  },
  {
    id: "atlassian",
    name: "Atlassian (Jira & Confluence)",
    category: "work",
    transport: "http",
    url: "https://mcp.atlassian.com/v2/mcp",
    auth: "oauth",
    color: "#0052CC",
    description: "Cari, buat, dan perbarui issue Jira serta halaman Confluence (juga Compass & Loom) dengan izin akunmu.",
    descriptionEn: "Search, create and update Jira issues and Confluence pages (plus Compass and Loom) with your account's permissions.",
    note: "Butuh situs Atlassian Cloud. Kalau login ditolak, admin organisasi mungkin perlu mengizinkan domain aplikasi di Atlassian Administration → Rovo → Rovo MCP server.",
    noteEn: "Needs an Atlassian Cloud site. If sign-in is refused, an org admin may need to allow the app's domain in Atlassian Administration → Rovo → Rovo MCP server.",
    homepage: "https://github.com/atlassian/atlassian-mcp-server",
  },
  {
    id: "github",
    name: "GitHub",
    category: "dev",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "token",
    color: "#24292F",
    description: "Repo, issue, pull request, Actions, dan kode di GitHub (server resmi GitHub).",
    descriptionEn: "Repos, issues, pull requests, Actions and code on GitHub (GitHub's official server).",
    note: "Butuh Personal Access Token GitHub (login OAuth GitHub hanya untuk aplikasi terdaftar).",
    noteEn: "Needs a GitHub Personal Access Token (GitHub's OAuth sign-in only works for registered apps).",
    fields: [
      tokenField({
        label: "Personal Access Token GitHub",
        labelEn: "GitHub Personal Access Token",
        placeholder: "github_pat_…",
        helpUrl: "https://github.com/settings/personal-access-tokens/new",
      }),
    ],
    homepage: "https://github.com/github/github-mcp-server",
  },
  {
    id: "supabase",
    name: "Supabase",
    category: "dev",
    transport: "http",
    url: "https://mcp.supabase.com/mcp",
    auth: "oauth",
    color: "#3ECF8E",
    description: "Kelola project Supabase: tabel, SQL, migrasi, log, dan lainnya.",
    descriptionEn: "Manage Supabase projects: tables, SQL, migrations, logs and more.",
    note: "Jangan sambungkan ke data produksi. Tambah ?read_only=true di URL untuk mode baca saja.",
    noteEn: "Don't connect it to production data. Add ?read_only=true to the URL for read-only mode.",
    homepage: "https://supabase.com/docs/guides/getting-started/mcp",
  },
  {
    id: "sentry",
    name: "Sentry",
    category: "dev",
    transport: "http",
    url: "https://mcp.sentry.dev/mcp",
    auth: "oauth",
    color: "#362D59",
    description: "Cari error, analisis performa, dan triase issue Sentry.",
    descriptionEn: "Search errors, analyze performance and triage Sentry issues.",
    homepage: "https://mcp.sentry.dev/",
  },
  {
    id: "stripe",
    name: "Stripe",
    category: "dev",
    transport: "http",
    url: "https://mcp.stripe.com",
    auth: "oauth",
    color: "#635BFF",
    description: "Pelanggan, pembayaran, produk, dan dokumentasi Stripe.",
    descriptionEn: "Stripe customers, payments, products and documentation.",
    homepage: "https://docs.stripe.com/mcp",
  },
  {
    id: "neon",
    name: "Neon",
    category: "dev",
    transport: "http",
    url: "https://mcp.neon.tech/mcp",
    auth: "oauth",
    color: "#00E599",
    description: "Kelola database Postgres di Neon: project, branch, skema, dan jalankan SQL.",
    descriptionEn: "Manage Postgres databases on Neon: projects, branches, schema, and run SQL.",
    note: "Jangan sambungkan ke database produksi. Saat login bisa pilih baca saja (hapus centang Allow writes), atau tambah ?readonly=true di URL.",
    noteEn: "Don't connect it to production databases. You can choose read-only when signing in (untick Allow writes), or add ?readonly=true to the URL.",
    homepage: "https://neon.com/docs/ai/neon-mcp-server",
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    category: "dev",
    transport: "http",
    url: "https://huggingface.co/mcp",
    auth: "optional",
    color: "#FFD21E",
    description: "Cari model, dataset, Spaces, dan paper di Hugging Face Hub.",
    descriptionEn: "Search models, datasets, Spaces and papers on the Hugging Face Hub.",
    fields: [
      tokenField({
        label: "Token Hugging Face (opsional)",
        labelEn: "Hugging Face token (optional)",
        placeholder: "hf_…",
        required: false,
        helpUrl: "https://huggingface.co/settings/tokens",
      }),
    ],
    homepage: "https://huggingface.co/settings/mcp",
  },
  {
    id: "cloudflare-docs",
    name: "Cloudflare Docs",
    category: "docs",
    transport: "http",
    url: "https://docs.mcp.cloudflare.com/mcp",
    auth: "none",
    color: "#F38020",
    description: "Cari dokumentasi Cloudflare (Workers, Pages, R2, D1, …). Gratis, tanpa login.",
    descriptionEn: "Search Cloudflare documentation (Workers, Pages, R2, D1, …). Free, no sign-in.",
    homepage: "https://github.com/cloudflare/mcp-server-cloudflare",
  },
  {
    id: "firebase",
    name: "Firebase",
    category: "local",
    transport: "stdio",
    command: "npx",
    args: ["-y", "firebase-tools@latest", "mcp"],
    auth: "none",
    color: "#FFCA28",
    description: "Kelola project Firebase: Auth, Firestore, Storage, Hosting, Remote Config, dan lainnya.",
    descriptionEn: "Manage Firebase projects: Auth, Firestore, Storage, Hosting, Remote Config and more.",
    note: "Jalan di PC ini, butuh Node.js (npx). Memakai login Firebase CLI: jalankan npx -y firebase-tools@latest login, atau minta agent memakai tool firebase_login.",
    noteEn: "Runs on this PC, needs Node.js (npx). Uses your Firebase CLI sign-in: run npx -y firebase-tools@latest login, or ask the agent to use the firebase_login tool.",
    homepage: "https://firebase.google.com/docs/ai-assistance/mcp-server",
  },
  {
    id: "chrome-devtools",
    name: "Chrome DevTools",
    category: "local",
    transport: "stdio",
    command: "npx",
    args: ["-y", "chrome-devtools-mcp@latest"],
    auth: "none",
    color: "#4285F4",
    description: "Debug halaman web di Chrome: konsol, network, performa, screenshot.",
    descriptionEn: "Debug web pages in Chrome: console, network, performance, screenshots.",
    note: "Jalan di PC ini, butuh Node.js (npx) dan Google Chrome.",
    noteEn: "Runs on this PC, needs Node.js (npx) and Google Chrome.",
    homepage: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
  },
  {
    id: "filesystem",
    name: "Filesystem",
    category: "local",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "{dir}"],
    auth: "none",
    color: "#64748B",
    description: "Baca, tulis, cari, dan edit file di folder yang kamu izinkan.",
    descriptionEn: "Read, write, search and edit files in the folders you allow.",
    note: "Jalan di PC ini, butuh Node.js (npx).",
    noteEn: "Runs on this PC, needs Node.js (npx).",
    fields: [
      {
        key: "dir",
        kind: "arg",
        name: "dir",
        label: "Folder yang diizinkan",
        labelEn: "Allowed folder",
        default: "{workspace}",
        required: true,
      },
    ],
    homepage: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
  },
  {
    id: "memory",
    name: "Memory (knowledge graph)",
    category: "local",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    auth: "none",
    color: "#8B5CF6",
    description: "Ingatan berbentuk knowledge graph (entitas & relasi) yang disimpan di PC ini.",
    descriptionEn: "Knowledge-graph memory (entities and relations) stored on this PC.",
    note: "Jalan di PC ini, butuh Node.js (npx).",
    noteEn: "Runs on this PC, needs Node.js (npx).",
    homepage: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
  },
  {
    id: "sequential-thinking",
    name: "Sequential Thinking",
    category: "local",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    auth: "none",
    color: "#0EA5E9",
    description: "Bantu agent memecah masalah rumit jadi langkah berpikir yang bisa direvisi.",
    descriptionEn: "Helps the agent break hard problems into revisable thinking steps.",
    note: "Jalan di PC ini, butuh Node.js (npx).",
    noteEn: "Runs on this PC, needs Node.js (npx).",
    homepage: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
  },
  {
    id: "everything",
    name: "Everything (tes)",
    category: "local",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-everything"],
    auth: "none",
    color: "#94A3B8",
    description: "Server contoh resmi yang mencoba semua fitur MCP. Cocok untuk mengetes koneksi.",
    descriptionEn: "The official reference server that exercises every MCP feature. Good for testing the connection.",
    note: "Jalan di PC ini, butuh Node.js (npx).",
    noteEn: "Runs on this PC, needs Node.js (npx).",
    homepage: "https://github.com/modelcontextprotocol/servers/tree/main/src/everything",
  },
];

export function catalogEntry(id: string): CatalogEntry | undefined {
  return MCP_CATALOG.find((c) => c.id === id);
}

/** Catalog items matching a query (name, id, description, category). */
export function searchCatalog(query: string): CatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return MCP_CATALOG;
  return MCP_CATALOG.filter((c) =>
    [c.id, c.name, c.description, c.descriptionEn, c.category].some((s) => s.toLowerCase().includes(q))
  );
}

// ---------------------------------------------------------------------------
// Official MCP Registry
// ---------------------------------------------------------------------------

export const MCP_REGISTRY_URL = "https://registry.modelcontextprotocol.io";

/** RAFFIA_MCP_REGISTRY_URL points the search at another registry with the same API (a company sub-registry or a mirror). */
export function registryBase(): string {
  const env = process.env.RAFFIA_MCP_REGISTRY_URL?.trim();
  return env && /^https?:\/\//i.test(env) ? env : MCP_REGISTRY_URL;
}

interface RegInput {
  name?: string;
  description?: string;
  value?: string;
  default?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  format?: string;
  type?: string;
  valueHint?: string;
  variables?: Record<string, RegInput>;
}

interface RegRemote {
  type?: string;
  url?: string;
  headers?: RegInput[];
  variables?: Record<string, RegInput>;
}

interface RegPackage {
  registryType?: string;
  identifier?: string;
  version?: string;
  runtimeHint?: string;
  transport?: { type?: string; url?: string };
  packageArguments?: RegInput[];
  runtimeArguments?: RegInput[];
  environmentVariables?: RegInput[];
}

interface RegServer {
  name?: string;
  title?: string;
  description?: string;
  version?: string;
  websiteUrl?: string;
  repository?: { url?: string };
  remotes?: RegRemote[];
  packages?: RegPackage[];
}

const slugKey = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "_").toLowerCase() || "value";
const PLACEHOLDER = /\{([A-Za-z0-9_.-]+)\}/g;
const HAS_PLACEHOLDER = /\{[A-Za-z0-9_.-]+\}/;

/** "Bearer {api_key}" → template "Bearer {value}" + a field. */
function headerFields(headers: RegInput[] | undefined, fixed: McpKeyValue[], fields: McpTemplateField[]): void {
  for (const h of headers ?? []) {
    if (!h.name) continue;
    const raw = h.value ?? "";
    const vars = [...raw.matchAll(PLACEHOLDER)].map((m) => m[1]);
    if (raw && vars.length === 0) {
      fixed.push({ name: h.name, value: raw, secret: Boolean(h.isSecret) });
      continue;
    }
    const template = vars.length === 1 ? raw.replace(PLACEHOLDER, "{value}") : "{value}";
    fields.push({
      key: `h_${slugKey(h.name)}`,
      kind: "header",
      name: h.name,
      label: h.description || h.name,
      template,
      secret: h.isSecret ?? /auth|token|key|secret/i.test(h.name),
      required: Boolean(h.isRequired),
      ...(h.default ? { default: h.default } : {}),
    });
  }
}

function remoteTemplate(s: RegServer, r: RegRemote): McpTemplate | string {
  const transport: McpTransport = r.type === "sse" ? "sse" : "http";
  let url = r.url ?? "";
  if (!/^https?:\/\//i.test(url)) return "URL server tidak valid";
  const headers: McpKeyValue[] = [];
  const fields: McpTemplateField[] = [];
  const vars = [...url.matchAll(PLACEHOLDER)].map((m) => m[1]);
  for (const v of vars) {
    const info = r.variables?.[v];
    fields.push({
      key: slugKey(v),
      kind: "arg",
      name: v,
      label: info?.description || v,
      required: info?.isRequired ?? true,
      secret: Boolean(info?.isSecret),
      ...(info?.default ? { default: info.default } : {}),
    });
    url = url.replace(`{${v}}`, `{${slugKey(v)}}`);
  }
  headerFields(r.headers, headers, fields);
  return {
    name: s.title || shortName(s.name ?? ""),
    transport,
    url,
    headers,
    fields,
    description: s.description,
    homepage: s.websiteUrl || s.repository?.url,
    registryName: s.name,
  };
}

function argValue(a: RegInput): string | null {
  return a.value ?? a.default ?? null;
}

function packageTemplate(s: RegServer, p: RegPackage): { template: McpTemplate; runtime: McpRegistryItem["runtime"] } | string {
  if ((p.transport?.type ?? "stdio") !== "stdio") return "Paket ini bukan server stdio";
  const id = p.identifier ?? "";
  if (!id) return "Paket tanpa nama";
  const fields: McpTemplateField[] = [];
  const env: McpKeyValue[] = [];
  const args: string[] = [];
  let command: string;
  let runtime: McpRegistryItem["runtime"];
  switch (p.registryType) {
    case "npm":
      command = "npx";
      runtime = "node";
      args.push("-y", p.version ? `${id}@${p.version}` : id);
      break;
    case "pypi":
      command = "uvx";
      runtime = "python";
      args.push(p.version ? `${id}==${p.version}` : id);
      break;
    case "oci":
      command = "docker";
      runtime = "docker";
      args.push("run", "-i", "--rm");
      for (const e of p.environmentVariables ?? []) if (e.name) args.push("-e", e.name);
      args.push(id.includes(":") || !p.version ? id : `${id}:${p.version}`);
      break;
    default:
      return `Jenis paket ${p.registryType ?? "?"} belum didukung`;
  }
  for (const a of p.packageArguments ?? []) {
    const fixed = argValue(a);
    const flag = a.type === "named" && a.name ? a.name : null;
    if (fixed !== null && !HAS_PLACEHOLDER.test(fixed)) {
      if (flag) args.push(flag);
      args.push(fixed);
      continue;
    }
    if (!a.isRequired) continue;
    const key = slugKey(a.valueHint || a.name || `arg${fields.length + 1}`);
    fields.push({
      key,
      kind: "arg",
      name: key,
      label: a.description || a.valueHint || a.name || key,
      required: true,
      secret: Boolean(a.isSecret),
      ...(a.format === "filepath" ? { default: "{workspace}" } : {}),
    });
    if (flag) args.push(flag);
    args.push(`{${key}}`);
  }
  for (const e of p.environmentVariables ?? []) {
    if (!e.name) continue;
    const fixed = e.value ?? null;
    if (fixed && !HAS_PLACEHOLDER.test(fixed)) {
      env.push({ name: e.name, value: fixed, secret: Boolean(e.isSecret) });
      continue;
    }
    fields.push({
      key: `e_${slugKey(e.name)}`,
      kind: "env",
      name: e.name,
      label: e.description || e.name,
      secret: e.isSecret ?? /token|key|secret|password/i.test(e.name),
      required: Boolean(e.isRequired),
      ...(e.default ? { default: e.default } : {}),
    });
  }
  return {
    runtime,
    template: {
      name: s.title || shortName(s.name ?? ""),
      transport: "stdio",
      command,
      args,
      env,
      fields,
      description: s.description,
      homepage: s.websiteUrl || s.repository?.url,
      registryName: s.name,
    },
  };
}

/** "io.github.owner/my-server" → "my-server" */
export function shortName(name: string): string {
  return name.split("/").pop() || name;
}

/** Map one registry entry to something Raffia can add (remote servers first, then npm / PyPI / Docker packages). */
export function registryItem(s: RegServer): Omit<McpRegistryItem, "added"> {
  const base = {
    id: s.name ?? "",
    title: s.title || shortName(s.name ?? ""),
    description: s.description ?? "",
    version: s.version ?? "",
    ...(s.websiteUrl ? { websiteUrl: s.websiteUrl } : {}),
    ...(s.repository?.url ? { repositoryUrl: s.repository.url } : {}),
  };
  const remotes = [...(s.remotes ?? [])].sort((a, b) => (a.type === "streamable-http" ? -1 : 0) - (b.type === "streamable-http" ? -1 : 0));
  let reason = "";
  for (const r of remotes) {
    const t = remoteTemplate(s, r);
    if (typeof t !== "string") return { ...base, template: t };
    reason = t;
  }
  const order = ["npm", "pypi", "oci"];
  const pkgs = [...(s.packages ?? [])].sort((a, b) => order.indexOf(a.registryType ?? "") - order.indexOf(b.registryType ?? ""));
  for (const p of pkgs) {
    const t = packageTemplate(s, p);
    if (typeof t !== "string") return { ...base, template: t.template, runtime: t.runtime };
    reason = t;
  }
  return { ...base, template: null, reason: reason || "Tidak ada cara pemasangan yang didukung" };
}

const registryCache = new Map<string, { at: number; value: Omit<McpRegistryResult, "items"> & { items: Omit<McpRegistryItem, "added">[] } }>();

/** Search the official MCP Registry (latest versions only). */
export async function searchRegistry(
  query: string,
  cursor?: string,
  fetchImpl: typeof fetch = fetch
): Promise<Omit<McpRegistryResult, "items"> & { items: Omit<McpRegistryItem, "added">[] }> {
  const key = `${query}\u0000${cursor ?? ""}`;
  const hit = registryCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.value;
  const u = new URL("v0/servers", registryBase().replace(/\/?$/, "/"));
  if (query.trim()) u.searchParams.set("search", query.trim());
  u.searchParams.set("limit", "30");
  u.searchParams.set("version", "latest");
  if (cursor) u.searchParams.set("cursor", cursor);
  const res = await fetchImpl(u, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw new Error(`MCP Registry HTTP ${res.status}`);
  const body = (await res.json()) as { servers?: { server?: RegServer; _meta?: Record<string, { status?: string }> }[]; metadata?: { nextCursor?: string } };
  const items = (body.servers ?? [])
    .filter((e) => e.server?.name && e._meta?.["io.modelcontextprotocol.registry/official"]?.status !== "deleted")
    .map((e) => registryItem(e.server!));
  const value = { items, ...(body.metadata?.nextCursor ? { nextCursor: body.metadata.nextCursor } : {}) };
  registryCache.set(key, { at: Date.now(), value });
  return value;
}

/** For tests */
export function _clearRegistryCache(): void {
  registryCache.clear();
}
