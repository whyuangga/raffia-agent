/**
 * Manage DSH plugins from chat: search, install, enable/disable, reload, uninstall.
 *
 * Same approval rule as skills: Full access runs directly (the user chose to manage the PC by chat),
 * Read-only / Workspace show the "Butuh izin" card. The plugin manager is registered by the server;
 * without one (RUNE_DISABLE_PLUGINS, tests) these tools are not offered to the model.
 */
import type { InstalledPlugin, ToolResult } from "@rune/shared";
import type { ToolSchema } from "./llm.js";
import type { PluginManager } from "./plugins.js";
import type { ToolContext } from "./tools.js";
import { approveManage } from "./skills.js";

let manager: PluginManager | null = null;

/** Called by the server with its PluginManager (null = plugin system off). */
export function setChatPluginManager(pm: PluginManager | null): void {
  manager = pm;
}

export function chatPluginManager(): PluginManager | null {
  return manager;
}

export const PLUGIN_TOOL_NAMES = ["find_plugins", "install_plugin", "set_plugin"] as const;
export const PLUGIN_TOOLS_CONCURRENCY_SAFE = ["find_plugins"];

export const pluginToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "find_plugins",
      description:
        "Cari plugin DeepSeek Harness (DSH) yang bisa dipasang di Rune (npm keyword dsh-plugin, atau repo GitHub bertopik dsh-plugin), dan/atau lihat plugin yang sudah terpasang. Plugin menambah tool baru untuk agent.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Kata kunci, mis. \"git\", \"memory\", \"database\". Kosong = tampilkan plugin terpasang saja." },
          source: { type: "string", enum: ["npm", "github"], description: "Default npm" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "install_plugin",
      description:
        "Pasang plugin DSH ke Rune dari npm (nama@versi), GitHub (owner/repo, owner/repo/path#ref, URL), atau folder lokal. Plugin adalah KODE yang langsung jalan di mesin pengguna — pasang hanya yang diminta/disetujui pengguna. Mode Full access: langsung; mode lain: minta persetujuan. Tool baru dari plugin bisa dipakai di langkah berikutnya.",
      parameters: {
        type: "object",
        properties: {
          spec: { type: "string", description: "Mis. dsh-hello-tool, @scope/nama@1.2.0, owner/repo, https://github.com/o/r/tree/main/packages/x, /path/ke/plugin" },
        },
        required: ["spec"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_plugin",
      description:
        "Aktifkan, nonaktifkan, muat ulang/perbarui (reload), atau copot plugin terpasang. Mode Full access: langsung; mode lain: minta persetujuan. Plugin bawaan tidak bisa dicopot.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Nama paket plugin (lihat find_plugins tanpa query)" },
          action: { type: "string", enum: ["enable", "disable", "reload", "uninstall"] },
        },
        required: ["name", "action"],
      },
    },
  },
];

const STATE: Record<InstalledPlugin["state"], string> = {
  active: "aktif",
  pending: "butuh service DSH",
  failed: "gagal dimuat",
  disabled: "nonaktif",
  invalid: "bukan plugin DSH",
};

function describe(p: InstalledPlugin): string {
  const tools = p.tools.filter((t) => !t.conflict).map((t) => t.name);
  return (
    `- ${p.name} v${p.version} [${STATE[p.state]} · ${p.source === "builtin" ? "bawaan" : p.source}${p.sourceSpec && p.sourceSpec !== p.name ? ` · ${p.sourceSpec}` : ""}]` +
    `${tools.length ? ` tools: ${tools.join(", ")}` : ""}${p.description ? ` — ${p.description.slice(0, 160)}` : ""}${p.error ? ` (error: ${p.error.split("\n")[0].slice(0, 160)})` : ""}`
  );
}

async function resolvePlugin(pm: PluginManager, raw: string): Promise<InstalledPlugin | string> {
  const q = raw.trim();
  const all = await pm.list();
  const exact = all.find((p) => p.name === q) ?? all.find((p) => p.name.toLowerCase() === q.toLowerCase());
  if (exact) return exact;
  const partial = all.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()) || p.sourceSpec === q);
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) return `Nama "${q}" ambigu: ${partial.map((p) => p.name).join(", ")}`;
  return `Plugin "${q}" tidak terpasang. Terpasang: ${all.map((p) => p.name).join(", ") || "(belum ada)"}`;
}

export async function runPluginTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const pm = manager;
  if (!pm) return { output: "Sistem plugin dimatikan di server (RUNE_DISABLE_PLUGINS)." };
  try {
    switch (name) {
      case "find_plugins": {
        const query = String(args.query ?? "").trim();
        const installed = await pm.list();
        const lines = [`Terpasang (${installed.length}):`, ...(installed.length ? installed.map(describe) : ["(belum ada)"])];
        if (query) {
          const source = args.source === "github" ? "github" : "npm";
          const r = await pm.search(query, 0, source);
          lines.push("", `Hasil ${source} untuk "${query}" (${r.total}):`);
          if (r.notice) lines.push(`(${r.notice})`);
          for (const it of r.items.slice(0, 15)) {
            lines.push(
              `- install_plugin spec="${it.installSpec}"${it.installed ? " (sudah terpasang)" : ""} — ${it.name} v${it.version}` +
                `${it.description ? `: ${it.description.slice(0, 160)}` : ""}${it.weeklyDownloads !== undefined ? ` · ${it.weeklyDownloads}/minggu` : ""}${
                  it.stars !== undefined ? ` · ★${it.stars}` : ""
                }`
            );
          }
          if (!r.items.length) lines.push("(tidak ada hasil — coba kata kunci lain atau source github)");
        }
        return { output: lines.join("\n") };
      }
      case "install_plugin": {
        const spec = String(args.spec ?? "").trim();
        if (!spec) return { output: "spec wajib diisi." };
        const ok = await approveManage(
          ctx,
          "install_plugin",
          "install",
          { spec },
          `Pasang plugin ${spec}? Plugin adalah kode yang langsung jalan dengan akses penuh di mesin ini (npm/git install, lalu dimuat ke Rune).`
        );
        if (!ok.ok) return { output: ok.output === "Pengguna menolak." ? "Pengguna menolak pemasangan plugin." : ok.output };
        const p = await pm.install(spec);
        const tools = p.tools.filter((t) => !t.conflict).map((t) => t.name);
        return {
          output:
            `Plugin terpasang:\n${describe(p)}` +
            (p.state === "active" && tools.length ? `\nTool baru sudah bisa dipakai: ${tools.join(", ")}.` : "") +
            (p.state === "pending" ? `\nBelum aktif: butuh service DSH yang tidak ada di Rune (${p.missingServices.join(", ")}).` : ""),
        };
      }
      case "set_plugin": {
        const action = String(args.action ?? "");
        if (!["enable", "disable", "reload", "uninstall"].includes(action)) return { output: "action harus enable, disable, reload, atau uninstall." };
        const found = await resolvePlugin(pm, String(args.name ?? ""));
        if (typeof found === "string") return { output: found };
        const p = found;
        if (action === "uninstall" && p.source === "builtin") return { output: `${p.name} adalah plugin bawaan — tidak bisa dicopot, hanya bisa dinonaktifkan.` };
        if (action === "enable" && p.enabled) return { output: `${p.name} sudah aktif.\n${describe(p)}` };
        if (action === "disable" && !p.enabled) return { output: `${p.name} sudah nonaktif.` };
        const label = { enable: "Aktifkan", disable: "Nonaktifkan", reload: p.source === "npm" || p.source === "github" ? "Perbarui" : "Muat ulang", uninstall: "Copot" }[action];
        const ok = await approveManage(ctx, "set_plugin", action, { name: p.name }, `${label} plugin ${p.name}?`);
        if (!ok.ok) return { output: ok.output };
        if (action === "uninstall") {
          await pm.uninstall(p.name);
          return { output: `${p.name} dicopot; tool-nya tidak tersedia lagi.` };
        }
        const r = action === "reload" ? await pm.refresh(p.name) : await pm.update(p.name, { enabled: action === "enable" });
        return { output: r ? `${label}: selesai.\n${describe(r)}` : `${p.name} tidak ditemukan.` };
      }
    }
  } catch (e) {
    return { output: `${name} gagal: ${(e as Error)?.message ?? String(e)}` };
  }
  return { output: `Unknown tool: ${name}` };
}
