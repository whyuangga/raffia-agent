/**
 * Manage DSH plugins from chat: search, install, enable/disable, reload, uninstall.
 *
 * Same approval rule as skills: Full access runs directly (the user chose to manage the PC by chat),
 * Read-only / Workspace show the "Butuh izin" card. The plugin manager is registered by the server;
 * without one (RAFFIA_DISABLE_PLUGINS, tests) these tools are not offered to the model.
 */
import type { InstalledPlugin, ToolResult, UiLang } from "@raffia/shared";
import type { ToolSchema } from "./llm.js";
import type { PluginManager } from "./plugins.js";
import type { ToolContext } from "./tools.js";
import { approveManage } from "./skills.js";
import { errMsg, pick } from "./i18n.js";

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
        "Cari plugin DeepSeek Harness (DSH) yang bisa dipasang di Raffia (npm keyword dsh-plugin, atau repo GitHub bertopik dsh-plugin), dan/atau lihat plugin yang sudah terpasang. Plugin menambah tool baru untuk agent.",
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
        "Pasang plugin DSH ke Raffia dari npm (nama@versi), GitHub (owner/repo, owner/repo/path#ref, URL), atau folder lokal. Plugin adalah KODE yang langsung jalan di mesin pengguna — pasang hanya yang diminta/disetujui pengguna. Mode Full access: langsung; mode lain: minta persetujuan. Tool baru dari plugin bisa dipakai di langkah berikutnya.",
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
const STATE_EN: Record<InstalledPlugin["state"], string> = {
  active: "active",
  pending: "needs DSH services",
  failed: "failed to load",
  disabled: "off",
  invalid: "not a DSH plugin",
};

function describe(p: InstalledPlugin, lang?: UiLang): string {
  const tools = p.tools.filter((t) => !t.conflict).map((t) => t.name);
  const state = (lang === "en" ? STATE_EN : STATE)[p.state];
  return (
    `- ${p.name} v${p.version} [${state} · ${p.source === "builtin" ? pick(lang, "bawaan", "built-in") : p.source}${p.sourceSpec && p.sourceSpec !== p.name ? ` · ${p.sourceSpec}` : ""}]` +
    `${tools.length ? ` tools: ${tools.join(", ")}` : ""}${p.description ? ` — ${p.description.slice(0, 160)}` : ""}${p.error ? ` (error: ${p.error.split("\n")[0].slice(0, 160)})` : ""}`
  );
}

async function resolvePlugin(pm: PluginManager, raw: string, lang?: UiLang): Promise<InstalledPlugin | string> {
  const q = raw.trim();
  const all = await pm.list();
  const exact = all.find((p) => p.name === q) ?? all.find((p) => p.name.toLowerCase() === q.toLowerCase());
  if (exact) return exact;
  const partial = all.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()) || p.sourceSpec === q);
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) return pick(lang, `Nama "${q}" ambigu: ${partial.map((p) => p.name).join(", ")}`, `The name "${q}" is ambiguous: ${partial.map((p) => p.name).join(", ")}`);
  const names = all.map((p) => p.name).join(", ");
  return pick(lang, `Plugin "${q}" tidak terpasang. Terpasang: ${names || "(belum ada)"}`, `Plugin "${q}" is not installed. Installed: ${names || "(none yet)"}`);
}

export async function runPluginTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const pm = manager;
  const L = (id: string, en: string) => pick(ctx.lang, id, en);
  const desc = (p: InstalledPlugin) => describe(p, ctx.lang);
  if (!pm) return { output: L("Sistem plugin dimatikan di server (RAFFIA_DISABLE_PLUGINS).", "The plugin system is turned off on the server (RAFFIA_DISABLE_PLUGINS).") };
  try {
    switch (name) {
      case "find_plugins": {
        const query = String(args.query ?? "").trim();
        const installed = await pm.list();
        const lines = [`${L("Terpasang", "Installed")} (${installed.length}):`, ...(installed.length ? installed.map(desc) : [L("(belum ada)", "(none yet)")])];
        if (query) {
          const source = args.source === "github" ? "github" : "npm";
          const r = await pm.search(query, 0, source);
          lines.push("", L(`Hasil ${source} untuk "${query}" (${r.total}):`, `${source} results for "${query}" (${r.total}):`));
          if (r.notice) lines.push(`(${r.notice})`);
          for (const it of r.items.slice(0, 15)) {
            lines.push(
              `- install_plugin spec="${it.installSpec}"${it.installed ? L(" (sudah terpasang)", " (already installed)") : ""} — ${it.name} v${it.version}` +
                `${it.description ? `: ${it.description.slice(0, 160)}` : ""}${it.weeklyDownloads !== undefined ? ` · ${it.weeklyDownloads}/${L("minggu", "week")}` : ""}${
                  it.stars !== undefined ? ` · ★${it.stars}` : ""
                }`
            );
          }
          if (!r.items.length) lines.push(L("(tidak ada hasil — coba kata kunci lain atau source github)", "(no results — try other keywords or source github)"));
        }
        return { output: lines.join("\n") };
      }
      case "install_plugin": {
        const spec = String(args.spec ?? "").trim();
        if (!spec) return { output: L("spec wajib diisi.", "spec is required.") };
        const ok = await approveManage(
          ctx,
          "install_plugin",
          "install",
          { spec },
          `Pasang plugin ${spec}? Plugin adalah kode yang langsung jalan dengan akses penuh di mesin ini (npm/git install, lalu dimuat ke Raffia).`
        );
        if (!ok.ok) return { output: "denied" in ok && ok.denied ? L("Pengguna menolak pemasangan plugin.", "The user declined installing the plugin.") : ok.output };
        const p = await pm.install(spec);
        const tools = p.tools.filter((t) => !t.conflict).map((t) => t.name);
        return {
          output:
            `${L("Plugin terpasang", "Plugin installed")}:\n${desc(p)}` +
            (p.state === "active" && tools.length ? `\n${L(`Tool baru sudah bisa dipakai: ${tools.join(", ")}.`, `New tools are ready to use: ${tools.join(", ")}.`)}` : "") +
            (p.state === "pending"
              ? `\n${L(`Belum aktif: butuh service DSH yang tidak ada di Raffia (${p.missingServices.join(", ")}).`, `Not active yet: it needs DSH services that Raffia doesn't have (${p.missingServices.join(", ")}).`)}`
              : ""),
        };
      }
      case "set_plugin": {
        const action = String(args.action ?? "");
        if (!["enable", "disable", "reload", "uninstall"].includes(action)) return { output: L("action harus enable, disable, reload, atau uninstall.", "action must be enable, disable, reload or uninstall.") };
        const found = await resolvePlugin(pm, String(args.name ?? ""), ctx.lang);
        if (typeof found === "string") return { output: found };
        const p = found;
        if (action === "uninstall" && p.source === "builtin") return { output: L(`${p.name} adalah plugin bawaan — tidak bisa dicopot, hanya bisa dinonaktifkan.`, `${p.name} is a built-in plugin — it cannot be uninstalled, only turned off.`) };
        if (action === "enable" && p.enabled) return { output: `${L(`${p.name} sudah aktif.`, `${p.name} is already on.`)}\n${desc(p)}` };
        if (action === "disable" && !p.enabled) return { output: L(`${p.name} sudah nonaktif.`, `${p.name} is already off.`) };
        const label = { enable: "Aktifkan", disable: "Nonaktifkan", reload: p.source === "npm" || p.source === "github" ? "Perbarui" : "Muat ulang", uninstall: "Copot" }[action];
        const ok = await approveManage(ctx, "set_plugin", action, { name: p.name }, `${label} plugin ${p.name}?`);
        if (!ok.ok) return { output: ok.output };
        if (action === "uninstall") {
          await pm.uninstall(p.name);
          return { output: L(`${p.name} dicopot; tool-nya tidak tersedia lagi.`, `${p.name} uninstalled; its tools are no longer available.`) };
        }
        const r = action === "reload" ? await pm.refresh(p.name) : await pm.update(p.name, { enabled: action === "enable" });
        const done = { enable: L("Diaktifkan", "Turned on"), disable: L("Dinonaktifkan", "Turned off"), reload: L("Dimuat ulang", "Reloaded"), uninstall: "" }[action];
        return { output: r ? `${done}.\n${desc(r)}` : L(`${p.name} tidak ditemukan.`, `${p.name} not found.`) };
      }
    }
  } catch (e) {
    return { output: pick(ctx.lang, `${name} gagal: ${errMsg(e, ctx.lang)}`, `${name} failed: ${errMsg(e, ctx.lang)}`) };
  }
  return { output: `Unknown tool: ${name}` };
}
