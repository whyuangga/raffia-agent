import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  AgentLoopSettings,
  CompactMode,
  BuiltinSettingsPatch,
  BuiltinSettingsPublic,
  InstalledPlugin,
  PcAskSteps,
  ProviderInfo,
  PcStatus,
  ShellChoice,
  ShellSettings,
  ShellsInfo,
  ShellTestResult,
  VisionMode,
  VoiceModel,
  VoiceSettings,
  WebSearchProvider,
  WebSearchResponse,
  WebSearchStatus,
  WebSettings,
} from "@raffia/shared";
import { clearWebSearchCooldown, listProviders, getPcStatus, getShells, getWebSearchStatus, testShellChoice, testWebSearch } from "../../api";
import {
  IconAppWindow,
  IconChevronLeft,
  IconChevronRight,
  IconExternal,
  IconEye,
  IconFolderOpen,
  IconEyeOff,
  IconGlobe,
  IconMic,
  IconMonitor,
  IconRefresh,
  IconSearch,
  IconSparkles,
  IconTerminal,
} from "../icons";
import { pttSendEnabled, setPttSend } from "../../ptt";
import { desktopBridge } from "../../desktop";
import { looksLikeFolder } from "../../files";
import { locale, t, tMaybe, tk, type TKey } from "../../i18n";
import { useBackLayer } from "../../back";

export type BuiltinId = "web" | "shell" | "agent" | "voice" | "browser" | "pc";

export const BROWSER_PLUGIN = "@raffia/dsh-browser";

const PROVIDERS: { id: WebSearchProvider; name: string; hint: TKey }[] = [
  { id: "duckduckgo", name: "DuckDuckGo", hint: tk("Gratis, tanpa API key") },
  { id: "parallel", name: "Parallel", hint: tk("Gratis tanpa key (batas lebih rendah) · key opsional") },
  { id: "keenable", name: "Keenable", hint: tk("Gratis tanpa key · key opsional: 100.000 permintaan/bulan") },
  { id: "tavily", name: "Tavily", hint: tk("API key · paket gratis, khusus agent AI") },
  { id: "exa", name: "Exa", hint: tk("API key · kredit gratis $10/bulan tanpa kartu") },
  { id: "brave", name: "Brave Search", hint: tk("API key · kredit gratis butuh kartu kredit") },
  { id: "searxng", name: "SearXNG", hint: tk("Self-hosted · cukup isi URL") },
];

const clock = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

const PROVIDER_NAME = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.name])) as Record<WebSearchProvider, string>;

const REGIONS: [string, TKey][] = [
  ["id-id", tk("Indonesia")],
  ["wt-wt", tk("Global (tanpa wilayah)")],
  ["us-en", tk("Amerika Serikat")],
  ["uk-en", tk("Inggris")],
  ["sg-en", tk("Singapura")],
  ["my-ms", tk("Malaysia")],
  ["au-en", tk("Australia")],
  ["jp-jp", tk("Jepang")],
  ["de-de", tk("Jerman")],
];

const secs = (ms: number) => t("{n} dtk", { n: Math.round(ms / 1000) });
const lines = (v: string) =>
  v
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);

// ---------- list (Settings → Plugins, above the tabs) ----------

interface ListProps {
  settings: BuiltinSettingsPublic | null;
  browser?: InstalledPlugin;
  onOpen: (id: BuiltinId) => void;
}

export function BuiltinList({ settings, browser, onOpen }: ListProps) {
  const rows: { id: BuiltinId; icon: ReactNode; title: string; desc: string; meta?: string }[] = [
    {
      id: "web",
      icon: <IconGlobe size={18} />,
      title: t("Pencarian & ambil web"),
      desc: t("Provider untuk web_search dan batas web_fetch."),
      meta: settings ? PROVIDER_NAME[settings.web.searchProvider] : undefined,
    },
    {
      id: "shell",
      icon: <IconTerminal size={18} />,
      title: "Shell",
      desc: t("Pilih shell (Auto, PowerShell, cmd, bash, …), batas waktu, pola yang diblokir."),
      meta: settings ? `${SHELL_SHORT[settings.shell.shell] ?? "Auto"} · ${secs(settings.shell.timeoutMs)}` : undefined,
    },
    {
      id: "agent",
      icon: <IconSparkles size={18} />,
      title: "Agent loop",
      desc: t("Cara agent menjalankan tool: batas langkah, paralel, vision."),
      meta: settings ? t("{n} langkah", { n: settings.agent.maxSteps }) : undefined,
    },
    {
      id: "voice",
      icon: <IconMic size={18} />,
      title: t("Input suara"),
      desc: t("Tombol mic di kotak chat: ucapkan, lalu jadi teks (Groq Whisper)."),
      meta: settings ? (settings.voice.hasGroqKey ? "Groq Whisper" : t("Browser")) : undefined,
    },
  ];
  if (browser) {
    rows.push({
      id: "browser",
      icon: <IconMonitor size={18} />,
      title: "Browser",
      desc: t("Kendalikan Chrome/Edge/Brave desktop kamu via CDP."),
      meta: browser.enabled ? (browser.state === "active" ? t("Aktif") : browser.state) : t("Nonaktif"),
    });
  }
  rows.push({
    id: "pc",
    icon: <IconAppWindow size={18} />,
    title: t("Kendali PC"),
    desc: t("Agent mencari, memasang, dan membuka aplikasi di PC kamu (Windows)."),
    meta: settings ? (!settings.pc.supported ? t("Khusus Windows") : settings.pc.enabled ? t("Aktif") : t("Nonaktif")) : undefined,
  });
  return (
    <section className="builtin-section">
      <div className="builtin-section-title">{t("Pengaturan plugin bawaan")}</div>
      <div className="builtin-list">
        {rows.map((r) => (
          <button key={r.id} type="button" className="builtin-row" onClick={() => onOpen(r.id)}>
            <span className={`builtin-icon icon-${r.id}`}>{r.icon}</span>
            <span className="builtin-text">
              <strong>{r.title}</strong>
              <small>{r.desc}</small>
            </span>
            {r.meta && <span className="builtin-meta">{r.meta}</span>}
            <IconChevronRight size={15} className="builtin-chevron" />
          </button>
        ))}
      </div>
    </section>
  );
}

// ---------- shared bits ----------

function Head({ title, desc, onBack }: { title: string; desc: string; onBack: () => void }) {
  // Back from a plugin's detail page returns to the plugin list before it closes Settings
  useBackLayer(true, onBack);
  return (
    <header className="pane-head with-back">
      <button type="button" className="back-link" onClick={onBack}>
        <IconChevronLeft size={15} /> Plugins
      </button>
      <h2>{title}</h2>
      <p>{desc}</p>
    </header>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="form-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="toggle-row">
      <span className="toggle-text">
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      <span className="switch">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="switch-track" />
      </span>
    </label>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {options.map(([v, label]) => (
        <button key={v} type="button" className={`seg-btn ${value === v ? "active" : ""}`} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** Number input kept as text so it can be empty while typing. */
export function NumberField({
  value,
  onChange,
  min,
  max,
  step,
  placeholder,
  suffix,
}: {
  value: string;
  onChange: (v: string) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  suffix?: string;
}) {
  return (
    <div className="num-field">
      <input
        className="field"
        type="number"
        inputMode="decimal"
        value={value}
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      {suffix && <span className="num-suffix">{suffix}</span>}
    </div>
  );
}

const num = (v: string, d: number) => (v.trim() === "" || !Number.isFinite(Number(v)) ? d : Number(v));
const numOrNull = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function Footer({
  dirty,
  saving,
  onReset,
  onSave,
  blocked = false,
}: {
  dirty: boolean;
  saving: boolean;
  onReset: () => void;
  onSave: () => void;
  /** Something in the form must be fixed first: Save stays off */
  blocked?: boolean;
}) {
  return (
    <div className="pane-footer">
      <button type="button" className="text-btn" onClick={onReset} style={{ marginRight: "auto" }}>
        {t("Kembalikan default")}
      </button>
      <button type="button" className="btn-primary" disabled={!dirty || saving || blocked} onClick={onSave}>
        {saving ? t("Menyimpan…") : dirty ? t("Simpan") : t("Tersimpan")}
      </button>
    </div>
  );
}

// ---------- detail views ----------

interface DetailProps {
  id: BuiltinId;
  settings: BuiltinSettingsPublic;
  browser?: InstalledPlugin;
  busy?: string;
  onBack: () => void;
  onSave: (patch: BuiltinSettingsPatch) => Promise<boolean>;
  onBrowserToggle: (p: InstalledPlugin) => void;
  onBrowserSave: (p: InstalledPlugin, config: Record<string, unknown>) => Promise<void>;
  onBrowserReload: (p: InstalledPlugin) => void;
}

export function BuiltinDetail(props: DetailProps) {
  if (props.id === "web") return <WebDetail {...props} />;
  if (props.id === "shell") return <ShellDetail {...props} />;
  if (props.id === "agent") return <AgentDetail {...props} />;
  if (props.id === "voice") return <VoiceDetail {...props} />;
  if (props.id === "pc") return <PcDetail {...props} />;
  return <BrowserDetail {...props} />;
}

// ----- web -----

interface WebDraft {
  searchProvider: WebSearchProvider;
  fallback: boolean;
  maxResults: string;
  region: string;
  safeSearch: WebSettings["safeSearch"];
  blockedDomains: string;
  searxngUrl: string;
  fetchTimeout: string;
  fetchMaxChars: string;
  fetchFallback: boolean;
  braveApiKey: string;
  tavilyApiKey: string;
  parallelApiKey: string;
  keenableApiKey: string;
  exaApiKey: string;
  clearBrave: boolean;
  clearTavily: boolean;
  clearParallel: boolean;
  clearKeenable: boolean;
  clearExa: boolean;
}

function webDraft(w: WebSettings): WebDraft {
  return {
    searchProvider: w.searchProvider,
    fallback: w.fallback,
    maxResults: String(w.maxResults),
    region: w.region,
    safeSearch: w.safeSearch,
    blockedDomains: w.blockedDomains.join("\n"),
    searxngUrl: w.searxngUrl,
    fetchTimeout: String(Math.round(w.fetchTimeoutMs / 1000)),
    fetchMaxChars: String(w.fetchMaxChars),
    fetchFallback: w.fetchFallback,
    braveApiKey: "",
    tavilyApiKey: "",
    parallelApiKey: "",
    keenableApiKey: "",
    exaApiKey: "",
    clearBrave: false,
    clearTavily: false,
    clearParallel: false,
    clearKeenable: false,
    clearExa: false,
  };
}

function SecretField({
  label,
  hint,
  has,
  value,
  cleared,
  link,
  optional,
  onChange,
  onClear,
}: {
  optional?: string;
  label: string;
  hint: string;
  has: boolean;
  value: string;
  cleared: boolean;
  link: string;
  onChange: (v: string) => void;
  onClear: () => void;
}) {
  const [show, setShow] = useState(false);
  return (
    <label className="form-field">
      <span className="form-field-row">
        {label}
        <a href={link} target="_blank" rel="noreferrer" className="inline-link">
          {t("Dapatkan API key")} <IconExternal size={12} />
        </a>
      </span>
      <div className="field-with-btn">
        <input
          className="field mono-input"
          type={show ? "text" : "password"}
          value={value}
          autoComplete="off"
          placeholder={has && !cleared ? t("Tersimpan: {hint} — ketik untuk mengganti", { hint }) : optional ?? t("Tempel API key")}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" className="ghost-icon" onClick={() => setShow(!show)} aria-label={t("Tampilkan")}>
          {show ? <IconEyeOff size={15} /> : <IconEye size={15} />}
        </button>
        {has && !cleared && !hint.startsWith(".env") && (
          <button type="button" className="text-btn danger" onClick={onClear}>
            {t("Hapus")}
          </button>
        )}
      </div>
      {cleared && <small>{t("Key akan dihapus saat disimpan.")}</small>}
      {hint.startsWith(".env") && <small>{t("Diambil dari {hint}. Isi di sini untuk menimpanya.", { hint })}</small>}
    </label>
  );
}

function WebDetail({ settings, onBack, onSave }: DetailProps) {
  const [d, setD] = useState<WebDraft>(() => webDraft(settings.web));
  const [saving, setSaving] = useState(false);
  const [q, setQ] = useState(() => t("berita teknologi Indonesia hari ini"));
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<WebSearchResponse | { error: string } | null>(null);
  const [status, setStatus] = useState<WebSearchStatus | null>(null);
  const loadStatus = (refresh = false) => getWebSearchStatus(refresh).then(setStatus).catch(() => setStatus(null));
  useEffect(() => {
    loadStatus();
  }, [settings.web]);
  useEffect(() => setD(webDraft(settings.web)), [settings.web]);
  const set = <K extends keyof WebDraft>(k: K, v: WebDraft[K]) => setD((p) => ({ ...p, [k]: v }));

  const base = useMemo(() => webDraft(settings.web), [settings.web]);
  const dirty = JSON.stringify(d) !== JSON.stringify(base);
  const w = settings.web;

  const patch = (): BuiltinSettingsPatch => ({
    web: {
      searchProvider: d.searchProvider,
      fallback: d.fallback,
      maxResults: num(d.maxResults, w.maxResults),
      region: d.region,
      safeSearch: d.safeSearch,
      blockedDomains: lines(d.blockedDomains),
      searxngUrl: d.searxngUrl.trim(),
      fetchTimeoutMs: num(d.fetchTimeout, w.fetchTimeoutMs / 1000) * 1000,
      fetchMaxChars: num(d.fetchMaxChars, w.fetchMaxChars),
      fetchFallback: d.fetchFallback,
      ...(d.braveApiKey.trim() ? { braveApiKey: d.braveApiKey.trim() } : d.clearBrave ? { braveApiKey: null } : {}),
      ...(d.tavilyApiKey.trim() ? { tavilyApiKey: d.tavilyApiKey.trim() } : d.clearTavily ? { tavilyApiKey: null } : {}),
      ...(d.parallelApiKey.trim() ? { parallelApiKey: d.parallelApiKey.trim() } : d.clearParallel ? { parallelApiKey: null } : {}),
      ...(d.keenableApiKey.trim() ? { keenableApiKey: d.keenableApiKey.trim() } : d.clearKeenable ? { keenableApiKey: null } : {}),
      ...(d.exaApiKey.trim() ? { exaApiKey: d.exaApiKey.trim() } : d.clearExa ? { exaApiKey: null } : {}),
    },
  });

  const save = async () => {
    setSaving(true);
    const ok = await onSave(patch());
    setSaving(false);
    return ok;
  };

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      if (dirty && !(await save())) return;
      setTest(await testWebSearch(q));
    } catch (e) {
      setTest({ error: (e as Error).message });
    } finally {
      setTesting(false);
      loadStatus();
    }
  };

  const resetCooldown = async (p?: WebSearchProvider) => {
    try {
      setStatus(await clearWebSearchCooldown(p));
    } catch {
      /* keep the old status */
    }
  };

  const needsKey =
    (d.searchProvider === "brave" && !w.hasBraveKey && !d.braveApiKey.trim()) ||
    (d.searchProvider === "tavily" && !w.hasTavilyKey && !d.tavilyApiKey.trim()) ||
    (d.searchProvider === "exa" && !w.hasExaKey && !d.exaApiKey.trim()) ||
    (d.searchProvider === "searxng" && !d.searxngUrl.trim());

  return (
    <div className="pane">
      <Head
        title={t("Pencarian & ambil web")}
        desc={t("web_search mencari lewat provider di bawah (tanpa membuka browser kamu); web_fetch membaca isi halaman. Keduanya hanya membaca, jadi tidak butuh izin.")}
        onBack={onBack}
      />

      <section className="pane-card">
        <div className="pane-card-title">{t("Provider pencarian")}</div>
        <div className="radio-cards">
          {PROVIDERS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`radio-card ${d.searchProvider === p.id ? "active" : ""}`}
              onClick={() => set("searchProvider", p.id)}
            >
              <span className="radio-dot" />
              <span className="radio-text">
                <strong>{p.name}</strong>
                <small>{t(p.hint)}</small>
              </span>
            </button>
          ))}
        </div>
        {needsKey && (
          <div className="pane-notice err">
            {t("{provider} butuh {what} — isi di bawah.", { provider: PROVIDER_NAME[d.searchProvider], what: d.searchProvider === "searxng" ? "URL" : "API key" })}
            {d.fallback ? t(" Sementara itu Raffia memakai DuckDuckGo.") : ""}
          </div>
        )}
        <Toggle
          label={t("Pakai provider cadangan kalau gagal")}
          hint={t("Urutan cadangan: DuckDuckGo → Parallel → SearXNG → Tavily → Keenable → Exa → Brave (yang sudah dikonfigurasi). Provider yang baru gagal dijeda sebentar dan dicoba paling akhir.")}
          checked={d.fallback}
          onChange={(v) => set("fallback", v)}
        />
      </section>

      {status && (
        <section className="pane-card">
          <div className="pane-card-title-row">
            <div className="pane-card-title">{t("Status provider")}</div>
            <button type="button" className="text-btn" onClick={() => loadStatus(true)}>
              <IconRefresh size={13} /> {t("Muat ulang")}
            </button>
          </div>
          <div className="prov-status">
            {[...status.providers]
              .sort((x, y) => PROVIDERS.findIndex((p) => p.id === x.provider) - PROVIDERS.findIndex((p) => p.id === y.provider))
              .map((p) => {
              const st = !p.configured ? "off" : p.cooldown || p.keyPaused ? "cool" : "ok";
              return (
                <div key={p.provider} className={`prov-status-row ${st}`}>
                  <span className="prov-dot" />
                  <div className="prov-status-text">
                    <strong>{PROVIDER_NAME[p.provider]}</strong>
                    <small>
                      {st === "off"
                        ? p.provider === "searxng"
                          ? t("Belum ada URL")
                          : t("Belum ada API key")
                        : p.cooldown
                          ? t("Dijeda sampai {time} — {reason}", { time: clock(p.cooldown.until), reason: p.cooldown.reason })
                          : p.keyPaused
                            ? t("{reason} Memakai mode gratis tanpa key sampai {time}.", { reason: p.keyPaused.reason, time: clock(p.keyPaused.until) })
                            : p.provider === "parallel"
                              ? w.hasParallelKey
                                ? t("Siap · Search API (pakai key)")
                                : t("Siap · mode gratis tanpa key")
                              : p.provider === "keenable"
                                ? w.hasKeenableKey
                                  ? t("Siap · pakai key (100.000 gratis/bulan)")
                                  : t("Siap · mode gratis tanpa key")
                                : t("Siap")}
                    </small>
                  </div>
                  <span className="prov-usage" title={t("Dihitung Raffia sejak awal bulan (UTC)")}>
                    {p.usage.ok + p.usage.failed > 0 ? t("{ok} berhasil · {failed} gagal", { ok: p.usage.ok, failed: p.usage.failed }) : t("belum dipakai")}
                    {p.remaining != null && (
                      <span title={p.quotaAt ? t("Dibaca {time}", { time: clock(p.quotaAt) }) : undefined}>
                        {" "}
                        {t("· sisa {n}", { n: p.remaining.toLocaleString(locale()) })}
                        {p.limit != null && <> {t("dari {n}", { n: p.limit.toLocaleString(locale()) })}</>}
                      </span>
                    )}
                    {!!p.usage.keyed && p.provider === "parallel" && (
                      <span title={t("Perkiraan Raffia: mode fast $1 per 1.000 pencarian. Saldo pastinya di platform.parallel.ai")}>
                        {" "}
                        {t("· {n} via key ≈ ${cost}", { n: p.usage.keyed.toLocaleString(locale()), cost: (p.usage.keyed / 1000).toFixed(2) })}
                      </span>
                    )}
                    {!!p.usage.keyed && p.provider !== "parallel" && <> {t("· {n} via key", { n: p.usage.keyed.toLocaleString(locale()) })}</>}
                    {p.usage.costUsd != null && p.usage.costUsd > 0 && (
                      <span title={t("Biaya yang dilaporkan Exa untuk tiap pencarian. Kredit gratis $10/bulan; saldo pastinya di dashboard.exa.ai")}>
                        {" "}
                        {t("· ≈ ${cost} bulan ini", { cost: p.usage.costUsd.toFixed(3) })}
                      </span>
                    )}
                  </span>
                  {(p.cooldown || p.keyPaused) && (
                    <button type="button" className="text-btn" onClick={() => resetCooldown(p.provider)}>
                      {t("Coba lagi")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <p className="pane-note">
            {t("Jumlah pemakaian bulan ini dihitung oleh Raffia. Sisa kuota dibaca dari provider: Brave dari jawaban pencariannya, Tavily dari API usage-nya (diperbarui tiap 5 menit, atau klik Muat ulang), Keenable dari jawaban pencarian lewat key. Exa melaporkan biaya tiap pencarian, jadi Raffia menjumlahkannya. Parallel tidak punya API saldo, jadi Raffia menampilkan perkiraan biaya pencarian lewat key; saldo pastinya ada di platform.parallel.ai.")}
          </p>
        </section>
      )}

      <section className="pane-card">
        <div className="pane-card-title">API key &amp; URL</div>
        <SecretField
          label={t("Parallel API key (opsional)")}
          hint={w.parallelKeyHint}
          has={w.hasParallelKey}
          value={d.parallelApiKey}
          cleared={d.clearParallel}
          link="https://platform.parallel.ai/"
          optional={t("Kosongkan untuk mode gratis tanpa key")}
          onChange={(v) => set("parallelApiKey", v)}
          onClear={() => set("clearParallel", true)}
        />
        <p className="pane-note">
          {t("Tanpa key, Parallel memakai server MCP gratisnya (mode fast, batas lebih rendah). Dengan key, Raffia memakai Search API mode fast ($1 per 1.000 pencarian). Paket Build tanpa kartu dapat kredit pendaftaran dan permintaan berhenti saat kreditnya habis (tidak ada tagihan); menambah kartu membuka kredit gratis $5 tiap bulan. Kalau kredit habis atau key bermasalah, Raffia otomatis kembali ke mode gratis tanpa key.")}
        </p>
        <SecretField
          label={t("Keenable API key (opsional)")}
          hint={w.keenableKeyHint}
          has={w.hasKeenableKey}
          value={d.keenableApiKey}
          cleared={d.clearKeenable}
          link="https://app.keenable.ai/console"
          optional={t("Kosongkan untuk mode gratis tanpa key")}
          onChange={(v) => set("keenableApiKey", v)}
          onClear={() => set("clearKeenable", true)}
        />
        <p className="pane-note">
          {t("Tanpa key, Keenable memakai jalur publik gratis (sekitar 1.000 permintaan per jam per IP, dibagi dengan pengguna lain di jaringan yang sama). Dengan key gratis tanpa kartu, kamu dapat 100.000 permintaan per bulan dan batas sendiri. Kalau jatah habis atau key bermasalah, Raffia otomatis kembali ke jalur gratis tanpa key.")}
        </p>
        <SecretField
          label="Tavily API key"
          hint={w.tavilyKeyHint}
          has={w.hasTavilyKey}
          value={d.tavilyApiKey}
          cleared={d.clearTavily}
          link="https://app.tavily.com/"
          onChange={(v) => set("tavilyApiKey", v)}
          onClear={() => set("clearTavily", true)}
        />
        <SecretField
          label="Exa API key"
          hint={w.exaKeyHint}
          has={w.hasExaKey}
          value={d.exaApiKey}
          cleared={d.clearExa}
          link="https://dashboard.exa.ai/api-keys"
          onChange={(v) => set("exaApiKey", v)}
          onClear={() => set("clearExa", true)}
        />
        <p className="pane-note">
          {t("Exa memberi kredit gratis $10 per bulan tanpa kartu. Raffia memakai mode lite ($4 per 1.000 pencarian, sekitar 2.500 pencarian per bulan). Kalau kreditnya habis, Exa dijeda 6 jam dan Raffia memakai provider lain.")}
        </p>
        <SecretField
          label="Brave Search API key"
          hint={w.braveKeyHint}
          has={w.hasBraveKey}
          value={d.braveApiKey}
          cleared={d.clearBrave}
          link="https://brave.com/search/api/"
          onChange={(v) => set("braveApiKey", v)}
          onClear={() => set("clearBrave", true)}
        />
        <Field label={t("URL SearXNG")} hint={t("Instance kamu sendiri dengan format json aktif (search.formats di settings.yml).")}>
          <input
            className="field mono-input"
            value={d.searxngUrl}
            placeholder="http://192.168.1.10:8888"
            inputMode="url"
            onChange={(e) => set("searxngUrl", e.target.value)}
          />
        </Field>
        <p className="pane-note">{t("API key disimpan di server agent dan tidak pernah dikirim balik ke browser.")}</p>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Hasil pencarian")}</div>
        <div className="field-grid">
          <Field label={t("Jumlah hasil")}>
            <NumberField value={d.maxResults} min={1} max={20} onChange={(v) => set("maxResults", v)} />
          </Field>
          <Field label={t("Wilayah & bahasa")}>
            <select className="field" value={d.region} onChange={(e) => set("region", e.target.value)}>
              {REGIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {t(l)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="form-field">
          <span>SafeSearch</span>
          <Seg
            value={d.safeSearch}
            options={[
              ["off", t("Mati")],
              ["moderate", t("Sedang")],
              ["strict", t("Ketat")],
            ]}
            onChange={(v) => set("safeSearch", v)}
          />
        </div>
        <Field label={t("Domain yang diblokir")} hint={t("Satu per baris (subdomain ikut). Dibuang dari hasil dan ditolak web_fetch.")}>
          <textarea
            className="field mono-input"
            rows={3}
            value={d.blockedDomains}
            placeholder={t("pinterest.com\ncontoh-spam.net")}
            onChange={(e) => set("blockedDomains", e.target.value)}
          />
        </Field>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">web_fetch</div>
        <div className="field-grid">
          <Field label={t("Batas waktu")}>
            <NumberField value={d.fetchTimeout} min={2} max={120} suffix={t("detik")} onChange={(v) => set("fetchTimeout", v)} />
          </Field>
          <Field label={t("Maks teks per halaman")}>
            <NumberField value={d.fetchMaxChars} min={1000} max={100000} step={1000} suffix={t("karakter")} onChange={(v) => set("fetchMaxChars", v)} />
          </Field>
        </div>
        <Toggle
          label={t("Cadangan lewat Parallel (gratis)")}
          hint={t("Kalau halaman menolak bot, butuh JavaScript, atau berupa PDF, Raffia membacanya lewat server MCP gratis Parallel (tanpa key, tanpa biaya).")}
          checked={d.fetchFallback}
          onChange={(v) => set("fetchFallback", v)}
        />
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Tes pencarian")}</div>
        <div className="field-with-btn">
          <input className="field" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && runTest()} />
          <button type="button" className="btn-secondary" disabled={testing || !q.trim()} onClick={runTest}>
            <IconSearch size={14} /> {testing ? t("Mencari…") : dirty ? t("Simpan & tes") : t("Tes")}
          </button>
        </div>
        {test && "error" in test && <div className="pane-notice err">{test.error}</div>}
        {test && !("error" in test) && (
          <div className="search-test">
            <div className="search-tried">
              {test.tried.map((tr, i) => (
                <span key={i} className={`tried-chip ${tr.error ? "err" : "ok"}`} title={tr.error}>
                  {PROVIDER_NAME[tr.provider]} · {tr.error ? t("gagal") : t("{n} hasil", { n: test.results.length })} · {tr.ms} ms
                </span>
              ))}
              {(test.coolingDown ?? [])
                .filter((c) => !test.tried.some((tr) => tr.provider === c.provider))
                .map((c) => (
                  <span key={c.provider} className="tried-chip cool" title={c.reason}>
                    {PROVIDER_NAME[c.provider]} · {t("dijeda s/d {time}", { time: clock(c.until) })}
                  </span>
                ))}
            </div>
            {test.tried.filter((tr) => tr.error).map((tr, i) => (
              <div key={i} className="pane-note">
                {PROVIDER_NAME[tr.provider]}: {tr.error}
              </div>
            ))}
            {test.results.map((r, i) => (
              <a key={i} className="search-hit" href={r.url} target="_blank" rel="noreferrer">
                <strong>{r.title}</strong>
                <span className="mono-xs">{r.url}</span>
                {r.snippet && <small>{r.snippet}</small>}
              </a>
            ))}
          </div>
        )}
      </section>

      <Footer
        dirty={dirty}
        saving={saving}
        onReset={() => setD({ ...webDraft(settings.defaults.web), braveApiKey: "", tavilyApiKey: "", parallelApiKey: "", keenableApiKey: "", exaApiKey: "" })}
        onSave={save}
      />
    </div>
  );
}

// ----- shell -----

const SHELL_SHORT: Record<ShellChoice, string> = {
  auto: "Auto",
  system: t("Bawaan sistem"),
  pwsh: "PowerShell 7",
  powershell: "Windows PowerShell",
  cmd: "cmd",
  "git-bash": "Git Bash",
  bash: "Bash",
  zsh: "Zsh",
  sh: "sh",
  custom: "Custom",
};

function shellDraft(s: ShellSettings) {
  return {
    timeout: String(Math.round(s.timeoutMs / 1000)),
    maxOutputChars: String(s.maxOutputChars),
    blockedPatterns: s.blockedPatterns.join("\n"),
    confirmEach: s.confirmEach,
    confirmEdits: s.confirmEdits,
    shell: s.shell,
    shellPath: s.shellPath,
  };
}

function ShellPicker({
  value,
  customPath,
  onChange,
  onCustomPath,
}: {
  value: ShellChoice;
  customPath: string;
  onChange: (v: ShellChoice) => void;
  onCustomPath: (v: string) => void;
}) {
  const [info, setInfo] = useState<ShellsInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [test, setTest] = useState<ShellTestResult | null>(null);
  const [testing, setTesting] = useState(false);

  const load = async (rescan = false) => {
    setScanning(true);
    try {
      setInfo(await getShells(rescan));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setScanning(false);
    }
  };
  useEffect(() => {
    load();
  }, []);
  useEffect(() => setTest(null), [value, customPath]);

  const runTest = async () => {
    setTesting(true);
    try {
      setTest(await testShellChoice(value, customPath.trim()));
    } catch (e) {
      setTest({ ok: false, label: SHELL_SHORT[value], path: "", output: (e as Error).message, ms: 0 });
    } finally {
      setTesting(false);
    }
  };

  const os = info?.platform === "win32" ? "Windows" : info?.platform === "darwin" ? "macOS" : info ? "Linux" : "";
  return (
    <section className="pane-card">
      <div className="pane-card-title-row">
        <div className="pane-card-title">{t("Shell yang dipakai")}</div>
        <button type="button" className="ghost-icon sm" title={t("Pindai ulang shell")} aria-label={t("Pindai ulang shell")} onClick={() => load(true)} disabled={scanning}>
          <IconRefresh size={14} className={scanning ? "spin" : ""} />
        </button>
      </div>
      <p className="pane-card-sub">
        {t("Terdeteksi di mesin server Raffia{os}. Mode akses (Read-only / Workspace / Full access) memahami sintaks bash, PowerShell, dan cmd.", { os: os ? ` (${os})` : "" })}
      </p>
      {error && <div className="pane-notice err">{t("Gagal memuat daftar shell: {error}", { error })}</div>}
      <div className="radio-cards shell-cards">
        {(info?.options ?? []).map((o) => {
          const disabled = !o.available;
          const sub =
            o.id === "auto"
              ? t("Sekarang → {label}", { label: tMaybe(info!.auto.label) })
              : o.id === "custom"
                ? t("Isi path executable sendiri")
                : disabled
                  ? t("Tidak ditemukan di mesin ini")
                  : tMaybe(o.hint);
          const where = o.id === "auto" ? info!.auto.path : o.id === "custom" ? null : o.path;
          return (
            <button
              key={o.id}
              type="button"
              disabled={disabled}
              className={`radio-card ${value === o.id ? "active" : ""} ${disabled ? "disabled" : ""}`}
              onClick={() => onChange(o.id)}
              title={where ?? undefined}
            >
              <span className="radio-dot" />
              <span className="radio-text">
                <strong>
                  {tMaybe(o.label)}
                  {o.id === "auto" && <em className="shell-badge">{t("disarankan")}</em>}
                </strong>
                <small>{sub}</small>
                {where && !disabled && <code className="shell-path">{where}</code>}
              </span>
            </button>
          );
        })}
        {!info && !error && <div className="muted">{t("Mendeteksi shell…")}</div>}
      </div>
      {value === "custom" && (
        <Field label={t("Path executable")} hint={t("Contoh: {examples}. Jenis sintaks ditebak dari nama file.", { examples: "C:\\Program Files\\PowerShell\\7\\pwsh.exe, /opt/homebrew/bin/bash" })}>
          <input
            className="field mono-input"
            value={customPath}
            placeholder={info?.platform === "win32" ? "C:\\path\\to\\shell.exe" : "/path/to/shell"}
            onChange={(e) => onCustomPath(e.target.value)}
          />
        </Field>
      )}
      {info?.active.fallback && <div className="pane-notice warn">{t("Setelan tersimpan: {msg}.", { msg: info.active.fallback })}</div>}
      <div className="shell-test-row">
        <button type="button" className="btn-secondary" onClick={runTest} disabled={testing || (value === "custom" && !customPath.trim())}>
          {testing ? t("Menguji…") : t("Tes shell")}
        </button>
        <small className="muted">{t("Menjalankan perintah versi (tidak mengubah apa pun).")}</small>
      </div>
      {test && (
        <div className={`pane-notice ${test.ok ? "ok" : "err"} shell-test-out`}>
          <strong>
            {test.ok ? t("Berhasil") : t("Gagal")} · {tMaybe(test.label)}
            {test.ms ? ` · ${test.ms} ms` : ""}
          </strong>
          {test.path && <code className="shell-path">{test.path}</code>}
          <pre>{test.output}</pre>
        </div>
      )}
    </section>
  );
}

function ShellDetail({ settings, onBack, onSave }: DetailProps) {
  const [d, setD] = useState(() => shellDraft(settings.shell));
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(shellDraft(settings.shell)), [settings.shell]);
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((p) => ({ ...p, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(shellDraft(settings.shell));
  const s = settings.shell;
  return (
    <div className="pane">
      <Head
        title="Shell"
        desc={t("Tool shell menjalankan perintah di shell milikmu sendiri, mulai dari folder workspace. Batasnya diatur mode akses chat (Read-only / Workspace / Full access).")}
        onBack={onBack}
      />
      <ShellPicker
        value={d.shell}
        customPath={d.shellPath}
        onChange={(v) => set("shell", v)}
        onCustomPath={(v) => set("shellPath", v)}
      />
      <section className="pane-card">
        <div className="field-grid">
          <Field label={t("Batas waktu per perintah")} hint={t("Perintah yang lebih lama dihentikan (beserta proses turunannya).")}>
            <NumberField value={d.timeout} min={5} max={1800} suffix={t("detik")} onChange={(v) => set("timeout", v)} />
          </Field>
          <Field label={t("Maks output ke model")} hint={t("Bagian awal + akhir disimpan; error di akhir log tidak hilang.")}>
            <NumberField value={d.maxOutputChars} min={1000} max={200000} step={1000} suffix={t("karakter")} onChange={(v) => set("maxOutputChars", v)} />
          </Field>
        </div>
        <div className="chip-row">
          {[30, 60, 300, 600].map((n) => (
            <button key={n} type="button" className={`pill-btn ${d.timeout === String(n) ? "active" : ""}`} onClick={() => set("timeout", String(n))}>
              {n < 60 ? t("{n} dtk", { n }) : t("{n} mnt", { n: n / 60 })}
            </button>
          ))}
        </div>
      </section>
      <section className="pane-card">
        <Toggle
          label={t("Tanya dulu sebelum setiap perintah")}
          hint={t("Muncul kartu Butuh izin untuk tiap perintah, apa pun mode aksesnya.")}
          checked={d.confirmEach}
          onChange={(v) => set("confirmEach", v)}
        />
        <Toggle
          label={t("Tanya dulu sebelum mengubah file")}
          hint={t("Kartu Butuh izin menampilkan perubahan (diff) sebelum edit_file, write_file, move_file, atau delete_file menulis ke file, apa pun mode aksesnya.")}
          checked={d.confirmEdits}
          onChange={(v) => set("confirmEdits", v)}
        />
      </section>
      <section className="pane-card">
        <Field
          label={t("Pola tambahan yang diblokir")}
          hint={t("Satu per baris — regex (mis. \\bgit\\s+push\\b) atau teks biasa. Daftar bawaan (rm -rf, mkfs, Format-Volume, iwr | iex, …) selalu aktif.")}
        >
          <textarea
            className="field mono-input"
            rows={4}
            value={d.blockedPatterns}
            placeholder={"\\bgit\\s+push\\b\nnpm publish\ndocker system prune"}
            onChange={(e) => set("blockedPatterns", e.target.value)}
          />
        </Field>
      </section>
      <Footer
        dirty={dirty}
        saving={saving}
        onReset={() => setD(shellDraft(settings.defaults.shell))}
        onSave={async () => {
          setSaving(true);
          await onSave({
            shell: {
              timeoutMs: num(d.timeout, s.timeoutMs / 1000) * 1000,
              maxOutputChars: num(d.maxOutputChars, s.maxOutputChars),
              blockedPatterns: lines(d.blockedPatterns),
              confirmEach: d.confirmEach,
              confirmEdits: d.confirmEdits,
              shell: d.shell,
              shellPath: d.shellPath.trim(),
            },
          });
          setSaving(false);
        }}
      />
    </div>
  );
}

// ----- agent loop -----

function agentDraft(a: AgentLoopSettings) {
  return {
    maxSteps: String(a.maxSteps),
    onLimit: a.onLimit,
    parallelTools: a.parallelTools,
    maxParallel: String(a.maxParallel),
    toolTimeout: a.toolTimeoutMs ? String(Math.round(a.toolTimeoutMs / 1000)) : "",
    temperature: a.temperature === null ? "" : String(a.temperature),
    maxTokens: a.maxTokens === null ? "" : String(a.maxTokens),
    vision: a.vision,
    visionModels: a.visionModels.join("\n"),
    maxImages: String(a.maxImages),
    autoCompact: a.autoCompact,
    compactAt: String(a.compactAt),
    compactMode: a.compactMode,
    compactKeepTurns: a.compactKeepTurns ? String(a.compactKeepTurns) : "",
    compactAsk: a.compactAsk,
    compactProviderId: a.compactProviderId,
    compactModel: a.compactModel,
    contextWindow: a.contextWindow === null ? "" : String(a.contextWindow),
    goalMaxRounds: String(a.goalMaxRounds),
    goalMaxTokens: a.goalMaxTokens === null ? "" : String(a.goalMaxTokens),
    testCheck: a.testCheck,
    afterEditCommand: a.afterEditCommand,
    afterEditTest: a.afterEditTest,
    planProviderId: a.planProviderId,
    planModel: a.planModel,
    subagents: a.subagents,
    subagentEdits: a.subagentEdits,
    subagentProviderId: a.subagentProviderId,
    subagentModel: a.subagentModel,
    subagentMaxSteps: String(a.subagentMaxSteps),
  };
}

function AgentDetail({ settings, onBack, onSave }: DetailProps) {
  const [d, setD] = useState(() => agentDraft(settings.agent));
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(agentDraft(settings.agent)), [settings.agent]);
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((p) => ({ ...p, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(agentDraft(settings.agent));
  const a = settings.agent;
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  useEffect(() => {
    listProviders()
      .then((list) => setProviders(list.filter((p) => p.enabled)))
      .catch(() => setProviders([]));
  }, []);
  const ownModel = d.subagentModel.trim() !== "" || d.subagentProviderId !== "";
  const subProvider = providers.find((p) => p.id === d.subagentProviderId);
  const ownSummarizer = d.compactModel.trim() !== "" || d.compactProviderId !== "";
  const sumProvider = providers.find((p) => p.id === d.compactProviderId);
  const ownPlanner = d.planModel.trim() !== "" || d.planProviderId !== "";
  const planProvider = providers.find((p) => p.id === d.planProviderId);
  return (
    <div className="pane">
      <Head
        title="Agent loop"
        desc={t("Satu jawaban = beberapa putaran: model → panggil tool → baca hasil → lanjut. Atur batas dan cara menjalankan tool-nya di sini.")}
        onBack={onBack}
      />
      <section className="pane-card">
        <div className="pane-card-title">{t("Langkah")}</div>
        <Field label={t("Maks langkah tool per jawaban")}>
          <NumberField value={d.maxSteps} min={1} max={100} suffix={t("langkah")} onChange={(v) => set("maxSteps", v)} />
        </Field>
        <div className="form-field">
          <span>{t("Saat batas tercapai")}</span>
          <Seg
            value={d.onLimit}
            options={[
              ["summarize", t("Tulis jawaban akhir")],
              ["stop", t("Berhenti")],
            ]}
            onChange={(v) => set("onLimit", v)}
          />
          <small>
            {d.onLimit === "summarize"
              ? t("Model diminta merangkum hasil yang sudah ada + apa yang belum selesai (tanpa tool). Klik Lanjutkan untuk meneruskan.")
              : t("Berhenti dengan pesan singkat. Klik Lanjutkan untuk meneruskan.")}
          </small>
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Menjalankan tool")}</div>
        <Toggle
          label={t("Jalankan tool read-only secara paralel")}
          hint={t("read_file, search_files, web_search, web_fetch dijalankan bersamaan kalau model memanggil beberapa sekaligus. Shell & aksi browser tetap berurutan.")}
          checked={d.parallelTools}
          onChange={(v) => set("parallelTools", v)}
        />
        <div className="field-grid">
          <Field label={t("Maks paralel")}>
            <NumberField value={d.maxParallel} min={1} max={16} onChange={(v) => set("maxParallel", v)} />
          </Field>
          <Field label={t("Batas waktu per tool")} hint={t("Kosong = tanpa batas. Waktu menunggu izin tidak dihitung.")}>
            <NumberField value={d.toolTimeout} min={5} max={1800} placeholder={t("tanpa batas")} suffix={t("detik")} onChange={(v) => set("toolTimeout", v)} />
          </Field>
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Percakapan panjang")}</div>
        <Toggle
          label={t("Atur otomatis saat hampir penuh")}
          hint={t("Supaya sesi terasa tanpa batas. Riwayat di layar tetap utuh dan bisa dicari; yang berubah hanya ingatan model. Selalu ada tanda di chat.")}
          checked={d.autoCompact}
          onChange={(v) => set("autoCompact", v)}
        />
        <div className="form-field">
          <span>{t("Cara mengatur pesan lama")}</span>
          <Seg<CompactMode>
            value={d.compactMode}
            options={[
              ["summarize", t("Ringkas")],
              ["drop", t("Buang yang lama")],
              ["summarize_drop", t("Ringkas lalu buang")],
            ]}
            onChange={(v) => set("compactMode", v)}
          />
          <small>
            {d.compactMode === "drop"
              ? t("Gratis: pesan lama tidak lagi dikirim ke model, tanpa memanggil model. Raffia tetap bisa mencarinya kalau perlu.")
              : d.compactMode === "summarize"
                ? t("Pesan lama diringkas model. Kalau meringkas gagal, percakapan lanjut tanpa ringkasan (bisa ditolak karena terlalu panjang).")
                : t("Pesan lama diringkas model; yang gagal diringkas dibuang dari ingatan model supaya percakapan tetap muat (bawaan).")}
          </small>
        </div>
        <Toggle
          label={t("Tanya dulu sebelum meringkas atau membuang")}
          hint={t("Muncul kartu dengan tombol Ringkas sekarang / Buang yang lama. Mati = langsung dikerjakan.")}
          checked={d.compactAsk}
          onChange={(v) => set("compactAsk", v)}
        />
        <div className="field-grid">
          <Field label={t("Mulai saat konteks terpakai")} hint={t("Persen dari context window (50–95).")}>
            <NumberField value={d.compactAt} min={50} max={95} suffix="%" onChange={(v) => set("compactAt", v)} />
          </Field>
          <Field label={t("Pesan terbaru yang tetap utuh")} hint={t("Jumlah giliran chat terakhir yang tidak diringkas. Kosong = otomatis.")}>
            <NumberField value={d.compactKeepTurns} min={1} max={50} placeholder={t("otomatis")} suffix={t("giliran")} onChange={(v) => set("compactKeepTurns", v)} />
          </Field>
          <Field label={t("Context window model")} hint={t("Kosong = otomatis per model (dari daftar provider, daftar bawaan, atau pesan error). Isi untuk memaksa satu angka.")}>
            <NumberField value={d.contextWindow} min={4000} step={1000} placeholder={t("otomatis")} suffix={t("token")} onChange={(v) => set("contextWindow", v)} />
          </Field>
        </div>
        {d.compactMode !== "drop" && (
          <div className="form-field">
            <span>{t("Model peringkas")}</span>
            <Seg
              value={ownSummarizer ? "own" : "same"}
              options={[
                ["same", t("Ikuti model chat")],
                ["own", t("Model sendiri")],
              ]}
              onChange={(v) => setD((p) => (v === "same" ? { ...p, compactProviderId: "", compactModel: "" } : { ...p, compactProviderId: p.compactProviderId || providers[0]?.id || "" }))}
            />
            <small>{t("Model yang lebih murah untuk meringkas menghemat biaya.")}</small>
          </div>
        )}
        {d.compactMode !== "drop" && ownSummarizer && (
          <div className="field-grid">
            <Field label={t("Provider")}>
              <select className="field" value={d.compactProviderId} onChange={(e) => set("compactProviderId", e.target.value)}>
                {!sumProvider && <option value={d.compactProviderId}>{d.compactProviderId || "—"}</option>}
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("Model")} hint={!d.compactModel.trim() ? t("Isi nama modelnya, kalau kosong model chat yang meringkas.") : undefined}>
              <input className="field mono-input" list="summarizer-models" value={d.compactModel} placeholder="model-id" onChange={(e) => set("compactModel", e.target.value)} />
              <datalist id="summarizer-models">
                {(sumProvider?.models ?? []).slice(0, 200).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
          </div>
        )}
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Target (/goal)")}</div>
        <p className="pane-card-sub">{t("Ketik /goal lalu targetnya: Raffia terus bekerja sampai pemeriksa terpisah setuju targetnya tercapai, atau sampai batas di bawah. Tambahkan --tes di akhir supaya pemeriksa juga menjalankan perintah tes proyek.")}</p>
        <div className="field-grid">
          <Field label={t("Maks putaran")} hint={t("Satu putaran = satu jawaban + pemeriksaan.")}>
            <NumberField value={d.goalMaxRounds} min={1} max={30} suffix={t("putaran")} onChange={(v) => set("goalMaxRounds", v)} />
          </Field>
          <Field label={t("Batas token")} hint={t("Total token satu target. Kosong = tanpa batas.")}>
            <NumberField value={d.goalMaxTokens} min={10000} step={10000} placeholder={t("tanpa batas")} suffix={t("token")} onChange={(v) => set("goalMaxTokens", v)} />
          </Field>
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Mode Rencana")}</div>
        <div className="form-field">
          <span>{t("Model untuk menyusun rencana")}</span>
          <Seg
            value={ownPlanner ? "own" : "same"}
            options={[
              ["same", t("Ikuti model chat")],
              ["own", t("Model sendiri")],
            ]}
            onChange={(v) =>
              setD((p) => (v === "same" ? { ...p, planProviderId: "", planModel: "" } : { ...p, planProviderId: p.planProviderId || providers[0]?.id || "" }))
            }
          />
          <small>
            {t("Misalnya pakai model yang lebih pintar untuk menyusun rencana di Mode Rencana, lalu model chat biasa (lebih cepat/hemat) yang mengerjakannya saat rencana disetujui.")}
          </small>
        </div>
        {ownPlanner && (
          <div className="field-grid">
            <Field label={t("Provider")}>
              <select className="field" value={d.planProviderId} onChange={(e) => set("planProviderId", e.target.value)}>
                {!planProvider && <option value={d.planProviderId}>{d.planProviderId || "—"}</option>}
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("Model")} hint={!d.planModel.trim() ? t("Isi nama modelnya, kalau kosong Mode Rencana mengikuti model chat.") : undefined}>
              <input className="field mono-input" list="planner-models" value={d.planModel} placeholder="model-id" onChange={(e) => set("planModel", e.target.value)} />
              <datalist id="planner-models">
                {(planProvider?.models ?? []).slice(0, 200).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
          </div>
        )}
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Subagen")}</div>
        <Toggle
          label={t("Izinkan subagen")}
          hint={t("Agent boleh menyerahkan tugas sampingan (mencari di banyak file, membandingkan, memeriksa) ke subagen yang bekerja sendiri lalu melapor. Beberapa bisa jalan bersamaan. Kalau dimatikan, subagen yang sedang jalan langsung berhenti.")}
          checked={d.subagents}
          onChange={(v) => set("subagents", v)}
        />
        {d.subagents && (
          <>
            <Toggle
              label={t("Subagen boleh mengubah file dan menjalankan perintah")}
              hint={t("Mati = subagen hanya membaca dan mencari (bawaan). Nyala = mengikuti mode akses chat, dengan persetujuan yang sama.")}
              checked={d.subagentEdits}
              onChange={(v) => set("subagentEdits", v)}
            />
            <div className="form-field">
              <span>{t("Model subagen")}</span>
              <Seg
                value={ownModel ? "own" : "same"}
                options={[
                  ["same", t("Ikuti model chat")],
                  ["own", t("Model sendiri")],
                ]}
                onChange={(v) => setD((p) => (v === "same" ? { ...p, subagentProviderId: "", subagentModel: "" } : { ...p, subagentProviderId: p.subagentProviderId || providers[0]?.id || "" }))}
              />
              <small>{t("Model sendiri berguna untuk memakai model yang lebih murah atau cepat untuk tugas sampingan.")}</small>
            </div>
            {ownModel && (
              <div className="field-grid">
                <Field label={t("Provider")}>
                  <select className="field" value={d.subagentProviderId} onChange={(e) => set("subagentProviderId", e.target.value)}>
                    {!subProvider && <option value={d.subagentProviderId}>{d.subagentProviderId || "—"}</option>}
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t("Model")} hint={ownModel && !d.subagentModel.trim() ? t("Isi nama modelnya, kalau kosong subagen memakai model chat.") : undefined}>
                  <input className="field mono-input" list="subagent-models" value={d.subagentModel} placeholder="model-id" onChange={(e) => set("subagentModel", e.target.value)} />
                  <datalist id="subagent-models">
                    {(subProvider?.models ?? []).slice(0, 200).map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </Field>
              </div>
            )}
            <Field label={t("Maks langkah per subagen")}>
              <NumberField value={d.subagentMaxSteps} min={1} max={100} suffix={t("langkah")} onChange={(v) => set("subagentMaxSteps", v)} />
            </Field>
          </>
        )}
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Cek tes & aturan setelah edit")}</div>
        <Toggle
          label={t("Tombol \"Cek sekarang\" setelah agent mengubah file")}
          hint={t("Satu klik menjalankan tes proyekmu (npm test, pytest, cargo test, go test, … ditebak otomatis; bisa diganti lewat menu ⋯ workspace → Perintah tes). Kalau tesnya gagal, hasilnya langsung dikirim ke agent untuk diperbaiki.")}
          checked={d.testCheck}
          onChange={(v) => set("testCheck", v)}
        />
        <Toggle
          label={t("Jalankan tes proyek otomatis setiap kali AI selesai mengubah file")}
          hint={t("Menjalankan perintah tes proyek secara otomatis di akhir giliran yang mengubah file, lalu menampilkan hasilnya di Kartu hasil cek.")}
          checked={d.afterEditTest}
          onChange={(v) => set("afterEditTest", v)}
        />
        <Field
          label={t("Perintah otomatis setelah AI mengubah file")}
          hint={t("Misalnya merapikan kode (npx prettier --write . atau npm run lint -- --fix). Kosong = tidak ada. Tidak dijalankan di mode Read-only.")}
        >
          <input
            className="field mono-input"
            value={d.afterEditCommand}
            placeholder="npx prettier --write ."
            onChange={(e) => set("afterEditCommand", e.target.value)}
          />
        </Field>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Gambar dari tool (vision)")}</div>
        <div className="form-field">
          <span>{t("Kirim screenshot browser ke model")}</span>
          <Seg<VisionMode>
            value={d.vision}
            options={[
              ["auto", t("Otomatis")],
              ["always", t("Selalu")],
              ["never", t("Jangan")],
            ]}
            onChange={(v) => set("vision", v)}
          />
          <small>
            {t("Otomatis = hanya untuk model yang dikenali bisa melihat gambar (GPT-4o/4.1/5, Claude, Gemini, Qwen-VL, Llama 4, Gemma 3, Pixtral, …). Model teks tetap jalan — ia menerima path file saja.")}
          </small>
        </div>
        <div className="field-grid">
          <Field label={t("Model vision tambahan")} hint={t("Satu per baris, boleh pakai * (mis. my-vlm-*).")}>
            <textarea className="field mono-input" rows={3} value={d.visionModels} placeholder="omni-route/vision-*" onChange={(e) => set("visionModels", e.target.value)} />
          </Field>
          <Field label={t("Maks gambar per permintaan")} hint={t("Gambar lama diganti teks agar hemat token.")}>
            <NumberField value={d.maxImages} min={1} max={10} onChange={(v) => set("maxImages", v)} />
          </Field>
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">Sampling</div>
        <div className="field-grid">
          <Field label="Temperature" hint={t("Kosong = bawaan provider.")}>
            <NumberField value={d.temperature} min={0} max={2} step={0.1} placeholder={t("bawaan")} onChange={(v) => set("temperature", v)} />
          </Field>
          <Field label={t("Maks token jawaban")} hint={t("Kosong = bawaan provider.")}>
            <NumberField value={d.maxTokens} min={64} step={256} placeholder={t("bawaan")} onChange={(v) => set("maxTokens", v)} />
          </Field>
        </div>
      </section>

      <Footer
        dirty={dirty}
        saving={saving}
        onReset={() => setD(agentDraft(settings.defaults.agent))}
        onSave={async () => {
          setSaving(true);
          await onSave({
            agent: {
              maxSteps: num(d.maxSteps, a.maxSteps),
              onLimit: d.onLimit,
              parallelTools: d.parallelTools,
              maxParallel: num(d.maxParallel, a.maxParallel),
              toolTimeoutMs: d.toolTimeout.trim() ? num(d.toolTimeout, 0) * 1000 : 0,
              temperature: numOrNull(d.temperature),
              maxTokens: numOrNull(d.maxTokens),
              vision: d.vision,
              visionModels: lines(d.visionModels),
              maxImages: num(d.maxImages, a.maxImages),
              autoCompact: d.autoCompact,
              compactAt: num(d.compactAt, a.compactAt),
              compactMode: d.compactMode,
              compactKeepTurns: d.compactKeepTurns.trim() ? num(d.compactKeepTurns, 0) : 0,
              compactAsk: d.compactAsk,
              compactProviderId: d.compactModel.trim() ? d.compactProviderId : "",
              compactModel: d.compactModel.trim(),
              contextWindow: numOrNull(d.contextWindow),
              goalMaxRounds: num(d.goalMaxRounds, a.goalMaxRounds),
              goalMaxTokens: numOrNull(d.goalMaxTokens),
              testCheck: d.testCheck,
              afterEditCommand: d.afterEditCommand.trim(),
              afterEditTest: d.afterEditTest,
              planProviderId: d.planModel.trim() ? d.planProviderId : "",
              planModel: d.planModel.trim(),
              subagents: d.subagents,
              subagentEdits: d.subagentEdits,
              subagentProviderId: d.subagentModel.trim() ? d.subagentProviderId : "",
              subagentModel: d.subagentModel.trim(),
              subagentMaxSteps: num(d.subagentMaxSteps, a.subagentMaxSteps),
            },
          });
          setSaving(false);
        }}
      />
    </div>
  );
}

// ----- voice input -----

const VOICE_LANGS: [string, string][] = [
  ["id", "Bahasa Indonesia"],
  ["en", "English"],
  ["ms", "Bahasa Melayu"],
  ["jv", "Basa Jawa"],
  ["su", "Basa Sunda"],
  ["ja", "日本語"],
  ["ko", "한국어"],
  ["zh", "中文"],
  ["ar", "العربية"],
  ["es", "Español"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["nl", "Nederlands"],
  ["pt", "Português"],
];

function voiceDraft(v: VoiceSettings) {
  return { model: v.model, language: v.language, vocabulary: v.vocabulary.join("\n"), groqApiKey: "", clearGroq: false };
}

function VoiceDetail({ settings, onBack, onSave }: DetailProps) {
  const [d, setD] = useState(() => voiceDraft(settings.voice));
  const [pttSend, setPttSendState] = useState(pttSendEnabled);
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(voiceDraft(settings.voice)), [settings.voice]);
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((p) => ({ ...p, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(voiceDraft(settings.voice));
  const v = settings.voice;
  const willHaveKey = d.groqApiKey.trim() ? true : d.clearGroq ? false : v.hasGroqKey;
  const langs = VOICE_LANGS.some(([c]) => c === d.language) || !d.language ? VOICE_LANGS : [...VOICE_LANGS, [d.language, d.language] as [string, string]];
  return (
    <div className="pane">
      <Head
        title={t("Input suara")}
        desc={t("Klik tombol mic di kotak chat, bicara, lalu klik lagi: suaramu jadi teks di kotak chat. Atau tahan tombol mic (Ctrl+Space di PC) sambil bicara, lalu lepas: teksnya langsung terkirim. Bahasa Indonesia dan Inggris dikenali otomatis.")}
        onBack={onBack}
      />

      <section className="pane-card">
        <div className="pane-card-title">{t("Mesin pengenal suara")}</div>
        <div className={`pane-notice ${willHaveKey ? "ok" : "warn"}`}>
          {willHaveKey
            ? t("Aktif: Groq Whisper. Rekaman dikirim ke Groq untuk diubah jadi teks — berjalan di aplikasi desktop, APK, dan browser.")
            : t("Belum ada API key Groq. Tombol mic memakai pengenal suara bawaan browser, yang hanya jalan di Chrome/Edge — tidak di aplikasi desktop maupun APK.")}
        </div>
        <SecretField
          label="Groq API key"
          hint={v.groqKeyHint}
          has={v.hasGroqKey}
          value={d.groqApiKey}
          cleared={d.clearGroq}
          link="https://console.groq.com/keys"
          onChange={(x) => set("groqApiKey", x)}
          onClear={() => set("clearGroq", true)}
        />
        <p className="pane-note">
          {t("Paket gratis Groq cukup untuk pemakaian pribadi: sekitar 2.000 rekaman atau 8 jam audio per hari. Kalau batasnya tercapai, Groq hanya menolak sementara (tidak ada tagihan) dan Raffia menampilkan pesannya. Key disimpan di server Raffia dan tidak pernah dikirim ke browser.")}
        </p>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Push-to-talk")}</div>
        <Toggle
          label={t("Kirim otomatis saat dilepas")}
          hint={t("Tahan tombol mic atau Ctrl+Space sambil bicara, lalu lepas: teksnya langsung dikirim ke agent. Matikan kalau ingin membaca dulu sebelum mengirim. Setelan ini untuk perangkat ini saja.")}
          checked={pttSend}
          onChange={(v) => {
            setPttSend(v);
            setPttSendState(v);
          }}
        />
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Model & bahasa")}</div>
        <div className="form-field">
          <span>Model</span>
          <Seg<VoiceModel>
            value={d.model}
            options={[
              ["whisper-large-v3-turbo", t("Turbo (cepat)")],
              ["whisper-large-v3", t("Large v3 (paling akurat)")],
            ]}
            onChange={(x) => set("model", x)}
          />
          <small>
            {d.model === "whisper-large-v3-turbo"
              ? t("whisper-large-v3-turbo — cepat dan cukup akurat untuk dikte sehari-hari.")
              : t("whisper-large-v3 — sedikit lebih akurat untuk aksen atau istilah sulit, sedikit lebih lambat.")}
          </small>
        </div>
        <Field
          label={t("Bahasa")}
          hint={t("Otomatis = Whisper mendeteksi bahasanya sendiri (Indonesia, Inggris, campuran). Pilih satu bahasa kalau hasilnya sering salah bahasa.")}
        >
          <select className="field" value={d.language} onChange={(e) => set("language", e.target.value)}>
            <option value="">{t("Otomatis (deteksi)")}</option>
            {langs.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </Field>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Kamus istilah")}</div>
        <Field
          label={t("Kata yang sering kamu ucapkan")}
          hint={t("Satu per baris (atau pisahkan dengan koma): nama orang, project, aplikasi, istilah teknis. Whisper jadi lebih sering menulisnya dengan ejaan yang benar. Maks ±600 karakter.")}
        >
          <textarea
            className="field mono-input"
            rows={4}
            value={d.vocabulary}
            placeholder={"Raffia\nFreeLLMAPI\nTailscale\nDeepSeek Harness"}
            onChange={(e) => set("vocabulary", e.target.value)}
          />
        </Field>
      </section>

      <Footer
        dirty={dirty}
        saving={saving}
        onReset={() => setD({ ...voiceDraft(settings.defaults.voice), groqApiKey: d.groqApiKey, clearGroq: d.clearGroq })}
        onSave={async () => {
          setSaving(true);
          await onSave({
            voice: {
              model: d.model,
              language: d.language,
              vocabulary: d.vocabulary.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean),
              ...(d.groqApiKey.trim() ? { groqApiKey: d.groqApiKey.trim() } : d.clearGroq ? { groqApiKey: null } : {}),
            },
          });
          setSaving(false);
        }}
      />
    </div>
  );
}

// ----- Kendali PC (find, install and open apps; Windows first) -----

const APP_INSTALLER_URL = "ms-windows-store://pdp/?productid=9NBLGGH4NNS1";

function PcDetail({ settings, onBack, onSave }: DetailProps) {
  const fromSettings = (pc: BuiltinSettingsPublic["pc"]) => ({
    enabled: pc.enabled,
    askInstall: pc.askInstall,
    control: pc.control,
    askSteps: pc.askSteps,
    blockedApps: pc.blockedApps.join("\n"),
    liveView: pc.liveView,
    screenshots: pc.screenshots,
  });
  const saved = fromSettings(settings.pc);
  const [d, setD] = useState(() => fromSettings(settings.pc));
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<PcStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  useEffect(() => setD(fromSettings(settings.pc)), [settings.pc]);
  useEffect(() => {
    let alive = true;
    getPcStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatusFailed(true));
    return () => {
      alive = false;
    };
  }, []);
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((p) => ({ ...p, [k]: v }));
  const dirty = (Object.keys(saved) as (keyof typeof saved)[]).some((k) => d[k] !== saved[k]);
  const unsupported = !settings.pc.supported || (status !== null && !status.supported);
  const examples = [t("Buka Notepad"), t("Pasang VLC lalu buka"), t("Buka pengaturan Bluetooth")];
  const controlExamples = [
    t("Di Notepad, tulis daftar belanja lalu simpan"),
    t("Buka Kalkulator dan hitung 125 × 48"),
    t("Matikan Bluetooth di Pengaturan Windows"),
    t("Di File Explorer, pindahkan laporan.docx ke folder Arsip"),
  ];
  const controlOn = d.enabled && d.control && !unsupported;
  return (
    <div className="pane">
      <Head
        title={t("Kendali PC")}
        desc={t("Agent bisa mencari, memasang, dan membuka aplikasi di PC kamu — dan kalau kamu izinkan, juga mengklik dan mengetik di dalam aplikasi. Sebelum memasang aplikasi, selalu muncul pertanyaan “Pasang …? Ya / Tidak”.")}
        onBack={onBack}
      />

      <section className="pane-card">
        <Toggle
          label={t("Nyalakan Kendali PC")}
          hint={t("Mati secara bawaan. Kalau dinyalakan, agent boleh melihat daftar aplikasi, mencari aplikasi di winget, memasang (setelah kamu jawab Ya), dan membuka aplikasi.")}
          checked={d.enabled && !unsupported}
          onChange={(v) => !unsupported && set("enabled", v)}
        />
        {status === null && !statusFailed && <div className="pane-note">{t("Memeriksa PC ini…")}</div>}
        {statusFailed && <div className="pane-notice warn">{t("Status PC tidak bisa dibaca. Coba buka halaman ini lagi.")}</div>}
        {status && !status.supported && (
          <div className="pane-notice warn">{t("Kendali PC baru tersedia untuk Windows. Linux menyusul.")}</div>
        )}
        {status?.supported && status.winget && (
          <div className="pane-notice ok">
            {t("Siap: Windows dengan winget {version}.", { version: status.wingetVersion ?? "" })}
          </div>
        )}
        {status?.supported && !status.winget && (
          <div className="pane-notice warn">
            {t("winget belum ada di PC ini, jadi agent belum bisa memasang aplikasi (membuka aplikasi tetap bisa). Pasang “App Installer” dari Microsoft Store.")}{" "}
            <a href={APP_INSTALLER_URL} target="_blank" rel="noreferrer">
              {t("Buka Microsoft Store")}
            </a>
          </div>
        )}
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Izin")}</div>
        <Toggle
          label={t("Tanya dulu sebelum memasang, juga di mode Full access")}
          hint={t("Di mode Read-only dan Workspace, pertanyaan Ya / Tidak selalu muncul. Matikan ini kalau di mode Full access agent boleh langsung memasang.")}
          checked={d.askInstall}
          onChange={(v) => set("askInstall", v)}
        />
        <p className="pane-note">
          {t("Membuka aplikasi tidak perlu izin, kecuali di mode Read-only. Windows bisa menampilkan pertanyaan izin admin (UAC) saat memasang: klik Ya kalau kamu setuju.")}
        </p>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Kendalikan isi aplikasi")}</div>
        <Toggle
          label={t("Agent boleh mengklik dan mengetik di aplikasi")}
          hint={t("Mati secara bawaan. Agent membaca tombol, kolom, dan menu sebuah jendela (tanpa tangkapan layar, jadi semua model bisa), lalu mengklik, mengetik, dan menekan pintasan. Selama itu, mouse dan keyboard PC dipakai agent.")}
          checked={controlOn}
          onChange={(v) => d.enabled && !unsupported && set("control", v)}
        />
        {!d.enabled && !unsupported && <p className="pane-note">{t("Nyalakan Kendali PC dulu.")}</p>}
        <Field label={t("Minta izin")} hint={t("Langkah berisiko — kirim, hapus, bayar, tutup aplikasi, tekan Enter — selalu ditanya, juga setelah “Setujui semua”. Mode akses Read-only menanyakan setiap langkah.")}>
          <select className="field" value={d.askSteps} disabled={!controlOn} onChange={(e) => set("askSteps", e.target.value as PcAskSteps)}>
            <option value="every">{t("Setiap langkah (disarankan)")}</option>
            <option value="risky">{t("Hanya langkah berisiko")}</option>
          </select>
        </Field>
        <Field
          label={t("Aplikasi terlarang")}
          hint={t("Satu per baris: nama aplikasi (proses) atau kata di judul jendela. Agent tidak boleh membaca atau mengendalikannya. Bawaan: pengelola password dan aplikasi bank.")}
        >
          <textarea className="field mono-input" rows={5} value={d.blockedApps} disabled={!controlOn} onChange={(e) => set("blockedApps", e.target.value)} />
        </Field>
        <Toggle
          label={t("Tonton langsung di panel kanan")}
          hint={t("Setelah tiap langkah, panel kanan → Agent menampilkan gambar kecil jendela yang sedang dikendalikan. Gambar ini tidak dikirim ke AI dan tidak disimpan di chat.")}
          checked={controlOn && d.liveView}
          onChange={(v) => controlOn && set("liveView", v)}
        />
        <Toggle
          label={t("Cadangan screenshot untuk aplikasi yang tidak terbaca")}
          hint={t("Untuk game atau aplikasi yang tombolnya tidak bisa dibaca: agent mengirim gambar jendela itu (dengan kotak bernomor dan garis koordinat) ke AI, lalu mengklik di titik tertentu. Hanya untuk model yang bisa melihat gambar. Jendela lain tidak ikut tergambar, dan gambarnya tidak disimpan di chat.")}
          checked={controlOn && d.screenshots}
          onChange={(v) => controlOn && set("screenshots", v)}
        />
        <ul className="pane-list">
          <li>{t("Password dan kode OTP/PIN selalu diisi kamu sendiri lewat “Ambil alih sebentar” — agent menunggu sampai kamu klik Lanjutkan.")}</li>
          <li>{t("Mau ambil alih? Gerakkan mouse, klik Stop di bar “Agent mengendalikan PC”, atau tekan Ctrl+Alt+Shift+Backspace (aplikasi desktop).")}</li>
          <li>{t("Jendela Raffia sendiri dan jendela login Windows tidak pernah dikendalikan agent.")}</li>
          <li>{t("Agent juga bisa menggulir, menyeret (mis. file ke folder), klik kanan untuk membuka menu, dan menunggu sampai proses selesai. Menyeret ke Tempat Sampah selalu ditanya.")}</li>
          <li>{t("Browser (Chrome, Edge, Firefox, dll.) tidak dikendalikan lewat sini: urusan website selalu lewat plugin Browser, yang punya daftar situs terlarang.")}</li>
        </ul>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Contoh perintah")}</div>
        <ul className="pane-list">
          {(controlOn ? [...examples, ...controlExamples] : examples).map((x) => (
            <li key={x}>“{x}”</li>
          ))}
        </ul>
      </section>

      <Footer
        dirty={dirty}
        saving={saving}
        onReset={() => setD(fromSettings({ ...settings.defaults.pc, supported: settings.pc.supported }))}
        onSave={async () => {
          setSaving(true);
          await onSave({ pc: { enabled: d.enabled, askInstall: d.askInstall, control: d.control, askSteps: d.askSteps, blockedApps: lines(d.blockedApps), liveView: d.liveView, screenshots: d.screenshots } });
          setSaving(false);
        }}
      />
    </div>
  );
}

// ----- browser (bundled @raffia/dsh-browser plugin config) -----

/** Same list as DEFAULT_BLOCKED_HOSTS in packages/plugin-browser/src/safety.ts (Indonesian internet banking). */
const BROWSER_BLOCKED_DEFAULT = [
  "klikbca.com",
  "bca.co.id",
  "bri.co.id",
  "bankmandiri.co.id",
  "bni.co.id",
  "btn.co.id",
  "bankbsi.co.id",
  "cimbniaga.co.id",
  "danamon.co.id",
  "permatabank.com",
  "ocbc.id",
  "jenius.com",
  "maybank.co.id",
];

const BROWSER_KINDS: { id: string; label: string }[] = [
  { id: "auto", label: "" },
  { id: "chrome", label: "Chrome" },
  { id: "edge", label: "Edge" },
  { id: "brave", label: "Brave" },
  { id: "helium", label: "Helium" },
];

const strList = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === "string") : null);

function browserDraft(c: Record<string, unknown>) {
  const str = (k: string) => (typeof c[k] === "string" ? (c[k] as string) : "");
  const kind = str("browser").toLowerCase();
  return {
    cdpUrl: str("cdpUrl"),
    autoLaunch: c.autoLaunch === true,
    readOnly: c.readOnly === true,
    screenshotToModel: c.screenshotToModel !== false,
    allowHosts: (strList(c.allowHosts) ?? []).join("\n"),
    blockHosts: (strList(c.blockHosts) ?? BROWSER_BLOCKED_DEFAULT).join("\n"),
    maxSnapshotElements: typeof c.maxSnapshotElements === "number" ? String(c.maxSnapshotElements) : "150",
    browser: BROWSER_KINDS.some((k) => k.id === kind) ? kind : "auto",
    browserPath: str("browserPath"),
    userDataDir: str("userDataDir"),
    keepActiveInBackground: c.keepActiveInBackground !== false,
    autoCloseTabs: c.autoCloseTabs !== false,
    maxAgentTabs: typeof c.maxAgentTabs === "number" ? String(c.maxAgentTabs) : "5",
    trustedHosts: (strList(c.trustedHosts) ?? []).join("\n"),
    dialogPolicy: c.dialogPolicy === "accept" || c.dialogPolicy === "dismiss" ? (c.dialogPolicy as string) : "ask",
    cookieBanners: c.cookieBanners !== false,
    liveView: c.liveView !== false,
    snapshotAfterAction: c.snapshotAfterAction !== false,
    downloadMode: str("downloadFolder").trim() ? "custom" : "workspace",
    downloadFolder: str("downloadFolder"),
    userDownloadsToFolder: c.userDownloadsToFolder === true,
  };
}

const BROWSER_DEFAULTS = browserDraft({});

function BrowserDetail({ browser, busy, onBack, onBrowserToggle, onBrowserSave, onBrowserReload }: DetailProps) {
  const [d, setD] = useState(() => browserDraft(browser?.config ?? {}));
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(browserDraft(browser?.config ?? {})), [browser?.config]);
  if (!browser) {
    return (
      <div className="pane">
        <Head title="Browser" desc={t("Plugin bawaan @raffia/dsh-browser tidak ditemukan di server.")} onBack={onBack} />
      </div>
    );
  }
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((p) => ({ ...p, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(browserDraft(browser.config));
  const profileHint = `~/.raffia-${d.browser === "auto" ? "chrome" : d.browser}-profile`;
  const picker = desktopBridge()?.dialogs;
  const customFolder = d.downloadMode === "custom";
  const folderError =
    customFolder && !d.downloadFolder.trim()
      ? t("Isi folder unduhan, atau pilih “Folder kerja chat”.")
      : customFolder && !looksLikeFolder(d.downloadFolder)
        ? t("Tulis path lengkap, mis. {example}.", { example: desktopBridge()?.platform === "win32" ? "D:\\Unduhan" : "~/Unduhan" })
        : "";
  const pickFolder = async () => {
    const chosen = await picker?.pickFolder(d.downloadFolder.trim() || undefined).catch(() => null);
    if (chosen) set("downloadFolder", chosen);
  };
  return (
    <div className="pane">
      <Head
        title="Browser"
        desc={t("Plugin bawaan @raffia/dsh-browser: agent memakai Chrome/Edge/Brave/Helium kamu sendiri (beserta sesi login-nya) via CDP. Aksi baca bebas; klik, ketik, buka tab, unduh, dan unggah minta izin (kecuali mode Full access dan situs yang selalu diizinkan).")}
        onBack={onBack}
      />
      <section className="pane-card">
        <div className="pane-card-head">
          <div>
            <div className="pane-card-title">
              {browser.name} <span className="mono-xs plugin-version">v{browser.version}</span>{" "}
              <span className={`state-chip ${browser.state}`}>{browser.enabled ? browser.state : t("nonaktif")}</span>
            </div>
            <div className="pane-card-sub">
              Tool: {browser.tools.map((tool) => tool.name).join(", ") || "—"}
              {browser.error ? ` · ${browser.error}` : ""}
            </div>
          </div>
          <span className="set-row">
            <button type="button" className="pill-btn" disabled={Boolean(busy)} onClick={() => onBrowserReload(browser)}>
              <IconRefresh size={12} /> {t("Muat ulang")}
            </button>
            <label className={`switch ${busy ? "busy" : ""}`} title={browser.enabled ? t("Nonaktifkan") : t("Aktifkan")}>
              <input type="checkbox" checked={browser.enabled} disabled={Boolean(busy)} onChange={() => onBrowserToggle(browser)} />
              <span className="switch-track" />
            </label>
          </span>
        </div>
        {busy && <div className="pane-note">{busy}</div>}
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Koneksi")}</div>
        <Field label="CDP URL" hint={t("Kosong = CDP_TARGET di .env atau http://127.0.0.1:9222")}>
          <input className="field mono-input" value={d.cdpUrl} placeholder="http://127.0.0.1:9222" onChange={(e) => set("cdpUrl", e.target.value)} />
        </Field>
        <Toggle
          label={t("Buka browser otomatis")}
          hint={t("Kalau belum ada browser di port CDP, Raffia membukanya dengan profil khusus (login sekali, sesi tersimpan).")}
          checked={d.autoLaunch}
          onChange={(v) => set("autoLaunch", v)}
        />
        <Field
          label={t("Browser yang dipakai")}
          hint={t("Otomatis = Chrome, lalu Edge, Brave, Helium (yang pertama terpasang). Tiap browser punya profil Raffia sendiri.")}
        >
          <select className="field" value={d.browser} onChange={(e) => set("browser", e.target.value)}>
            {BROWSER_KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.id === "auto" ? t("Otomatis") : k.label}
              </option>
            ))}
          </select>
        </Field>
        <div className="field-grid">
          <Field label={t("Path browser")} hint={t("Kosong = deteksi otomatis")}>
            <input className="field mono-input" value={d.browserPath} placeholder={t("otomatis")} onChange={(e) => set("browserPath", e.target.value)} />
          </Field>
          <Field label={t("Folder profil")} hint={t("Default {dir}", { dir: profileHint })}>
            <input className="field mono-input" value={d.userDataDir} placeholder={profileHint} onChange={(e) => set("userDataDir", e.target.value)} />
          </Field>
        </div>
        <Toggle
          label={t("Tetap jalan saat diminimalkan")}
          hint={t("Halaman tidak diperlambat saat jendela browser diminimalkan atau tertutup jendela lain. Berlaku saat Raffia yang membuka browser.")}
          checked={d.keepActiveInBackground}
          onChange={(v) => set("keepActiveInBackground", v)}
        />
        <p className="pane-note">
          {t("Atau jalankan sendiri:")} <span className="mono-xs">scripts/launch-chrome.sh</span> /{" "}
          <span className="mono-xs">launch-chrome.ps1</span>.
        </p>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Keamanan & cara kerja")}</div>
        <Toggle
          label={t("Mode read-only")}
          hint={t("Hanya melihat dan membaca halaman. Klik, ketik, buka tab, unduh, dan unggah dimatikan total.")}
          checked={d.readOnly}
          onChange={(v) => set("readOnly", v)}
        />
        <Field
          label={t("Situs yang selalu diizinkan")}
          hint={t("Satu per baris, subdomain ikut. Di situs ini klik dan ketik agent tidak minta izin lagi (diisi juga lewat tombol “Selalu izinkan di …”). Mode akses Read-only tetap bertanya.")}
        >
          <textarea className="field mono-input" rows={3} value={d.trustedHosts} placeholder={"chatgpt.com"} onChange={(e) => set("trustedHosts", e.target.value)} />
        </Field>
        <Field label={t("Domain yang boleh dibuka")} hint={t("Satu per baris; kosong = semua. Berlaku untuk open_url & navigate.")}>
          <textarea className="field mono-input" rows={3} value={d.allowHosts} placeholder={"tokopedia.com\nmail.google.com"} onChange={(e) => set("allowHosts", e.target.value)} />
        </Field>
        <Field
          label={t("Situs terlarang")}
          hint={t("Satu per baris, subdomain ikut. Agent tidak boleh membuka, membaca, atau memakai situs ini. Bawaan: internet banking Indonesia.")}
        >
          <textarea className="field mono-input" rows={4} value={d.blockHosts} onChange={(e) => set("blockHosts", e.target.value)} />
        </Field>
        <p className="pane-note">
          {t("Selalu: password dan kode OTP/verifikasi diisi kamu sendiri lewat “Ambil alih sebentar” — agent menunggu sampai kamu klik Lanjutkan. Nomor kartu disamarkan (••••) sebelum dibaca model.")}
        </p>
        <div className="field-grid">
          <Field label={t("Maks elemen per snapshot")} hint={t("Elemen interaktif bernomor (ref) untuk model teks.")}>
            <NumberField value={d.maxSnapshotElements} min={20} max={1000} step={10} onChange={(v) => set("maxSnapshotElements", v)} />
          </Field>
          <div className="form-field">
            <span>&nbsp;</span>
            <Toggle
              label={t("Screenshot ke model vision")}
              hint={t("Diatur lebih lanjut di Agent loop → vision.")}
              checked={d.screenshotToModel}
              onChange={(v) => set("screenshotToModel", v)}
            />
          </div>
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Tab & file")}</div>
        <div className="field-grid">
          <div className="form-field">
            <span>&nbsp;</span>
            <Toggle
              label={t("Rapikan tab otomatis")}
              hint={t("Setelah agent selesai menjawab, tab yang dibukanya ditutup (tab terakhir tetap terbuka). Tab milikmu tidak pernah ditutup.")}
              checked={d.autoCloseTabs}
              onChange={(v) => set("autoCloseTabs", v)}
            />
          </div>
          <Field label={t("Maks tab agent")} hint={t("Tab agent paling lama ditutup kalau lebih dari ini.")}>
            <NumberField value={d.maxAgentTabs} min={1} max={20} step={1} onChange={(v) => set("maxAgentTabs", v)} />
          </Field>
        </div>
        <div className="form-field">
          <span>{t("Folder unduhan")}</span>
          <Seg
            value={d.downloadMode}
            options={[
              ["workspace", t("Folder kerja chat")],
              ["custom", t("Folder pilihan")],
            ]}
            onChange={(v) => set("downloadMode", v)}
          />
          <small>
            {customFolder
              ? t("File yang diunduh agent (dan tabel yang disimpannya) masuk ke folder ini. Kalau folder ini di luar folder kerja, agent hanya bisa membaca isinya di mode Full access.")
              : t("File yang diunduh agent masuk ke folder kerja chat, di subfolder downloads.")}
          </small>
        </div>
        {customFolder && (
          <>
            <div className="form-field">
              <span>{t("Lokasi folder")}</span>
              <div className="set-row">
                <input
                  className="field mono-input"
                  value={d.downloadFolder}
                  placeholder={desktopBridge()?.platform === "win32" ? "D:\\Unduhan" : "~/Unduhan"}
                  aria-label={t("Lokasi folder")}
                  aria-invalid={Boolean(folderError)}
                  onChange={(e) => set("downloadFolder", e.target.value)}
                />
                {picker && (
                  <button type="button" className="pill-btn" onClick={() => void pickFolder()}>
                    <IconFolderOpen size={12} /> {t("Pilih…")}
                  </button>
                )}
              </div>
              {folderError ? (
                <div className="form-error">{folderError}</div>
              ) : (
                <small>{t("Dibuat otomatis kalau belum ada. ~ = folder pengguna.")}</small>
              )}
            </div>
            <Toggle
              label={t("Unduhan dari tab milikmu juga ke sini")}
              hint={t("Mati = file yang kamu unduh sendiri di browser tetap masuk ke folder Downloads.")}
              checked={d.userDownloadsToFolder}
              onChange={(v) => set("userDownloadsToFolder", v)}
            />
          </>
        )}
        <p className="pane-note">{t("Agent hanya bisa mengunggah file dari folder kerja dan folder unduhan.")}</p>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">{t("Pop-up & tampilan")}</div>
        <Field
          label={t("Pop-up konfirmasi di halaman")}
          hint={t("Mis. “Yakin mau menghapus?” atau “Yakin mau keluar?”. Pop-up pemberitahuan biasa selalu di-OK otomatis. Semua dilaporkan ke agent.")}
        >
          <select className="field" value={d.dialogPolicy} onChange={(e) => set("dialogPolicy", e.target.value)}>
            <option value="ask">{t("Tanya agent dulu (halaman menunggu jawaban)")}</option>
            <option value="accept">{t("Selalu terima (OK)")}</option>
            <option value="dismiss">{t("Selalu tolak (Batal)")}</option>
          </select>
        </Field>
        <Toggle
          label={t("Tutup banner cookie otomatis")}
          hint={t("Banner persetujuan cookie ditutup (pilih tolak/hanya yang perlu kalau ada) supaya tidak menghalangi agent.")}
          checked={d.cookieBanners}
          onChange={(v) => set("cookieBanners", v)}
        />
        <Toggle
          label={t("Tonton langsung")}
          hint={t("Gambar kecil halaman yang sedang dipakai agent muncul di panel kanan → Agent, lengkap dengan tombol Stop. Bisa dilihat juga dari HP.")}
          checked={d.liveView}
          onChange={(v) => set("liveView", v)}
        />
        <Toggle
          label={t("Kirim isi halaman setelah tiap langkah")}
          hint={t("Setelah klik, ketik, atau pindah halaman, agent langsung menerima daftar elemen terbaru. Langkahnya lebih sedikit dan lebih cepat, tapi tiap langkah memakai sedikit lebih banyak token.")}
          checked={d.snapshotAfterAction}
          onChange={(v) => set("snapshotAfterAction", v)}
        />
      </section>

      <Footer
        dirty={dirty}
        blocked={Boolean(folderError)}
        saving={saving}
        onReset={() => setD(BROWSER_DEFAULTS)}
        onSave={async () => {
          if (folderError) return;
          setSaving(true);
          const config: Record<string, unknown> = {
            ...browser.config,
            cdpUrl: d.cdpUrl.trim(),
            autoLaunch: d.autoLaunch,
            readOnly: d.readOnly,
            screenshotToModel: d.screenshotToModel,
            allowHosts: lines(d.allowHosts),
            blockHosts: lines(d.blockHosts),
            maxSnapshotElements: num(d.maxSnapshotElements, 150),
            browser: d.browser,
            keepActiveInBackground: d.keepActiveInBackground,
            autoCloseTabs: d.autoCloseTabs,
            maxAgentTabs: num(d.maxAgentTabs, 5),
            trustedHosts: lines(d.trustedHosts),
            dialogPolicy: d.dialogPolicy,
            cookieBanners: d.cookieBanners,
            liveView: d.liveView,
            snapshotAfterAction: d.snapshotAfterAction,
          };
          if (d.browserPath.trim()) config.browserPath = d.browserPath.trim();
          else delete config.browserPath;
          if (d.userDataDir.trim()) config.userDataDir = d.userDataDir.trim();
          else delete config.userDataDir;
          // "Folder kerja chat" = no folder stored; the server checks and creates a chosen one
          config.downloadFolder = customFolder ? d.downloadFolder.trim() : "";
          config.userDownloadsToFolder = customFolder && d.userDownloadsToFolder;
          await onBrowserSave(browser, config);
          setSaving(false);
        }}
      />
    </div>
  );
}
