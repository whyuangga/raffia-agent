/**
 * Set Raffia up from chat (plan items 24 + 27): providers (with API keys typed right in the chat, several keys per
 * provider) and settings (server settings, plus the ones the app keeps: model, language, theme, access mode, …).
 *
 * "Jangan memperketat Raffia": nothing is blocked. Approval follows the access mode like skills/plugins/MCP
 * (Full access runs directly, the other modes show the "Butuh izin" card). A key typed in chat is masked in the
 * chat once it is saved. Every change says what it changed and can be undone ("batalkan" → action undo).
 */
import type {
  AccessMode,
  BuiltinSettingsPatch,
  ClientSettingChange,
  ConfigEffect,
  ProviderInfo,
  ProviderKeyMode,
  ToolResult,
} from "@raffia/shared";
import { ACCESS_MODES, MAX_PROVIDER_KEYS, PROVIDER_PRESETS } from "@raffia/shared";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";
import type { RaffiaStore } from "./db.js";
import {
  ENV_PROVIDER_ID,
  ProviderInputError,
  addProviderKey,
  createProvider,
  deleteProvider,
  listProviders,
  maskKey,
  recordProviderStatus,
  removeProviderKey,
  resolveProvider,
  testProviderEndpoint,
  updateProvider,
} from "./providers.js";
import { DEFAULT_SETTINGS, getSettings, publicSettings, updateSettings } from "./settings.js";
import { memoryState, setMemoryConfig } from "./memory.js";
import { approveManage } from "./skills.js";
import { errMsg, localize, pick } from "./i18n.js";

export const PROVIDER_TOOL = "manage_provider";
export const SETTING_TOOL = "change_setting";
export const CONFIG_TOOL_NAMES = [PROVIDER_TOOL, SETTING_TOOL] as const;
/** Only looking (list / get) runs together with other looking tools */
export function configToolConcurrencySafe(name: string, args: Record<string, unknown>): boolean {
  const a = String(args.action ?? "");
  return (name === PROVIDER_TOOL && a === "list") || (name === SETTING_TOOL && a === "get");
}

let store: RaffiaStore | null = null;
let fetchImpl: typeof fetch = fetch;
export function setConfigToolStore(s: RaffiaStore | null, f?: typeof fetch): void {
  store = s;
  if (f) fetchImpl = f;
}
export function configToolsEnabled(): boolean {
  return store !== null;
}

const SECTIONS = ["agent", "web", "shell", "voice", "pc"] as const;
type Section = (typeof SECTIONS)[number];
/** Secret settings (stored, never shown back) */
const SECRET_KEYS: Record<string, Section> = {
  braveApiKey: "web",
  tavilyApiKey: "web",
  parallelApiKey: "web",
  keenableApiKey: "web",
  exaApiKey: "web",
  groqApiKey: "voice",
};
const CLIENT_KEYS = ["model", "language", "theme", "accessMode", "autoOpen", "notify"] as const;

export const configToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: PROVIDER_TOOL,
      description:
        "Manage Raffia's AI model providers from the chat (Settings → Models). action: list = providers + models + key count; " +
        "add = add a provider (name + base_url, or preset: openrouter/openai/deepseek/anthropic/gemini/groq/mistral/xai/together/ollama/lmstudio); it is tested right away and the provider's models are listed; " +
        "update = change name/base_url/api_key/models/key_mode/enabled; remove = delete; test = test the connection; " +
        "add_key = add a spare API key to the same provider (several keys take turns on the SAME model when one is rate-limited/refused; max 20); remove_key = delete one key (key_label or id). " +
        "An API key may come straight from the user's chat message: after saving, Raffia masks it in the chat. Never repeat a full key in your reply. " +
        "After add: pick models with update + models (what the user asked for, or ask when unsure), then switch the chat model with change_setting key=model if asked.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "add", "update", "remove", "test", "add_key", "remove_key"] },
          provider: { type: "string", description: "Name or id of an existing provider (update/remove/test/add_key/remove_key)" },
          preset: { type: "string", description: "add: preset id (fills base_url and name)" },
          name: { type: "string" },
          base_url: { type: "string", description: "OpenAI-compatible endpoint up to /v1" },
          api_key: { type: "string", description: "API key (add/update: the main key; add_key: an extra key)" },
          key_label: { type: "string", description: "Key name, e.g. \"Work account\" (add_key) or the key to delete (remove_key)" },
          models: { type: "array", items: { type: "string" }, description: "Model IDs shown in the model picker (replaces the list)" },
          add_models: { type: "array", items: { type: "string" }, description: "update: add these models to the existing list" },
          key_mode: { type: "string", enum: ["order", "round"], description: "order = switch key when one hits a limit; round = take turns evenly" },
          enabled: { type: "boolean" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: SETTING_TOOL,
      description:
        "Read or change Raffia's settings from the chat. action: get = current values (no key = all); set = change one setting; undo = revert the last change made from this chat. " +
        "Server keys: <section>.<name>, sections agent/web/shell/voice/pc, e.g. agent.maxSteps, agent.autoCompact, agent.compactAt, agent.compactMode (summarize|drop|summarize_drop), agent.compactKeepTurns (0 = automatic), agent.compactAsk (ask first), " +
        "agent.contextWindow (null = automatic per model), agent.compactProviderId + agent.compactModel (a separate summarizer model), agent.planProviderId + agent.planModel (a separate model for Mode Rencana), agent.subagents, agent.subagentEdits, agent.goalMaxRounds, agent.goalMaxTokens (null = no limit), " +
        "agent.testCheck, agent.afterEditCommand (command run automatically after AI edits files, '' = off), agent.afterEditTest (run workspace tests automatically after AI edits files), agent.parallelTools, agent.temperature, agent.maxTokens, " +
        "web.searchProvider (duckduckgo|parallel|keenable|brave|tavily|exa|searxng), web.maxResults, shell.timeoutMs, shell.confirmEach, voice.language, pc.enabled, memory.enabled, memory.autoSave; " +
        "search API keys: web.braveApiKey/web.tavilyApiKey/web.exaApiKey/web.parallelApiKey/web.keenableApiKey, voice.groqApiKey. " +
        "App keys: model (value = model ID, provider = provider name; applies to the next message), language (id|en|auto), theme (light|dark), accessMode (read-only|workspace-write|danger-full-access), autoOpen (open result files automatically), notify (notifications). " +
        "Tell the user what changed (old → new).",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set", "undo"] },
          key: { type: "string", description: "e.g. agent.maxSteps, model, language" },
          value: { description: "New value (number, true/false, text, list, or null for the default)" },
          provider: { type: "string", description: "key=model: name or id of that model's provider" },
        },
        required: ["action"],
      },
    },
  },
];

// ---------- providers ----------

function findProvider(all: ProviderInfo[], q: string): ProviderInfo | undefined {
  const want = q.trim().toLowerCase();
  if (!want) return undefined;
  return all.find((p) => p.id.toLowerCase() === want) ?? all.find((p) => p.name.toLowerCase() === want) ?? all.find((p) => p.name.toLowerCase().includes(want));
}

const strList = (v: unknown): string[] | undefined => {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === "string" && v.trim()) return v.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  return undefined;
};
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function describeProvider(p: ProviderInfo, lang: ToolContext["lang"]): string {
  const keys = (p.hasApiKey ? 1 : 0) + (p.extraKeys?.length ?? 0);
  const models = p.models.length ? p.models.slice(0, 30).join(", ") + (p.models.length > 30 ? ` (+${p.models.length - 30})` : "") : pick(lang, "belum ada model dipilih", "no models picked yet");
  const status = !p.enabled ? pick(lang, "nonaktif", "off") : p.status === "ok" ? "ok" : p.status === "error" ? pick(lang, "gagal", "failed") : pick(lang, "belum dites", "not tested");
  return `- ${p.name} (id ${p.id}) · ${p.baseUrl} · ${pick(lang, `${keys} key`, `${keys} key(s)`)}${keys > 1 ? ` (${p.keyMode === "round" ? pick(lang, "bergiliran", "taking turns") : pick(lang, "berurutan", "in order")})` : ""} · ${status}\n  ${pick(lang, "Model", "Models")}: ${models}`;
}

const REFRESH_PROVIDERS: ConfigEffect = { refresh: ["providers"] };

async function testAndList(id: string, lang: ToolContext["lang"]): Promise<string> {
  const s = store!;
  let r;
  try {
    r = resolveProvider(s, id);
  } catch (e) {
    return pick(lang, `Tes tidak jalan: ${errMsg(e, lang)}`, `Test didn't run: ${errMsg(e, lang)}`);
  }
  const res = await testProviderEndpoint(r.baseUrl, r.apiKey, fetchImpl);
  recordProviderStatus(s, id, res);
  if (!res.ok) return pick(lang, `Tes sambungan gagal: ${res.error ?? "?"}`, `Connection test failed: ${localize(res.error ?? "?", "en")}`);
  const list = res.models.length
    ? res.models.slice(0, 80).join(", ") + (res.models.length > 80 ? pick(lang, ` … (+${res.models.length - 80} lagi)`, ` … (+${res.models.length - 80} more)`) : "")
    : pick(lang, "(provider tidak memberi daftar model)", "(the provider gave no model list)");
  return pick(lang, `Tes sambungan OK (${res.latencyMs ?? 0} ms). Model yang tersedia (${res.models.length}): ${list}`, `Connection test OK (${res.latencyMs ?? 0} ms). Available models (${res.models.length}): ${list}`);
}

async function providerTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const s = store!;
  const lang = ctx.lang;
  const L = (id: string, en: string) => pick(lang, id, en);
  const action = str(args.action);
  const all = listProviders(s);
  if (action === "list") {
    if (!all.length) return { output: L("Belum ada provider. Tambahkan dengan action add.", "No providers yet. Add one with action add.") };
    return { output: all.map((p) => describeProvider(p, lang)).join("\n") };
  }

  const apiKey = str(args.api_key);
  const secrets = apiKey ? [apiKey] : undefined;
  const keyMode = args.key_mode === "round" || args.key_mode === "order" ? (args.key_mode as ProviderKeyMode) : undefined;

  if (action === "add") {
    const preset = PROVIDER_PRESETS.find((p) => p.id === str(args.preset).toLowerCase() || p.name.toLowerCase() === str(args.preset).toLowerCase());
    const name = str(args.name) || preset?.name || "";
    const baseUrl = str(args.base_url) || preset?.baseUrl || "";
    if (!name || !baseUrl) return { output: L("Isi name dan base_url (atau preset) untuk menambah provider.", "Give name and base_url (or a preset) to add a provider.") };
    const ok = await approveManage(ctx, PROVIDER_TOOL, "add", { name, base_url: baseUrl }, L(`Tambah provider ${name}?`, `Add provider ${name}?`));
    if (!ok.ok) return { output: ok.output };
    let created: ProviderInfo;
    try {
      created = createProvider(s, {
        name,
        baseUrl,
        apiKey,
        kind: preset?.id ?? "custom",
        models: strList(args.models) ?? [],
        ...(keyMode ? { keyMode } : {}),
      });
    } catch (e) {
      return { output: e instanceof ProviderInputError ? localize(e.message, lang ?? "id") : errMsg(e, lang) };
    }
    const test = await testAndList(created.id, lang);
    const head = L(
      `Provider ${created.name} ditambahkan (id ${created.id}${apiKey ? `, key ${maskKey(apiKey)}` : ""}).`,
      `Provider ${created.name} added (id ${created.id}${apiKey ? `, key ${maskKey(apiKey)}` : ""}).`
    );
    const next = created.models.length ? "" : L("\nBelum ada model dipilih: pakai update + models.", "\nNo models picked yet: use update + models.");
    return { output: `${head}\n${test}${next}`, config: REFRESH_PROVIDERS, ...(secrets ? { secrets } : {}) };
  }

  const target = findProvider(all, str(args.provider) || str(args.name));
  if (!target) return { output: L("Provider tidak ditemukan. Lihat daftarnya dengan action list.", "Provider not found. See the list with action list.") };
  if (target.id === ENV_PROVIDER_ID && action !== "test") {
    return { output: L("Provider .env hanya bisa diubah lewat file .env. Tambahkan provider baru dengan action add.", "The .env provider can only be changed in the .env file. Add a new provider with action add.") };
  }

  switch (action) {
    case "test":
      return { output: `${target.name}: ${await testAndList(target.id, lang)}`, config: REFRESH_PROVIDERS };
    case "update": {
      const add = strList(args.add_models);
      const models = strList(args.models) ?? (add ? [...target.models, ...add.filter((m) => !target.models.includes(m))] : undefined);
      const patch = {
        ...(str(args.name) && str(args.provider) ? { name: str(args.name) } : {}),
        ...(str(args.base_url) ? { baseUrl: str(args.base_url) } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(models ? { models } : {}),
        ...(keyMode ? { keyMode } : {}),
        ...(typeof args.enabled === "boolean" ? { enabled: args.enabled } : {}),
      };
      if (!Object.keys(patch).length) return { output: L("Tidak ada yang diubah: isi base_url, api_key, models, key_mode, atau enabled.", "Nothing to change: give base_url, api_key, models, key_mode or enabled.") };
      const ok = await approveManage(ctx, PROVIDER_TOOL, "update", { provider: target.name, fields: Object.keys(patch) }, L(`Ubah provider ${target.name}?`, `Change provider ${target.name}?`));
      if (!ok.ok) return { output: ok.output };
      let updated: ProviderInfo | undefined;
      try {
        updated = updateProvider(s, target.id, patch);
      } catch (e) {
        return { output: e instanceof ProviderInputError ? localize(e.message, lang ?? "id") : errMsg(e, lang) };
      }
      if (!updated) return { output: L("Provider tidak ditemukan", "Provider not found") };
      const changed: string[] = [];
      if (patch.baseUrl) changed.push(`base URL: ${target.baseUrl} → ${updated.baseUrl}`);
      if (patch.apiKey) changed.push(`API key: ${target.apiKeyHint || "-"} → ${updated.apiKeyHint}`);
      if (patch.models) changed.push(L(`model: ${updated.models.length} (${updated.models.slice(0, 20).join(", ")})`, `models: ${updated.models.length} (${updated.models.slice(0, 20).join(", ")})`));
      if (patch.keyMode) changed.push(L(`cara pakai key: ${patch.keyMode === "round" ? "bergiliran rata" : "berurutan"}`, `key use: ${patch.keyMode === "round" ? "taking turns" : "in order"}`));
      if (patch.enabled !== undefined) changed.push(patch.enabled ? L("diaktifkan", "turned on") : L("dinonaktifkan", "turned off"));
      if (patch.name) changed.push(L(`nama: ${target.name} → ${updated.name}`, `name: ${target.name} → ${updated.name}`));
      const test = patch.baseUrl || patch.apiKey ? `\n${await testAndList(target.id, lang)}` : "";
      return { output: `${L(`${updated.name} diubah`, `${updated.name} changed`)}: ${changed.join("; ")}${test}`, config: REFRESH_PROVIDERS, ...(secrets ? { secrets } : {}) };
    }
    case "remove": {
      const ok = await approveManage(ctx, PROVIDER_TOOL, "remove", { provider: target.name }, L(`Hapus provider ${target.name}?`, `Remove provider ${target.name}?`));
      if (!ok.ok) return { output: ok.output };
      deleteProvider(s, target.id);
      return { output: L(`Provider ${target.name} dihapus.`, `Provider ${target.name} removed.`), config: REFRESH_PROVIDERS };
    }
    case "add_key": {
      if (!apiKey) return { output: L("Isi api_key untuk key tambahan.", "Give api_key for the extra key.") };
      const ok = await approveManage(ctx, PROVIDER_TOOL, "add_key", { provider: target.name, key: maskKey(apiKey) }, L(`Tambah API key ke ${target.name}?`, `Add an API key to ${target.name}?`));
      if (!ok.ok) return { output: ok.output };
      let label: string;
      try {
        label = addProviderKey(s, target.id, apiKey, str(args.key_label));
      } catch (e) {
        return { output: e instanceof ProviderInputError ? localize(e.message, lang ?? "id") : errMsg(e, lang), secrets };
      }
      if (keyMode) updateProvider(s, target.id, { keyMode });
      const res = await testProviderEndpoint(target.baseUrl, apiKey, fetchImpl);
      const count = (listProviders(s).find((p) => p.id === target.id)?.extraKeys?.length ?? 0) + 1;
      const test = res.ok ? L(`Key ini dites: OK (${res.latencyMs ?? 0} ms).`, `This key was tested: OK (${res.latencyMs ?? 0} ms).`) : L(`Key ini dites: gagal — ${res.error ?? "?"}`, `This key was tested: failed — ${localize(res.error ?? "?", "en")}`);
      return {
        output: L(
          `Key "${label}" (${maskKey(apiKey)}) ditambahkan ke ${target.name}. Sekarang ${count} key (maks ${MAX_PROVIDER_KEYS}); kalau satu kena batas atau ditolak, key berikutnya dipakai dengan model yang sama. ${test}`,
          `Key "${label}" (${maskKey(apiKey)}) added to ${target.name}. Now ${count} keys (max ${MAX_PROVIDER_KEYS}); when one is limited or refused, the next key is used on the same model. ${test}`
        ),
        config: REFRESH_PROVIDERS,
        secrets: [apiKey],
      };
    }
    case "remove_key": {
      const which = str(args.key_label);
      if (!which) return { output: L("Isi key_label (nama atau id key) yang mau dihapus.", "Give key_label (the key's name or id) to remove.") };
      const ok = await approveManage(ctx, PROVIDER_TOOL, "remove_key", { provider: target.name, key: which }, L(`Hapus key ${which} dari ${target.name}?`, `Remove key ${which} from ${target.name}?`));
      if (!ok.ok) return { output: ok.output };
      const removed = removeProviderKey(s, target.id, which);
      if (!removed) return { output: L(`Key "${which}" tidak ada di ${target.name}.`, `Key "${which}" isn't in ${target.name}.`) };
      return { output: L(`Key "${removed}" dihapus dari ${target.name}.`, `Key "${removed}" removed from ${target.name}.`), config: REFRESH_PROVIDERS };
    }
    default:
      return { output: L(`Action tidak dikenal: ${action}`, `Unknown action: ${action}`) };
  }
}

// ---------- settings ----------

/** Changes made from chat, newest last, per chat (for "undo") */
interface UndoEntry {
  key: string;
  before: unknown;
  provider?: string;
}
const undoStacks = new Map<string, UndoEntry[]>();
const UNDO_MAX = 20;
const chatKey = (ctx: ToolContext) => ctx.chat?.conversationId ?? "";

function parseValue(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t === "null" || t === "") return null;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

const show = (v: unknown) => (v === null || v === undefined ? "null" : typeof v === "string" ? v : JSON.stringify(v));

function splitKey(key: string): { section: string; name: string } {
  const i = key.indexOf(".");
  return i < 0 ? { section: "", name: key } : { section: key.slice(0, i), name: key.slice(i + 1) };
}

function serverValue(section: Section, name: string): unknown {
  return (getSettings()[section] as unknown as Record<string, unknown>)[name];
}

/** One server / memory setting; returns [before, after] */
function applyServer(section: string, name: string, raw: unknown): { before: unknown; after: unknown } | { error: string } {
  if (section === "memory") {
    if (name !== "enabled" && name !== "autoSave") return { error: "memory.enabled / memory.autoSave" };
    const before = memoryState()[name];
    const v = parseValue(raw);
    if (typeof v !== "boolean") return { error: "true/false" };
    setMemoryConfig({ [name]: v });
    return { before, after: memoryState()[name] };
  }
  if (!(SECTIONS as readonly string[]).includes(section)) return { error: `section ${section}` };
  const sec = section as Section;
  if (SECRET_KEYS[name] === sec) {
    const v = raw === null ? null : String(raw ?? "").trim();
    updateSettings(store, { [sec]: { [name]: v } } as BuiltinSettingsPatch);
    return { before: "(secret)", after: v ? maskKey(v) : "(empty)" };
  }
  const defaults = DEFAULT_SETTINGS[sec] as unknown as Record<string, unknown>;
  if (!(name in defaults)) return { error: `${section}.${name}` };
  const before = serverValue(sec, name);
  let v = parseValue(raw);
  if (Array.isArray(defaults[name])) v = strList(raw) ?? [];
  updateSettings(store, { [sec]: { [name]: v } } as BuiltinSettingsPatch);
  return { before, after: serverValue(sec, name) };
}

function settingsOverview(lang: ToolContext["lang"]): string {
  const pub = publicSettings() as unknown as Record<string, Record<string, unknown>>;
  const lines: string[] = [];
  for (const sec of SECTIONS) {
    const obj = pub[sec] ?? {};
    const parts = Object.entries(obj)
      .filter(([k]) => !/KeyHint$|^has[A-Z]/.test(k) && k !== "blockedApps")
      .map(([k, v]) => `${k}=${show(v)}`);
    lines.push(`${sec}: ${parts.join(", ")}`);
  }
  const mem = memoryState();
  lines.push(`memory: enabled=${mem.enabled}, autoSave=${mem.autoSave}`);
  lines.push(
    pick(lang, "Aplikasi: model, language, theme, accessMode, autoOpen, notify (nilai sekarang tersimpan di aplikasi).", "App: model, language, theme, accessMode, autoOpen, notify (current values are kept in the app).")
  );
  return lines.join("\n");
}

function clientChange(key: string, raw: unknown, args: Record<string, unknown>, ctx: ToolContext): { change: ClientSettingChange; text: string; before?: unknown } | { error: string } {
  const lang = ctx.lang;
  const v = parseValue(raw);
  switch (key) {
    case "model": {
      const model = typeof raw === "string" ? raw.trim() : "";
      if (!model) return { error: pick(lang, "isi value = model ID", "give value = model ID") };
      const all = listProviders(store!);
      const named = str(args.provider) ? findProvider(all, str(args.provider)) : undefined;
      if (str(args.provider) && !named) return { error: pick(lang, "provider tidak ditemukan", "provider not found") };
      const prov = named ?? all.find((p) => p.models.includes(model)) ?? all.find((p) => p.id === (ctx.chat?.providerId || ENV_PROVIDER_ID));
      if (!prov) return { error: pick(lang, "belum ada provider; tambahkan dulu dengan manage_provider", "no provider yet; add one with manage_provider first") };
      // The model must be in the provider's list to show in the picker: added when missing
      if (prov.id !== ENV_PROVIDER_ID && !prov.models.includes(model)) updateProvider(store!, prov.id, { models: [...prov.models, model] });
      const providerId = prov.id === ENV_PROVIDER_ID ? "" : prov.id;
      return {
        change: { key: "model", providerId, model },
        text: `${ctx.chat?.model ?? "?"} → ${model} (${prov.name})`,
        before: ctx.chat ? { model: ctx.chat.model, providerId: ctx.chat.providerId ?? "" } : undefined,
      };
    }
    case "language":
      if (v !== "id" && v !== "en" && v !== "auto") return { error: "id | en | auto" };
      return { change: { key: "language", value: v }, text: `${ctx.lang ?? "id"} → ${v}`, before: ctx.lang ?? "id" };
    case "theme":
      if (v !== "light" && v !== "dark") return { error: "light | dark" };
      return { change: { key: "theme", value: v }, text: `→ ${v}`, before: v === "dark" ? "light" : "dark" };
    case "accessMode":
      if (!ACCESS_MODES.includes(v as AccessMode)) return { error: ACCESS_MODES.join(" | ") };
      return { change: { key: "accessMode", value: v as AccessMode }, text: `${ctx.mode ?? "workspace-write"} → ${v}`, before: ctx.mode ?? "workspace-write" };
    case "autoOpen":
    case "notify":
      if (typeof v !== "boolean") return { error: "true / false" };
      return { change: { key, value: v }, text: `→ ${v}`, before: !v };
    default:
      return { error: key };
  }
}

async function settingTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const lang = ctx.lang;
  const L = (id: string, en: string) => pick(lang, id, en);
  const action = str(args.action);
  const key = str(args.key);

  if (action === "get") {
    if (!key) return { output: settingsOverview(lang) };
    const { section, name } = splitKey(key);
    if (section === "memory") {
      if (name !== "enabled" && name !== "autoSave") {
        return { output: L(`Pengaturan tidak dikenal: ${key}. Pakai action get tanpa key untuk melihat semuanya.`, `Unknown setting: ${key}. Use action get without a key to see them all.`) };
      }
      return { output: `${key} = ${show((memoryState() as unknown as Record<string, unknown>)[name])}` };
    }
    if ((SECTIONS as readonly string[]).includes(section)) {
      if (SECRET_KEYS[name] === section) {
        const pub = publicSettings() as unknown as Record<string, Record<string, unknown>>;
        const hintKey = Object.keys(pub[section] ?? {}).find((k) => k.toLowerCase() === name.replace(/ApiKey$/, "KeyHint").toLowerCase());
        return { output: `${key} = ${show(hintKey ? pub[section][hintKey] || "(empty)" : "(secret)")}` };
      }
      if (!(name in (DEFAULT_SETTINGS[section as Section] as unknown as Record<string, unknown>))) {
        return { output: L(`Pengaturan tidak dikenal: ${key}. Pakai action get tanpa key untuk melihat semuanya.`, `Unknown setting: ${key}. Use action get without a key to see them all.`) };
      }
      return { output: `${key} = ${show(serverValue(section as Section, name))}` };
    }
    if (key === "model") return { output: `model = ${ctx.chat?.model ?? "?"}` };
    if (key === "accessMode") return { output: `accessMode = ${ctx.mode ?? "workspace-write"}` };
    if (key === "language") return { output: `language = ${lang ?? "id"}` };
    return { output: L(`Pengaturan tidak dikenal: ${key}. Pakai action get tanpa key untuk melihat semuanya.`, `Unknown setting: ${key}. Use action get without a key to see them all.`) };
  }

  if (action === "undo") {
    const stack = undoStacks.get(chatKey(ctx)) ?? [];
    const last = stack.pop();
    if (!last) return { output: L("Belum ada perubahan pengaturan dari chat ini yang bisa dibatalkan.", "No setting changed from this chat can be undone yet.") };
    const ok = await approveManage(ctx, SETTING_TOOL, "undo", { key: last.key }, L(`Kembalikan pengaturan ${last.key}?`, `Restore setting ${last.key}?`));
    if (!ok.ok) {
      stack.push(last);
      return { output: ok.output };
    }
    if ((CLIENT_KEYS as readonly string[]).includes(last.key)) {
      const b = last.before as { model?: string; providerId?: string } | string | boolean;
      const change: ClientSettingChange | null =
        last.key === "model" && b && typeof b === "object"
          ? { key: "model", model: b.model ?? "", providerId: b.providerId ?? "" }
          : last.key === "language"
            ? { key: "language", value: b as "id" | "en" }
            : last.key === "theme"
              ? { key: "theme", value: b as "light" | "dark" }
              : last.key === "accessMode"
                ? { key: "accessMode", value: b as AccessMode }
                : last.key === "autoOpen" || last.key === "notify"
                  ? { key: last.key, value: Boolean(b) }
                  : null;
      if (!change) return { output: L("Nilai lama tidak diketahui, jadi tidak bisa dikembalikan otomatis.", "The old value isn't known, so it can't be restored automatically.") };
      return { output: L(`Dikembalikan: ${last.key} → ${show(last.before)}`, `Restored: ${last.key} → ${show(last.before)}`), config: { client: [change] } };
    }
    const { section, name } = splitKey(last.key);
    const r = applyServer(section, name, last.before);
    if ("error" in r) return { output: r.error };
    return { output: L(`Dikembalikan: ${last.key} = ${show(r.after)}`, `Restored: ${last.key} = ${show(r.after)}`), config: { refresh: ["settings", "config"] } };
  }

  if (action !== "set") return { output: L(`Action tidak dikenal: ${action}`, `Unknown action: ${action}`) };
  if (!key) return { output: L("Isi key pengaturan yang mau diubah.", "Give the setting key to change.") };
  if (!("value" in args)) return { output: L("Isi value (nilai baru).", "Give value (the new value).") };
  const value = args.value;
  const { section, name } = splitKey(key);
  const isClient = !section && (CLIENT_KEYS as readonly string[]).includes(name);
  if (!isClient && !(SECTIONS as readonly string[]).includes(section) && section !== "memory") {
    return { output: L(`Pengaturan tidak dikenal: ${key}. Pakai action get tanpa key untuk melihat semuanya.`, `Unknown setting: ${key}. Use action get without a key to see them all.`) };
  }
  const shown = SECRET_KEYS[name] ? maskKey(String(value ?? "")) : show(value);
  const ok = await approveManage(ctx, SETTING_TOOL, "set", { key, value: shown }, L(`Ubah pengaturan ${key} → ${shown}?`, `Change setting ${key} → ${shown}?`));
  if (!ok.ok) return { output: ok.output };
  const stack = undoStacks.get(chatKey(ctx)) ?? [];

  if (isClient) {
    const r = clientChange(name, value, args, ctx);
    if ("error" in r) return { output: L(`Nilai tidak valid untuk ${key}: ${r.error}`, `Invalid value for ${key}: ${r.error}`) };
    if (r.before !== undefined) stack.push({ key: name, before: r.before });
    undoStacks.set(chatKey(ctx), stack.slice(-UNDO_MAX));
    const note =
      name === "model"
        ? L(" Berlaku mulai pesan berikutnya.", " Takes effect from the next message.")
        : name === "accessMode"
          ? L(" Berlaku mulai pesan berikutnya.", " Takes effect from the next message.")
          : "";
    return {
      output: L(`Diubah: ${key} ${r.text}.${note} Bilang "batalkan" untuk mengembalikan.`, `Changed: ${key} ${r.text}.${note} Say "undo" to restore it.`),
      config: { client: [r.change], ...(name === "model" ? { refresh: ["providers"] } : {}) },
    };
  }

  const r = applyServer(section, name, value);
  if ("error" in r) return { output: L(`Pengaturan tidak dikenal atau nilai tidak valid: ${r.error}`, `Unknown setting or invalid value: ${r.error}`) };
  if (!SECRET_KEYS[name]) stack.push({ key, before: r.before });
  undoStacks.set(chatKey(ctx), stack.slice(-UNDO_MAX));
  const clamped = !SECRET_KEYS[name] && JSON.stringify(r.after) !== JSON.stringify(parseValue(value)) && !Array.isArray(r.after);
  return {
    output:
      L(`Diubah: ${key} ${show(r.before)} → ${show(r.after)}.`, `Changed: ${key} ${show(r.before)} → ${show(r.after)}.`) +
      (clamped ? L(" (Nilai disesuaikan ke batas yang diizinkan.)", " (The value was adjusted to the allowed range.)") : "") +
      (SECRET_KEYS[name] ? "" : L(` Bilang "batalkan" untuk mengembalikan.`, ` Say "undo" to restore it.`)),
    config: { refresh: ["settings", "config"] },
    ...(SECRET_KEYS[name] && typeof value === "string" && value.trim() ? { secrets: [value.trim()] } : {}),
  };
}

export async function runConfigTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  if (!store) return { output: pick(ctx.lang, "Pengaturan lewat chat tidak tersedia di sini.", "Settings from chat aren't available here.") };
  try {
    return name === PROVIDER_TOOL ? await providerTool(args, ctx) : await settingTool(args, ctx);
  } catch (e) {
    return { output: pick(ctx.lang, `Gagal: ${errMsg(e, ctx.lang)}`, `Failed: ${errMsg(e, ctx.lang)}`) };
  }
}

/** Tests */
export function resetConfigUndo(): void {
  undoStacks.clear();
}
