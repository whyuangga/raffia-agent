/**
 * Manage MCP servers from chat: list/search (built-in catalog + MCP Registry), add, enable/disable, reconnect, remove.
 *
 * Same approval rule as skills and plugins: Full access runs directly, Read-only / Workspace show the "Butuh izin" card.
 * Offered to the model only when the MCP manager is running.
 */
import type { McpServerInfo, McpServerInput, McpTemplate, ToolResult } from "@raffia/shared";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";
import { getMcp } from "./mcp.js";
import { catalogEntry, searchCatalog, searchRegistry, shortName } from "./mcp_catalog.js";
import { approveManage } from "./skills.js";
import { errMsg, pick } from "./i18n.js";

export const MCP_TOOL_NAMES = ["find_mcp_servers", "add_mcp_server", "set_mcp_server"] as const;
export const MCP_TOOLS_CONCURRENCY_SAFE = ["find_mcp_servers"];

export const mcpToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "find_mcp_servers",
      description:
        "Lihat server MCP yang sudah tersambung ke Raffia (status + jumlah tool), dan/atau cari server MCP untuk ditambahkan: katalog bawaan Raffia (Framer, Webflow, Notion, Linear, Atlassian, GitHub, Supabase, Neon, Firebase, …) atau MCP Registry resmi.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Kata kunci, mis. \"framer\", \"database\". Kosong = hanya server terpasang (+ daftar katalog)." },
          source: { type: "string", enum: ["catalog", "registry"], description: "Default catalog; registry = cari di MCP Registry resmi" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_mcp_server",
      description:
        "Tambahkan server MCP ke Raffia: dari katalog (catalog_id), dari MCP Registry (registry_name), atau manual (url untuk server remote, atau command + args untuk server lokal). " +
        "Server lokal menjalankan KODE di PC pengguna — tambahkan hanya yang diminta pengguna. Mode Full access: langsung; mode lain: minta persetujuan. " +
        "Server yang butuh login (OAuth) mengembalikan link login untuk pengguna. Tool baru bisa dipakai di langkah berikutnya.",
      parameters: {
        type: "object",
        properties: {
          catalog_id: { type: "string", description: "Id dari katalog bawaan, mis. framer, webflow, notion, github, firebase" },
          registry_name: { type: "string", description: "Nama server di MCP Registry, mis. com.notion/mcp" },
          values: { type: "object", description: "Nilai isian katalog/registry (mis. { \"token\": \"…\" }); kunci = key field", additionalProperties: { type: "string" } },
          name: { type: "string", description: "Nama tampilan (manual)" },
          url: { type: "string", description: "URL server remote (Streamable HTTP / SSE)" },
          transport: { type: "string", enum: ["http", "sse", "stdio"] },
          command: { type: "string", description: "Server lokal: perintah, mis. npx" },
          args: { type: "array", items: { type: "string" }, description: "Server lokal: argumen, mis. [\"-y\", \"chrome-devtools-mcp@latest\"]" },
          env: { type: "object", additionalProperties: { type: "string" }, description: "Server lokal: environment variable" },
          headers: { type: "object", additionalProperties: { type: "string" }, description: "Server remote: header HTTP (mis. Authorization)" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_mcp_server",
      description: "Aktifkan, nonaktifkan, sambung ulang (reconnect), logout (lupakan login OAuth), atau hapus server MCP. Mode Full access: langsung; mode lain: minta persetujuan.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Nama atau id server (lihat find_mcp_servers)" },
          action: { type: "string", enum: ["enable", "disable", "reconnect", "logout", "remove"] },
        },
        required: ["name", "action"],
      },
    },
  },
];

const STATUS_ID: Record<McpServerInfo["status"], string> = {
  disabled: "nonaktif",
  idle: "belum tersambung",
  connecting: "menyambung…",
  connected: "tersambung",
  needs_auth: "perlu login",
  error: "error",
};
const STATUS_EN: Record<McpServerInfo["status"], string> = {
  disabled: "off",
  idle: "not connected",
  connecting: "connecting…",
  connected: "connected",
  needs_auth: "needs sign-in",
  error: "error",
};

function describe(s: McpServerInfo, lang: ToolContext["lang"]): string {
  const st = (lang === "en" ? STATUS_EN : STATUS_ID)[s.status];
  const where = s.transport === "stdio" ? `${s.command} ${s.args.join(" ")}`.trim() : s.url;
  const tools = s.tools.filter((t) => t.enabled).map((t) => t.callName);
  return (
    `- ${s.name} [id ${s.id} · ${st} · ${s.transport} · ${where}]` +
    (tools.length ? ` ${tools.length} tools: ${tools.slice(0, 30).join(", ")}${tools.length > 30 ? ", …" : ""}` : "") +
    (s.error ? ` (error: ${s.error.slice(0, 200)})` : "")
  );
}

const kvList = (o: unknown) =>
  o && typeof o === "object" && !Array.isArray(o)
    ? Object.entries(o as Record<string, unknown>)
        .filter(([, v]) => typeof v === "string")
        .map(([name, value]) => ({ name, value: value as string }))
    : undefined;

function strValues(o: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (o && typeof o === "object" && !Array.isArray(o)) for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (typeof v === "string") out[k] = v;
  return out;
}

export async function runMcpTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const mcp = getMcp();
  const L = (id: string, en: string) => pick(ctx.lang, id, en);
  if (!mcp) return { output: L("MCP dimatikan di server (RAFFIA_DISABLE_MCP).", "MCP is turned off on the server (RAFFIA_DISABLE_MCP).") };
  try {
    switch (name) {
      case "find_mcp_servers": {
        const query = String(args.query ?? "").trim();
        const servers = mcp.state().servers;
        const lines = [`${L("Server MCP terpasang", "Installed MCP servers")} (${servers.length}):`, ...(servers.length ? servers.map((s) => describe(s, ctx.lang)) : [L("(belum ada)", "(none yet)")])];
        if (args.source === "registry" && query) {
          const r = await searchRegistry(query);
          lines.push("", L(`MCP Registry untuk "${query}" (${r.items.length}):`, `MCP Registry for "${query}" (${r.items.length}):`));
          for (const it of r.items.slice(0, 15)) {
            const how = it.template ? (it.template.transport === "stdio" ? `${it.template.command} (${it.runtime ?? "local"})` : it.template.url) : `✗ ${it.reason ?? ""}`;
            const need = (it.template?.fields ?? []).filter((f) => f.required).map((f) => f.key);
            lines.push(
              `- add_mcp_server registry_name="${it.id}"${need.length ? ` values={${need.map((k) => `"${k}": …`).join(", ")}}` : ""} — ${it.title} v${it.version}: ${it.description.slice(0, 160)} [${how}]`
            );
          }
          if (!r.items.length) lines.push(L("(tidak ada hasil)", "(no results)"));
        } else {
          const items = searchCatalog(query);
          lines.push("", L(`Katalog Raffia${query ? ` untuk "${query}"` : ""} (${items.length}):`, `Raffia catalog${query ? ` for "${query}"` : ""} (${items.length}):`));
          for (const c of items) {
            const added = servers.some((s) => s.catalogId === c.id);
            const need = (c.fields ?? []).filter((f) => f.required).map((f) => f.key);
            lines.push(
              `- add_mcp_server catalog_id="${c.id}"${need.length ? ` values={${need.map((k) => `"${k}": …`).join(", ")}}` : ""}${added ? L(" (sudah ditambahkan)", " (already added)") : ""} — ${c.name}: ${
                ctx.lang === "en" ? c.descriptionEn : c.description
              } [${c.auth === "oauth" ? "OAuth login" : c.auth === "token" ? "token" : c.transport === "stdio" ? "local" : "no login"}]`
            );
          }
          if (query && !items.length) lines.push(L("(tidak ada di katalog — coba source registry)", "(not in the catalog — try source registry)"));
        }
        return { output: lines.join("\n") };
      }

      case "add_mcp_server": {
        let input: McpServerInput;
        const values = strValues(args.values);
        const catalogId = String(args.catalog_id ?? "").trim();
        const registryName = String(args.registry_name ?? "").trim();
        if (catalogId) {
          const c = catalogEntry(catalogId);
          if (!c) return { output: L(`Katalog tidak punya "${catalogId}". Lihat find_mcp_servers.`, `The catalog has no "${catalogId}". See find_mcp_servers.`) };
          input = mcp.fromTemplate({ ...c, catalogId: c.id, description: ctx.lang === "en" ? c.descriptionEn : c.description }, values, ctx.lang);
        } else if (registryName) {
          const r = await searchRegistry(registryName);
          const it = r.items.find((i) => i.id === registryName) ?? r.items.find((i) => i.id.toLowerCase() === registryName.toLowerCase());
          if (!it) return { output: L(`"${registryName}" tidak ditemukan di MCP Registry.`, `"${registryName}" was not found in the MCP Registry.`) };
          if (!it.template) return { output: L(`${it.title} tidak bisa ditambahkan otomatis: ${it.reason ?? "?"}`, `${it.title} cannot be added automatically: ${it.reason ?? "?"}`) };
          input = mcp.fromTemplate(it.template as McpTemplate, values, ctx.lang);
        } else {
          const url = typeof args.url === "string" ? args.url.trim() : "";
          const command = typeof args.command === "string" ? args.command.trim() : "";
          if (!url && !command) return { output: L("Isi catalog_id, registry_name, url, atau command.", "Provide catalog_id, registry_name, url or command.") };
          input = {
            ...(typeof args.name === "string" && args.name.trim() ? { name: args.name.trim() } : {}),
            transport: args.transport === "sse" ? "sse" : command ? "stdio" : "http",
            ...(url ? { url } : {}),
            ...(command ? { command, args: Array.isArray(args.args) ? args.args.map(String) : [] } : {}),
            ...(kvList(args.env) ? { env: kvList(args.env) } : {}),
            ...(kvList(args.headers) ? { headers: kvList(args.headers) } : {}),
          };
        }
        const where = input.transport === "stdio" ? `${input.command} ${(input.args ?? []).join(" ")}`.trim() : input.url ?? "";
        const label = input.name ?? (registryName ? shortName(registryName) : where);
        const ok = await approveManage(
          ctx,
          "add_mcp_server",
          "add",
          { name: label, where },
          input.transport === "stdio"
            ? `Tambah server MCP ${label}? Server lokal menjalankan perintah ini di PC: ${where}`
            : `Tambah server MCP ${label} (${where})?`
        );
        if (!ok.ok) return { output: "denied" in ok && ok.denied ? L("Pengguna menolak menambah server MCP.", "The user declined adding the MCP server.") : ok.output };
        const r = await mcp.add(input);
        const s = r.server;
        if (s.status === "needs_auth") {
          return {
            output:
              `${L("Server ditambahkan, tapi perlu login dulu", "Server added, but it needs sign-in first")}:\n${describe(s, ctx.lang)}\n` +
              (r.authUrl
                ? L(
                    `Berikan link login ini ke pengguna (buka di PC yang menjalankan Raffia): ${r.authUrl}\nAtau: Settings → MCP → ${s.name} → Login.`,
                    `Give the user this sign-in link (open it on the PC running Raffia): ${r.authUrl}\nOr: Settings → MCP → ${s.name} → Login.`
                  )
                : L(`Minta pengguna membuka Settings → MCP lalu klik Login di ${s.name}.`, `Ask the user to open Settings → MCP and click Login on ${s.name}.`)),
          };
        }
        if (s.status === "error") return { output: `${L("Server ditambahkan, tapi gagal tersambung", "Server added, but it failed to connect")}:\n${describe(s, ctx.lang)}` };
        return { output: `${L("Server MCP ditambahkan & tersambung", "MCP server added and connected")}:\n${describe(s, ctx.lang)}\n${L("Tool-nya bisa dipakai di langkah berikutnya.", "Its tools can be used from the next step.")}` };
      }

      case "set_mcp_server": {
        const action = String(args.action ?? "");
        if (!["enable", "disable", "reconnect", "logout", "remove"].includes(action)) {
          return { output: L("action harus enable, disable, reconnect, logout, atau remove.", "action must be enable, disable, reconnect, logout or remove.") };
        }
        const q = String(args.name ?? "");
        const rec = mcp.find(q);
        if (!rec) {
          const names = mcp.state().servers.map((s) => s.name).join(", ");
          return { output: L(`Server MCP "${q}" tidak ada. Terpasang: ${names || "(belum ada)"}`, `There is no MCP server "${q}". Installed: ${names || "(none yet)"}`) };
        }
        if (action === "enable" && rec.enabled) return { output: `${L(`${rec.name} sudah aktif.`, `${rec.name} is already on.`)}\n${describe(mcp.info(rec.id), ctx.lang)}` };
        if (action === "disable" && !rec.enabled) return { output: L(`${rec.name} sudah nonaktif.`, `${rec.name} is already off.`) };
        const verb = { enable: "Aktifkan", disable: "Nonaktifkan", reconnect: "Sambung ulang", logout: "Logout dari", remove: "Hapus" }[action];
        const ok = await approveManage(ctx, "set_mcp_server", action, { name: rec.name }, `${verb} server MCP ${rec.name}?`);
        if (!ok.ok) return { output: ok.output };
        if (action === "remove") {
          await mcp.remove(rec.id);
          return { output: L(`${rec.name} dihapus; tool-nya tidak tersedia lagi.`, `${rec.name} removed; its tools are no longer available.`) };
        }
        const r =
          action === "logout"
            ? { server: await mcp.logout(rec.id) }
            : action === "reconnect"
              ? await mcp.connect(rec.id)
              : await mcp.update(rec.id, { enabled: action === "enable" });
        const done = { enable: L("Diaktifkan", "Turned on"), disable: L("Dinonaktifkan", "Turned off"), reconnect: L("Disambung ulang", "Reconnected"), logout: L("Logout selesai", "Signed out"), remove: "" }[action];
        const login = "authUrl" in r && r.authUrl ? `\n${L("Perlu login", "Sign-in needed")}: ${r.authUrl}` : "";
        return { output: `${done}.\n${describe(r.server, ctx.lang)}${login}` };
      }
    }
  } catch (e) {
    return { output: pick(ctx.lang, `${name} gagal: ${errMsg(e, ctx.lang)}`, `${name} failed: ${errMsg(e, ctx.lang)}`) };
  }
  return { output: `Unknown tool: ${name}` };
}
