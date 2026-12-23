/**
 * Built-in plugin settings (Settings → Plugins → "Pengaturan plugin bawaan"):
 * web search & fetch, shell, and the agent loop. Stored as one JSON row in the
 * `settings` table and cached in memory so tools can read them synchronously.
 */
import type {
  AgentLoopSettings,
  BuiltinSettings,
  CompactMode,
  PcSettings,
  BuiltinSettingsPatch,
  BuiltinSettingsPublic,
  ShellChoice,
  ShellSettings,
  VisionMode,
  VoiceModel,
  VoiceSettings,
  WebSearchProvider,
  WebSettings,
} from "@raffia/shared";
import { COMPACT_MODES, SHELL_CHOICES, VOICE_MODELS } from "@raffia/shared";
import type { RaffiaStore } from "./db.js";
import { maskKey } from "./providers.js";
import { stopAllSubagents } from "./subagent.js";

const STORE_KEY = "builtin";

export const WEB_SEARCH_PROVIDERS: WebSearchProvider[] = ["duckduckgo", "parallel", "keenable", "brave", "tavily", "exa", "searxng"];

/**
 * Apps Kendali PC may never read or operate (Settings → Plugins → Kendali PC, editable): password managers and
 * Indonesian banking apps / internet banking windows. An entry matches a process name, or whole words in a window title.
 */
export const DEFAULT_PC_BLOCKED_APPS = [
  "KeePass",
  "KeePassXC",
  "1Password",
  "Bitwarden",
  "LastPass",
  "Dashlane",
  "Enpass",
  "NordPass",
  "Proton Pass",
  "RoboForm",
  "Keeper Password Manager",
  "KlikBCA",
  "myBCA",
  "Internet Banking",
  "Livin by Mandiri",
  "BRImo",
  "BNI Mobile Banking",
  "OCTO Mobile",
  "Jenius",
];

export const DEFAULT_SETTINGS: BuiltinSettings = {
  web: {
    searchProvider: "duckduckgo",
    fallback: true,
    maxResults: 8,
    region: "id-id",
    safeSearch: "moderate",
    blockedDomains: [],
    searxngUrl: "",
    fetchTimeoutMs: 15_000,
    fetchMaxChars: 12_000,
    fetchFallback: true,
  },
  shell: {
    timeoutMs: 60_000,
    maxOutputChars: 12_000,
    blockedPatterns: [],
    confirmEach: false,
    confirmEdits: false,
    shell: "auto",
    shellPath: "",
  },
  agent: {
    maxSteps: 20,
    onLimit: "summarize",
    parallelTools: true,
    maxParallel: 4,
    toolTimeoutMs: 0,
    temperature: null,
    maxTokens: null,
    vision: "auto",
    visionModels: [],
    maxImages: 2,
    autoCompact: true,
    compactAt: 80,
    compactDropOnFail: true,
    compactMode: "summarize_drop",
    compactKeepTurns: 0,
    compactAsk: false,
    compactProviderId: "",
    compactModel: "",
    contextWindow: null,
    goalMaxRounds: 6,
    goalMaxTokens: null,
    testCheck: false,
    afterEditCommand: "",
    afterEditTest: false,
    planProviderId: "",
    planModel: "",
    subagents: true,
    subagentEdits: false,
    subagentProviderId: "",
    subagentModel: "",
    subagentMaxSteps: 25,
  },
  voice: {
    model: "whisper-large-v3-turbo",
    language: "",
    vocabulary: [],
  },
  pc: {
    enabled: false,
    askInstall: true,
    control: false,
    askSteps: "every",
    blockedApps: DEFAULT_PC_BLOCKED_APPS,
    liveView: true,
    screenshots: true,
  },
};

export interface Secrets {
  braveApiKey: string;
  tavilyApiKey: string;
  parallelApiKey: string;
  keenableApiKey: string;
  exaApiKey: string;
  groqApiKey: string;
}

interface StoredShape {
  web?: Partial<WebSettings>;
  shell?: Partial<ShellSettings>;
  agent?: Partial<AgentLoopSettings>;
  voice?: Partial<VoiceSettings>;
  pc?: Partial<PcSettings>;
  secrets?: Partial<Secrets>;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

let current: BuiltinSettings = clone(DEFAULT_SETTINGS);
const EMPTY_SECRETS: Secrets = { braveApiKey: "", tavilyApiKey: "", parallelApiKey: "", keenableApiKey: "", exaApiKey: "", groqApiKey: "" };
let secrets: Secrets = { ...EMPTY_SECRETS };

// ---------- normalisation ----------

const int = (v: unknown, d: number, min: number, max: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d;

const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);

const PC_ASK_STEPS = ["every", "risky"] as const;

const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T =>
  typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : d;

function strList(v: unknown, d: string[], max = 100): string[] {
  if (!Array.isArray(v)) return d;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") continue;
    const t = x.trim();
    if (t && !out.includes(t)) out.push(t.slice(0, 200));
    if (out.length >= max) break;
  }
  return out;
}

function hostList(v: unknown, d: string[]): string[] {
  return strList(v, d).map((h) =>
    h
      .toLowerCase()
      .replace(/^[a-z]+:\/\//, "")
      .replace(/^\*\./, "")
      .replace(/^www\./, "")
      .replace(/[/:].*$/, "")
  ).filter((h, i, all) => h && all.indexOf(h) === i);
}

function httpUrl(v: unknown, d: string): string {
  if (typeof v !== "string") return d;
  const t = v.trim().replace(/\/+$/, "");
  if (!t) return "";
  try {
    const u = new URL(t);
    return u.protocol === "http:" || u.protocol === "https:" ? t : d;
  } catch {
    return d;
  }
}

export function normalizeWeb(v: Partial<WebSettings> | undefined, base: WebSettings = DEFAULT_SETTINGS.web): WebSettings {
  const x = (v ?? {}) as Record<string, unknown>;
  return {
    searchProvider: pick(x.searchProvider, WEB_SEARCH_PROVIDERS, base.searchProvider),
    fallback: bool(x.fallback, base.fallback),
    maxResults: int(x.maxResults, base.maxResults, 1, 20),
    region:
      typeof x.region === "string" && /^[a-z]{2}-[a-z]{2}$/i.test(x.region.trim())
        ? x.region.trim().toLowerCase()
        : base.region,
    safeSearch: pick(x.safeSearch, ["off", "moderate", "strict"] as const, base.safeSearch),
    blockedDomains: hostList(x.blockedDomains, base.blockedDomains),
    searxngUrl: httpUrl(x.searxngUrl, base.searxngUrl),
    fetchTimeoutMs: int(x.fetchTimeoutMs, base.fetchTimeoutMs, 2_000, 120_000),
    fetchMaxChars: int(x.fetchMaxChars, base.fetchMaxChars, 1_000, 100_000),
    fetchFallback: bool(x.fetchFallback, base.fetchFallback),
  };
}

export function normalizeShell(
  v: Partial<ShellSettings> | undefined,
  base: ShellSettings = DEFAULT_SETTINGS.shell
): ShellSettings {
  const x = (v ?? {}) as Record<string, unknown>;
  return {
    timeoutMs: int(x.timeoutMs, base.timeoutMs, 5_000, 30 * 60_000),
    maxOutputChars: int(x.maxOutputChars, base.maxOutputChars, 1_000, 200_000),
    blockedPatterns: strList(x.blockedPatterns, base.blockedPatterns, 50),
    confirmEach: bool(x.confirmEach, base.confirmEach),
    confirmEdits: bool(x.confirmEdits, base.confirmEdits),
    // Settings saved before shell templates only had shellPath: a non-empty path means "custom".
    shell:
      typeof x.shell === "string" && (SHELL_CHOICES as string[]).includes(x.shell)
        ? (x.shell as ShellChoice)
        : typeof x.shellPath === "string" && x.shellPath.trim()
          ? "custom"
          : base.shell,
    shellPath: typeof x.shellPath === "string" ? x.shellPath.trim().slice(0, 300) : base.shellPath,
  };
}

/** compactMode and the older compactDropOnFail switch stay in step (a change of either one wins) */
function compactModeOf(x: Record<string, unknown>, base: AgentLoopSettings): Pick<AgentLoopSettings, "compactMode" | "compactDropOnFail"> {
  const modes = COMPACT_MODES as readonly string[];
  if (typeof x.compactMode === "string" && modes.includes(x.compactMode)) {
    const mode = x.compactMode as CompactMode;
    return { compactMode: mode, compactDropOnFail: mode === "summarize_drop" };
  }
  if (typeof x.compactDropOnFail === "boolean" && base.compactMode !== "drop") {
    return { compactMode: x.compactDropOnFail ? "summarize_drop" : "summarize", compactDropOnFail: x.compactDropOnFail };
  }
  return { compactMode: base.compactMode, compactDropOnFail: base.compactMode === "summarize_drop" };
}

/** A patch that only flips the older compactDropOnFail switch changes the mode too */
function mergeAgent(current: AgentLoopSettings, patch: Partial<AgentLoopSettings>): Partial<AgentLoopSettings> {
  const merged: Partial<AgentLoopSettings> = { ...current, ...patch };
  if (patch.compactDropOnFail !== undefined && patch.compactMode === undefined) delete merged.compactMode;
  return merged;
}

export function normalizeAgent(
  v: Partial<AgentLoopSettings> | undefined,
  base: AgentLoopSettings = DEFAULT_SETTINGS.agent
): AgentLoopSettings {
  const x = (v ?? {}) as Record<string, unknown>;
  const nullableNum = (val: unknown, d: number | null, min: number, max: number, round: boolean) => {
    if (val === null) return null;
    if (typeof val !== "number" || !Number.isFinite(val)) return d;
    const c = Math.min(max, Math.max(min, val));
    return round ? Math.round(c) : Math.round(c * 100) / 100;
  };
  return {
    maxSteps: int(x.maxSteps, base.maxSteps, 1, 100),
    onLimit: pick(x.onLimit, ["summarize", "stop"] as const, base.onLimit),
    parallelTools: bool(x.parallelTools, base.parallelTools),
    maxParallel: int(x.maxParallel, base.maxParallel, 1, 16),
    toolTimeoutMs: x.toolTimeoutMs === 0 ? 0 : int(x.toolTimeoutMs, base.toolTimeoutMs, 5_000, 30 * 60_000),
    temperature: nullableNum(x.temperature, base.temperature, 0, 2, false),
    maxTokens: nullableNum(x.maxTokens, base.maxTokens, 64, 1_000_000, true),
    vision: pick<VisionMode>(x.vision, ["auto", "always", "never"], base.vision),
    visionModels: strList(x.visionModels, base.visionModels, 50),
    maxImages: int(x.maxImages, base.maxImages, 1, 10),
    autoCompact: bool(x.autoCompact, base.autoCompact),
    compactAt: int(x.compactAt, base.compactAt, 50, 95),
    ...compactModeOf(x, base),
    compactKeepTurns: int(x.compactKeepTurns, base.compactKeepTurns, 0, 50),
    compactAsk: bool(x.compactAsk, base.compactAsk),
    compactProviderId: typeof x.compactProviderId === "string" ? x.compactProviderId.trim().slice(0, 100) : base.compactProviderId,
    compactModel: typeof x.compactModel === "string" ? x.compactModel.trim().slice(0, 200) : base.compactModel,
    contextWindow: nullableNum(x.contextWindow, base.contextWindow, 4_000, 10_000_000, true),
    goalMaxRounds: int(x.goalMaxRounds, base.goalMaxRounds, 1, 30),
    goalMaxTokens: nullableNum(x.goalMaxTokens, base.goalMaxTokens, 10_000, 100_000_000, true),
    testCheck: bool(x.testCheck, base.testCheck),
    afterEditCommand:
      x.afterEditCommand === null
        ? ""
        : typeof x.afterEditCommand === "string"
          ? x.afterEditCommand.replace(/[\r\n]+/g, " ").trim().slice(0, 500)
          : base.afterEditCommand,
    afterEditTest: bool(x.afterEditTest, base.afterEditTest),
    planProviderId:
      x.planProviderId === null ? "" : typeof x.planProviderId === "string" ? x.planProviderId.trim().slice(0, 100) : base.planProviderId,
    planModel: x.planModel === null ? "" : typeof x.planModel === "string" ? x.planModel.trim().slice(0, 200) : base.planModel,
    subagents: bool(x.subagents, base.subagents),
    subagentEdits: bool(x.subagentEdits, base.subagentEdits),
    subagentProviderId: typeof x.subagentProviderId === "string" ? x.subagentProviderId.trim().slice(0, 100) : base.subagentProviderId,
    subagentModel: typeof x.subagentModel === "string" ? x.subagentModel.trim().slice(0, 200) : base.subagentModel,
    subagentMaxSteps: int(x.subagentMaxSteps, base.subagentMaxSteps, 1, 100),
  };
}

/** Whisper reads at most ~224 prompt tokens: keep the list short and the joined prompt under VOCAB_MAX_CHARS. */
export const VOCAB_MAX_TERMS = 100;
export const VOCAB_MAX_CHARS = 600;

function vocabList(v: unknown, d: string[]): string[] {
  if (!Array.isArray(v)) return d;
  const out: string[] = [];
  let chars = 0;
  for (const x of v) {
    if (typeof x !== "string") continue;
    // one term per entry; commas/newlines inside an entry split it
    for (const part of x.split(/[\n,;]+/)) {
      const t = part.replace(/\s+/g, " ").trim().slice(0, 60);
      if (!t || out.some((o) => o.toLowerCase() === t.toLowerCase())) continue;
      if (out.length >= VOCAB_MAX_TERMS || chars + t.length + 2 > VOCAB_MAX_CHARS) return out;
      out.push(t);
      chars += t.length + 2;
    }
  }
  return out;
}

export function normalizeVoice(v: Partial<VoiceSettings> | undefined, base: VoiceSettings = DEFAULT_SETTINGS.voice): VoiceSettings {
  const x = (v ?? {}) as Record<string, unknown>;
  let language = base.language;
  if (typeof x.language === "string") {
    const l = x.language.trim().toLowerCase();
    // Whisper takes ISO-639-1 (2 letters); a few 3-letter codes exist (haw, yue)
    if (l === "" || l === "auto") language = "";
    else if (/^[a-z]{2,3}$/.test(l)) language = l;
  }
  return {
    model: pick<VoiceModel>(x.model, VOICE_MODELS, base.model),
    language,
    vocabulary: vocabList(x.vocabulary, base.vocabulary),
  };
}

export function normalizePc(v: Partial<PcSettings> | undefined, base: PcSettings = DEFAULT_SETTINGS.pc): PcSettings {
  const x = (v ?? {}) as Record<string, unknown>;
  return {
    enabled: bool(x.enabled, base.enabled),
    askInstall: bool(x.askInstall, base.askInstall),
    control: bool(x.control, base.control),
    askSteps: pick(x.askSteps, PC_ASK_STEPS, base.askSteps),
    blockedApps: strList(x.blockedApps, base.blockedApps, 200),
    liveView: bool(x.liveView, base.liveView),
    screenshots: bool(x.screenshots, base.screenshots),
  };
}

// ---------- access ----------

/** Current settings (defaults until loadSettings() ran). */
export function getSettings(): BuiltinSettings {
  return current;
}

/** API keys: stored value, else BRAVE_API_KEY / TAVILY_API_KEY / PARALLEL_API_KEY / KEENABLE_API_KEY / EXA_API_KEY / GROQ_API_KEY from .env. */
export function getSecrets(): Secrets {
  return {
    braveApiKey: secrets.braveApiKey || (process.env.BRAVE_API_KEY ?? "").trim(),
    tavilyApiKey: secrets.tavilyApiKey || (process.env.TAVILY_API_KEY ?? "").trim(),
    parallelApiKey: secrets.parallelApiKey || (process.env.PARALLEL_API_KEY ?? "").trim(),
    keenableApiKey: secrets.keenableApiKey || (process.env.KEENABLE_API_KEY ?? "").trim(),
    exaApiKey: secrets.exaApiKey || (process.env.EXA_API_KEY ?? "").trim(),
    groqApiKey: secrets.groqApiKey || (process.env.GROQ_API_KEY ?? "").trim(),
  };
}

/** SearXNG URL from settings, else SEARXNG_URL from .env. */
export function getSearxngUrl(): string {
  return current.web.searxngUrl || httpUrl(process.env.SEARXNG_URL ?? "", "");
}

export function loadSettings(store: RaffiaStore): BuiltinSettings {
  let raw: StoredShape = {};
  try {
    raw = JSON.parse(store.getSetting(STORE_KEY) ?? "{}") as StoredShape;
  } catch {
    raw = {};
  }
  current = {
    web: normalizeWeb(raw.web),
    shell: normalizeShell(raw.shell),
    agent: normalizeAgent(raw.agent),
    voice: normalizeVoice(raw.voice),
    pc: normalizePc(raw.pc),
  };
  secrets = {
    braveApiKey: typeof raw.secrets?.braveApiKey === "string" ? raw.secrets.braveApiKey : "",
    tavilyApiKey: typeof raw.secrets?.tavilyApiKey === "string" ? raw.secrets.tavilyApiKey : "",
    parallelApiKey: typeof raw.secrets?.parallelApiKey === "string" ? raw.secrets.parallelApiKey : "",
    keenableApiKey: typeof raw.secrets?.keenableApiKey === "string" ? raw.secrets.keenableApiKey : "",
    exaApiKey: typeof raw.secrets?.exaApiKey === "string" ? raw.secrets.exaApiKey : "",
    groqApiKey: typeof raw.secrets?.groqApiKey === "string" ? raw.secrets.groqApiKey : "",
  };
  return current;
}

function secretPatch(v: unknown, prev: string): string {
  if (v === undefined) return prev;
  if (v === null) return "";
  return typeof v === "string" ? v.trim().slice(0, 500) : prev;
}

export function updateSettings(store: RaffiaStore | null, patch: BuiltinSettingsPatch): BuiltinSettingsPublic {
  const p = patch ?? {};
  const next: BuiltinSettings = {
    web: p.web ? normalizeWeb({ ...current.web, ...p.web }, current.web) : current.web,
    shell: p.shell ? normalizeShell({ ...current.shell, ...p.shell }, current.shell) : current.shell,
    agent: p.agent ? normalizeAgent(mergeAgent(current.agent, p.agent), current.agent) : current.agent,
    voice: p.voice ? normalizeVoice({ ...current.voice, ...p.voice }, current.voice) : current.voice,
    pc: p.pc ? normalizePc({ ...current.pc, ...p.pc }, current.pc) : current.pc,
  };
  const nextSecrets: Secrets = {
    braveApiKey: secretPatch(p.web?.braveApiKey, secrets.braveApiKey),
    tavilyApiKey: secretPatch(p.web?.tavilyApiKey, secrets.tavilyApiKey),
    parallelApiKey: secretPatch(p.web?.parallelApiKey, secrets.parallelApiKey),
    keenableApiKey: secretPatch(p.web?.keenableApiKey, secrets.keenableApiKey),
    exaApiKey: secretPatch(p.web?.exaApiKey, secrets.exaApiKey),
    groqApiKey: secretPatch(p.voice?.groqApiKey, secrets.groqApiKey),
  };
  current = next;
  secrets = nextSecrets;
  store?.setSetting(STORE_KEY, JSON.stringify({ ...next, secrets: nextSecrets }));
  // "Izinkan subagen" turned off: the ones still working stop now
  if (!next.agent.subagents) stopAllSubagents();
  return publicSettings();
}

function hint(stored: string, envName: string): string {
  if (stored) return maskKey(stored);
  return (process.env[envName] ?? "").trim() ? `.env ${envName}` : "";
}

/** Safe to send to the browser: API keys only as hints. */
/** Kendali PC works on this OS: set by pc_control.ts (kept here so settings.ts does not import it) */
let pcSupportedProbe: () => boolean = () => process.platform === "win32";
export function setPcSupportedProbe(fn: () => boolean): void {
  pcSupportedProbe = fn;
}

export function publicSettings(): BuiltinSettingsPublic {
  const s = getSecrets();
  return {
    web: {
      ...current.web,
      searxngUrl: current.web.searxngUrl,
      hasBraveKey: Boolean(s.braveApiKey),
      braveKeyHint: hint(secrets.braveApiKey, "BRAVE_API_KEY"),
      hasTavilyKey: Boolean(s.tavilyApiKey),
      tavilyKeyHint: hint(secrets.tavilyApiKey, "TAVILY_API_KEY"),
      hasParallelKey: Boolean(s.parallelApiKey),
      parallelKeyHint: hint(secrets.parallelApiKey, "PARALLEL_API_KEY"),
      hasKeenableKey: Boolean(s.keenableApiKey),
      keenableKeyHint: hint(secrets.keenableApiKey, "KEENABLE_API_KEY"),
      hasExaKey: Boolean(s.exaApiKey),
      exaKeyHint: hint(secrets.exaApiKey, "EXA_API_KEY"),
    },
    shell: current.shell,
    agent: current.agent,
    voice: {
      ...current.voice,
      hasGroqKey: Boolean(s.groqApiKey),
      groqKeyHint: hint(secrets.groqApiKey, "GROQ_API_KEY"),
    },
    pc: { ...current.pc, supported: pcSupportedProbe() },
    defaults: DEFAULT_SETTINGS,
  };
}

/** Tests: back to defaults. */
export function resetSettings(): void {
  current = clone(DEFAULT_SETTINGS);
  secrets = { ...EMPTY_SECRETS };
}

/** Override in-memory settings without a store (tests / embedding). */
export function setSettingsForTests(patch: BuiltinSettingsPatch): void {
  updateSettings(null, patch);
}

// ---------- vision detection ----------

const VISION_RE =
  /(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4-vision|gpt-5|chatgpt-4o|\bo[134](-|$)|claude-(3|sonnet|opus|haiku|4)|gemini|gemma-?3|vision|[-_.]vl\b|[-_.]vl[-_.]|qwen[\d.]*-?vl|qvq|llava|bakllava|pixtral|mistral-(small|medium)-3|llama-?4|llama-3\.2-\d+b-vision|minicpm-?v|internvl|glm-4(\.\d)?v|cogvlm|grok-(2-vision|4|vision)|kimi-vl|moondream|phi-4-multimodal|phi-3\.5-vision|molmo|step-1v|doubao.*vision|ui-tars)/i;

/** Whether tool images should be sent to this model. */
export function modelSupportsVision(model: string, s: AgentLoopSettings = current.agent): boolean {
  if (s.vision === "never") return false;
  if (s.vision === "always") return true;
  const m = model.toLowerCase();
  if (
    s.visionModels.some((p) => {
      const q = p.toLowerCase();
      return q.includes("*") ? new RegExp(`^${q.split("*").map(escapeRe).join(".*")}$`).test(m) : m.includes(q);
    })
  ) {
    return true;
  }
  return VISION_RE.test(m);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
