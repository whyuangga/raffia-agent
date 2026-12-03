import { useEffect, useMemo, useState, type ReactNode } from "react";
import type {
  AgentLoopSettings,
  BuiltinSettingsPatch,
  BuiltinSettingsPublic,
  InstalledPlugin,
  ShellChoice,
  ShellSettings,
  ShellsInfo,
  ShellTestResult,
  VisionMode,
  WebSearchProvider,
  WebSearchResponse,
  WebSearchStatus,
  WebSettings,
} from "@rune/shared";
import { clearWebSearchCooldown, getShells, getWebSearchStatus, testShellChoice, testWebSearch } from "../../api";
import {
  IconChevronLeft,
  IconChevronRight,
  IconExternal,
  IconEye,
  IconEyeOff,
  IconGlobe,
  IconMonitor,
  IconRefresh,
  IconSearch,
  IconSparkles,
  IconTerminal,
} from "../icons";

export type BuiltinId = "web" | "shell" | "agent" | "browser";

export const BROWSER_PLUGIN = "@rune/dsh-browser";

const PROVIDERS: { id: WebSearchProvider; name: string; hint: string }[] = [
  { id: "duckduckgo", name: "DuckDuckGo", hint: "Gratis, tanpa API key" },
  { id: "parallel", name: "Parallel", hint: "Gratis tanpa key (batas lebih rendah) · key opsional" },
  { id: "tavily", name: "Tavily", hint: "API key · paket gratis, khusus agent AI" },
  { id: "brave", name: "Brave Search", hint: "API key · kredit gratis butuh kartu kredit" },
  { id: "searxng", name: "SearXNG", hint: "Self-hosted · cukup isi URL" },
];

const clock = (ms: number) => new Date(ms).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });

const PROVIDER_NAME = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.name])) as Record<WebSearchProvider, string>;

const REGIONS: [string, string][] = [
  ["id-id", "Indonesia"],
  ["wt-wt", "Global (tanpa wilayah)"],
  ["us-en", "Amerika Serikat"],
  ["uk-en", "Inggris"],
  ["sg-en", "Singapura"],
  ["my-ms", "Malaysia"],
  ["au-en", "Australia"],
  ["jp-jp", "Jepang"],
  ["de-de", "Jerman"],
];

const secs = (ms: number) => `${Math.round(ms / 1000)} dtk`;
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
      title: "Pencarian & ambil web",
      desc: "Provider untuk web_search dan batas web_fetch.",
      meta: settings ? PROVIDER_NAME[settings.web.searchProvider] : undefined,
    },
    {
      id: "shell",
      icon: <IconTerminal size={18} />,
      title: "Shell",
      desc: "Pilih shell (Auto, PowerShell, cmd, bash, …), batas waktu, pola yang diblokir.",
      meta: settings ? `${SHELL_SHORT[settings.shell.shell] ?? "Auto"} · ${secs(settings.shell.timeoutMs)}` : undefined,
    },
    {
      id: "agent",
      icon: <IconSparkles size={18} />,
      title: "Agent loop",
      desc: "Cara agent menjalankan tool: batas langkah, paralel, vision.",
      meta: settings ? `${settings.agent.maxSteps} langkah` : undefined,
    },
  ];
  if (browser) {
    rows.push({
      id: "browser",
      icon: <IconMonitor size={18} />,
      title: "Browser",
      desc: "Kendalikan Chrome/Edge/Brave desktop kamu via CDP.",
      meta: browser.enabled ? (browser.state === "active" ? "Aktif" : browser.state) : "Nonaktif",
    });
  }
  return (
    <section className="builtin-section">
      <div className="builtin-section-title">Pengaturan plugin bawaan</div>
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
}: {
  dirty: boolean;
  saving: boolean;
  onReset: () => void;
  onSave: () => void;
}) {
  return (
    <div className="pane-footer">
      <button type="button" className="text-btn" onClick={onReset} style={{ marginRight: "auto" }}>
        Kembalikan default
      </button>
      <button type="button" className="btn-primary" disabled={!dirty || saving} onClick={onSave}>
        {saving ? "Menyimpan…" : dirty ? "Simpan" : "Tersimpan"}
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
  clearBrave: boolean;
  clearTavily: boolean;
  clearParallel: boolean;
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
    clearBrave: false,
    clearTavily: false,
    clearParallel: false,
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
          Dapatkan API key <IconExternal size={12} />
        </a>
      </span>
      <div className="field-with-btn">
        <input
          className="field mono-input"
          type={show ? "text" : "password"}
          value={value}
          autoComplete="off"
          placeholder={has && !cleared ? `Tersimpan: ${hint} — ketik untuk mengganti` : optional ?? "Tempel API key"}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" className="ghost-icon" onClick={() => setShow(!show)} aria-label="Tampilkan">
          {show ? <IconEyeOff size={15} /> : <IconEye size={15} />}
        </button>
        {has && !cleared && !hint.startsWith(".env") && (
          <button type="button" className="text-btn danger" onClick={onClear}>
            Hapus
          </button>
        )}
      </div>
      {cleared && <small>Key akan dihapus saat disimpan.</small>}
      {hint.startsWith(".env") && <small>Diambil dari {hint}. Isi di sini untuk menimpanya.</small>}
    </label>
  );
}

function WebDetail({ settings, onBack, onSave }: DetailProps) {
  const [d, setD] = useState<WebDraft>(() => webDraft(settings.web));
  const [saving, setSaving] = useState(false);
  const [q, setQ] = useState("berita teknologi Indonesia hari ini");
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
    (d.searchProvider === "searxng" && !d.searxngUrl.trim());

  return (
    <div className="pane">
      <Head
        title="Pencarian & ambil web"
        desc="web_search mencari lewat provider di bawah (tanpa membuka browser kamu); web_fetch membaca isi halaman. Keduanya hanya membaca, jadi tidak butuh izin."
        onBack={onBack}
      />

      <section className="pane-card">
        <div className="pane-card-title">Provider pencarian</div>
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
                <small>{p.hint}</small>
              </span>
            </button>
          ))}
        </div>
        {needsKey && (
          <div className="pane-notice err">
            {PROVIDER_NAME[d.searchProvider]} butuh {d.searchProvider === "searxng" ? "URL" : "API key"} — isi di bawah.
            {d.fallback ? " Sementara itu Rune memakai DuckDuckGo." : ""}
          </div>
        )}
        <Toggle
          label="Pakai provider cadangan kalau gagal"
          hint="Urutan cadangan: DuckDuckGo → Parallel → SearXNG → Tavily → Brave (yang sudah dikonfigurasi). Provider yang baru gagal dijeda sebentar dan dicoba paling akhir."
          checked={d.fallback}
          onChange={(v) => set("fallback", v)}
        />
      </section>

      {status && (
        <section className="pane-card">
          <div className="pane-card-title-row">
            <div className="pane-card-title">Status provider</div>
            <button type="button" className="text-btn" onClick={() => loadStatus(true)}>
              <IconRefresh size={13} /> Muat ulang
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
                          ? "Belum ada URL"
                          : "Belum ada API key"
                        : p.cooldown
                          ? `Dijeda sampai ${clock(p.cooldown.until)} — ${p.cooldown.reason}`
                          : p.keyPaused
                            ? `${p.keyPaused.reason} Memakai mode gratis tanpa key sampai ${clock(p.keyPaused.until)}.`
                            : p.provider === "parallel"
                              ? w.hasParallelKey
                                ? "Siap · Search API (pakai key)"
                                : "Siap · mode gratis tanpa key"
                              : "Siap"}
                    </small>
                  </div>
                  <span className="prov-usage" title="Dihitung Rune sejak awal bulan (UTC)">
                    {p.usage.ok + p.usage.failed > 0 ? `${p.usage.ok} berhasil · ${p.usage.failed} gagal` : "belum dipakai"}
                    {p.remaining != null && (
                      <span title={p.quotaAt ? `Dibaca ${clock(p.quotaAt)}` : undefined}>
                        {" "}
                        · sisa {p.remaining.toLocaleString("id-ID")}
                        {p.limit != null && <> dari {p.limit.toLocaleString("id-ID")}</>}
                      </span>
                    )}
                    {!!p.usage.keyed && (
                      <span title="Perkiraan Rune: mode fast $1 per 1.000 pencarian. Saldo pastinya di platform.parallel.ai">
                        {" "}
                        · {p.usage.keyed.toLocaleString("id-ID")} via key ≈ ${(p.usage.keyed / 1000).toFixed(2)}
                      </span>
                    )}
                  </span>
                  {(p.cooldown || p.keyPaused) && (
                    <button type="button" className="text-btn" onClick={() => resetCooldown(p.provider)}>
                      Coba lagi
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <p className="pane-note">
            Jumlah pemakaian bulan ini dihitung oleh Rune. Sisa kuota dibaca dari provider: Brave dari jawaban pencariannya,
            Tavily dari API usage-nya (diperbarui tiap 5 menit, atau klik Muat ulang). Parallel tidak punya API saldo, jadi Rune
            menampilkan perkiraan biaya pencarian lewat key; saldo pastinya ada di platform.parallel.ai.
          </p>
        </section>
      )}

      <section className="pane-card">
        <div className="pane-card-title">API key &amp; URL</div>
        <SecretField
          label="Parallel API key (opsional)"
          hint={w.parallelKeyHint}
          has={w.hasParallelKey}
          value={d.parallelApiKey}
          cleared={d.clearParallel}
          link="https://platform.parallel.ai/"
          optional="Kosongkan untuk mode gratis tanpa key"
          onChange={(v) => set("parallelApiKey", v)}
          onClear={() => set("clearParallel", true)}
        />
        <p className="pane-note">
          Tanpa key, Parallel memakai server MCP gratisnya (mode fast, batas lebih rendah). Dengan key, Rune memakai Search API
          mode fast ($1 per 1.000 pencarian). Paket Build tanpa kartu dapat kredit pendaftaran dan permintaan berhenti saat
          kreditnya habis (tidak ada tagihan); menambah kartu membuka kredit gratis $5 tiap bulan. Kalau kredit habis atau key
          bermasalah, Rune otomatis kembali ke mode gratis tanpa key.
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
          label="Brave Search API key"
          hint={w.braveKeyHint}
          has={w.hasBraveKey}
          value={d.braveApiKey}
          cleared={d.clearBrave}
          link="https://brave.com/search/api/"
          onChange={(v) => set("braveApiKey", v)}
          onClear={() => set("clearBrave", true)}
        />
        <Field label="URL SearXNG" hint="Instance kamu sendiri dengan format json aktif (search.formats di settings.yml).">
          <input
            className="field mono-input"
            value={d.searxngUrl}
            placeholder="http://192.168.1.10:8888"
            inputMode="url"
            onChange={(e) => set("searxngUrl", e.target.value)}
          />
        </Field>
        <p className="pane-note">API key disimpan di server agent dan tidak pernah dikirim balik ke browser.</p>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">Hasil pencarian</div>
        <div className="field-grid">
          <Field label="Jumlah hasil">
            <NumberField value={d.maxResults} min={1} max={20} onChange={(v) => set("maxResults", v)} />
          </Field>
          <Field label="Wilayah & bahasa">
            <select className="field" value={d.region} onChange={(e) => set("region", e.target.value)}>
              {REGIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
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
              ["off", "Mati"],
              ["moderate", "Sedang"],
              ["strict", "Ketat"],
            ]}
            onChange={(v) => set("safeSearch", v)}
          />
        </div>
        <Field label="Domain yang diblokir" hint="Satu per baris (subdomain ikut). Dibuang dari hasil dan ditolak web_fetch.">
          <textarea
            className="field mono-input"
            rows={3}
            value={d.blockedDomains}
            placeholder={"pinterest.com\ncontoh-spam.net"}
            onChange={(e) => set("blockedDomains", e.target.value)}
          />
        </Field>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">web_fetch</div>
        <div className="field-grid">
          <Field label="Batas waktu">
            <NumberField value={d.fetchTimeout} min={2} max={120} suffix="detik" onChange={(v) => set("fetchTimeout", v)} />
          </Field>
          <Field label="Maks teks per halaman">
            <NumberField value={d.fetchMaxChars} min={1000} max={100000} step={1000} suffix="karakter" onChange={(v) => set("fetchMaxChars", v)} />
          </Field>
        </div>
        <Toggle
          label="Cadangan lewat Parallel (gratis)"
          hint="Kalau halaman menolak bot, butuh JavaScript, atau berupa PDF, Rune membacanya lewat server MCP gratis Parallel (tanpa key, tanpa biaya)."
          checked={d.fetchFallback}
          onChange={(v) => set("fetchFallback", v)}
        />
      </section>

      <section className="pane-card">
        <div className="pane-card-title">Tes pencarian</div>
        <div className="field-with-btn">
          <input className="field" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && runTest()} />
          <button type="button" className="btn-secondary" disabled={testing || !q.trim()} onClick={runTest}>
            <IconSearch size={14} /> {testing ? "Mencari…" : dirty ? "Simpan & tes" : "Tes"}
          </button>
        </div>
        {test && "error" in test && <div className="pane-notice err">{test.error}</div>}
        {test && !("error" in test) && (
          <div className="search-test">
            <div className="search-tried">
              {test.tried.map((t, i) => (
                <span key={i} className={`tried-chip ${t.error ? "err" : "ok"}`} title={t.error}>
                  {PROVIDER_NAME[t.provider]} · {t.error ? "gagal" : `${test.results.length} hasil`} · {t.ms} ms
                </span>
              ))}
              {(test.coolingDown ?? [])
                .filter((c) => !test.tried.some((t) => t.provider === c.provider))
                .map((c) => (
                  <span key={c.provider} className="tried-chip cool" title={c.reason}>
                    {PROVIDER_NAME[c.provider]} · dijeda s/d {clock(c.until)}
                  </span>
                ))}
            </div>
            {test.tried.filter((t) => t.error).map((t, i) => (
              <div key={i} className="pane-note">
                {PROVIDER_NAME[t.provider]}: {t.error}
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
        onReset={() => setD({ ...webDraft(settings.defaults.web), braveApiKey: "", tavilyApiKey: "", parallelApiKey: "" })}
        onSave={save}
      />
    </div>
  );
}

// ----- shell -----

const SHELL_SHORT: Record<ShellChoice, string> = {
  auto: "Auto",
  system: "Bawaan sistem",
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
        <div className="pane-card-title">Shell yang dipakai</div>
        <button type="button" className="ghost-icon sm" title="Pindai ulang shell" aria-label="Pindai ulang shell" onClick={() => load(true)} disabled={scanning}>
          <IconRefresh size={14} className={scanning ? "spin" : ""} />
        </button>
      </div>
      <p className="pane-card-sub">
        Terdeteksi di mesin server Rune{os ? ` (${os})` : ""}. Mode akses (Read-only / Workspace / Full access) memahami sintaks
        bash, PowerShell, dan cmd.
      </p>
      {error && <div className="pane-notice err">Gagal memuat daftar shell: {error}</div>}
      <div className="radio-cards shell-cards">
        {(info?.options ?? []).map((o) => {
          const disabled = !o.available;
          const sub =
            o.id === "auto"
              ? `Sekarang → ${info!.auto.label}`
              : o.id === "custom"
                ? "Isi path executable sendiri"
                : disabled
                  ? "Tidak ditemukan di mesin ini"
                  : o.hint;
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
                  {o.label}
                  {o.id === "auto" && <em className="shell-badge">disarankan</em>}
                </strong>
                <small>{sub}</small>
                {where && !disabled && <code className="shell-path">{where}</code>}
              </span>
            </button>
          );
        })}
        {!info && !error && <div className="muted">Mendeteksi shell…</div>}
      </div>
      {value === "custom" && (
        <Field label="Path executable" hint="Contoh: C:\\Program Files\\PowerShell\\7\\pwsh.exe, /opt/homebrew/bin/bash. Jenis sintaks ditebak dari nama file.">
          <input
            className="field mono-input"
            value={customPath}
            placeholder={info?.platform === "win32" ? "C:\\path\\to\\shell.exe" : "/path/to/shell"}
            onChange={(e) => onCustomPath(e.target.value)}
          />
        </Field>
      )}
      {info?.active.fallback && <div className="pane-notice warn">Setelan tersimpan: {info.active.fallback}.</div>}
      <div className="shell-test-row">
        <button type="button" className="btn-secondary" onClick={runTest} disabled={testing || (value === "custom" && !customPath.trim())}>
          {testing ? "Menguji…" : "Tes shell"}
        </button>
        <small className="muted">Menjalankan perintah versi (tidak mengubah apa pun).</small>
      </div>
      {test && (
        <div className={`pane-notice ${test.ok ? "ok" : "err"} shell-test-out`}>
          <strong>
            {test.ok ? "Berhasil" : "Gagal"} · {test.label}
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
        desc="Tool shell menjalankan perintah di shell milikmu sendiri, mulai dari folder workspace. Batasnya diatur mode akses chat (Read-only / Workspace / Full access)."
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
          <Field label="Batas waktu per perintah" hint="Perintah yang lebih lama dihentikan (beserta proses turunannya).">
            <NumberField value={d.timeout} min={5} max={1800} suffix="detik" onChange={(v) => set("timeout", v)} />
          </Field>
          <Field label="Maks output ke model" hint="Bagian awal + akhir disimpan; error di akhir log tidak hilang.">
            <NumberField value={d.maxOutputChars} min={1000} max={200000} step={1000} suffix="karakter" onChange={(v) => set("maxOutputChars", v)} />
          </Field>
        </div>
        <div className="chip-row">
          {[30, 60, 300, 600].map((n) => (
            <button key={n} type="button" className={`pill-btn ${d.timeout === String(n) ? "active" : ""}`} onClick={() => set("timeout", String(n))}>
              {n < 60 ? `${n} dtk` : `${n / 60} mnt`}
            </button>
          ))}
        </div>
      </section>
      <section className="pane-card">
        <Toggle
          label="Tanya dulu sebelum setiap perintah"
          hint="Muncul kartu Butuh izin untuk tiap perintah, apa pun mode aksesnya."
          checked={d.confirmEach}
          onChange={(v) => set("confirmEach", v)}
        />
      </section>
      <section className="pane-card">
        <Field
          label="Pola tambahan yang diblokir"
          hint="Satu per baris — regex (mis. \bgit\s+push\b) atau teks biasa. Daftar bawaan (rm -rf, mkfs, Format-Volume, iwr | iex, …) selalu aktif."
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
  };
}

function AgentDetail({ settings, onBack, onSave }: DetailProps) {
  const [d, setD] = useState(() => agentDraft(settings.agent));
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(agentDraft(settings.agent)), [settings.agent]);
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((p) => ({ ...p, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(agentDraft(settings.agent));
  const a = settings.agent;
  return (
    <div className="pane">
      <Head
        title="Agent loop"
        desc="Satu jawaban = beberapa putaran: model → panggil tool → baca hasil → lanjut. Atur batas dan cara menjalankan tool-nya di sini."
        onBack={onBack}
      />
      <section className="pane-card">
        <div className="pane-card-title">Langkah</div>
        <Field label="Maks langkah tool per jawaban">
          <NumberField value={d.maxSteps} min={1} max={100} suffix="langkah" onChange={(v) => set("maxSteps", v)} />
        </Field>
        <div className="form-field">
          <span>Saat batas tercapai</span>
          <Seg
            value={d.onLimit}
            options={[
              ["summarize", "Tulis jawaban akhir"],
              ["stop", "Berhenti"],
            ]}
            onChange={(v) => set("onLimit", v)}
          />
          <small>
            {d.onLimit === "summarize"
              ? "Model diminta merangkum hasil yang sudah ada + apa yang belum selesai (tanpa tool)."
              : "Berhenti dengan pesan singkat; kamu bisa minta \"lanjutkan\"."}
          </small>
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">Menjalankan tool</div>
        <Toggle
          label="Jalankan tool read-only secara paralel"
          hint="read_file, search_files, web_search, web_fetch dijalankan bersamaan kalau model memanggil beberapa sekaligus. Shell & aksi browser tetap berurutan."
          checked={d.parallelTools}
          onChange={(v) => set("parallelTools", v)}
        />
        <div className="field-grid">
          <Field label="Maks paralel">
            <NumberField value={d.maxParallel} min={1} max={16} onChange={(v) => set("maxParallel", v)} />
          </Field>
          <Field label="Batas waktu per tool" hint="Kosong = tanpa batas. Waktu menunggu izin tidak dihitung.">
            <NumberField value={d.toolTimeout} min={5} max={1800} placeholder="tanpa batas" suffix="detik" onChange={(v) => set("toolTimeout", v)} />
          </Field>
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">Gambar dari tool (vision)</div>
        <div className="form-field">
          <span>Kirim screenshot browser ke model</span>
          <Seg<VisionMode>
            value={d.vision}
            options={[
              ["auto", "Otomatis"],
              ["always", "Selalu"],
              ["never", "Jangan"],
            ]}
            onChange={(v) => set("vision", v)}
          />
          <small>
            Otomatis = hanya untuk model yang dikenali bisa melihat gambar (GPT-4o/4.1/5, Claude, Gemini, Qwen-VL, Llama 4, Gemma 3,
            Pixtral, …). Model teks tetap jalan — ia menerima path file saja.
          </small>
        </div>
        <div className="field-grid">
          <Field label="Model vision tambahan" hint="Satu per baris, boleh pakai * (mis. my-vlm-*).">
            <textarea className="field mono-input" rows={3} value={d.visionModels} placeholder="omni-route/vision-*" onChange={(e) => set("visionModels", e.target.value)} />
          </Field>
          <Field label="Maks gambar per permintaan" hint="Gambar lama diganti teks agar hemat token.">
            <NumberField value={d.maxImages} min={1} max={10} onChange={(v) => set("maxImages", v)} />
          </Field>
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">Sampling</div>
        <div className="field-grid">
          <Field label="Temperature" hint="Kosong = bawaan provider.">
            <NumberField value={d.temperature} min={0} max={2} step={0.1} placeholder="bawaan" onChange={(v) => set("temperature", v)} />
          </Field>
          <Field label="Maks token jawaban" hint="Kosong = bawaan provider.">
            <NumberField value={d.maxTokens} min={64} step={256} placeholder="bawaan" onChange={(v) => set("maxTokens", v)} />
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
            },
          });
          setSaving(false);
        }}
      />
    </div>
  );
}

// ----- browser (bundled @rune/dsh-browser plugin config) -----

function browserDraft(c: Record<string, unknown>) {
  const str = (k: string) => (typeof c[k] === "string" ? (c[k] as string) : "");
  return {
    cdpUrl: str("cdpUrl"),
    autoLaunch: c.autoLaunch === true,
    readOnly: c.readOnly === true,
    screenshotToModel: c.screenshotToModel !== false,
    allowHosts: Array.isArray(c.allowHosts) ? (c.allowHosts as unknown[]).filter((x) => typeof x === "string").join("\n") : "",
    maxSnapshotElements: typeof c.maxSnapshotElements === "number" ? String(c.maxSnapshotElements) : "150",
    browserPath: str("browserPath"),
    userDataDir: str("userDataDir"),
  };
}

function BrowserDetail({ browser, busy, onBack, onBrowserToggle, onBrowserSave, onBrowserReload }: DetailProps) {
  const [d, setD] = useState(() => browserDraft(browser?.config ?? {}));
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(browserDraft(browser?.config ?? {})), [browser?.config]);
  if (!browser) {
    return (
      <div className="pane">
        <Head title="Browser" desc="Plugin bawaan @rune/dsh-browser tidak ditemukan di server." onBack={onBack} />
      </div>
    );
  }
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((p) => ({ ...p, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(browserDraft(browser.config));
  return (
    <div className="pane">
      <Head
        title="Browser"
        desc="Plugin bawaan @rune/dsh-browser: agent memakai Chrome/Edge/Brave kamu sendiri (beserta sesi login-nya) via CDP. Aksi baca bebas; klik, ketik, dan buka tab selalu minta izin."
        onBack={onBack}
      />
      <section className="pane-card">
        <div className="pane-card-head">
          <div>
            <div className="pane-card-title">
              {browser.name} <span className="mono-xs plugin-version">v{browser.version}</span>{" "}
              <span className={`state-chip ${browser.state}`}>{browser.enabled ? browser.state : "nonaktif"}</span>
            </div>
            <div className="pane-card-sub">
              Tool: {browser.tools.map((t) => t.name).join(", ") || "—"}
              {browser.error ? ` · ${browser.error}` : ""}
            </div>
          </div>
          <span className="set-row">
            <button type="button" className="pill-btn" disabled={Boolean(busy)} onClick={() => onBrowserReload(browser)}>
              <IconRefresh size={12} /> Muat ulang
            </button>
            <label className={`switch ${busy ? "busy" : ""}`} title={browser.enabled ? "Nonaktifkan" : "Aktifkan"}>
              <input type="checkbox" checked={browser.enabled} disabled={Boolean(busy)} onChange={() => onBrowserToggle(browser)} />
              <span className="switch-track" />
            </label>
          </span>
        </div>
        {busy && <div className="pane-note">{busy}</div>}
      </section>

      <section className="pane-card">
        <div className="pane-card-title">Koneksi</div>
        <Field label="CDP URL" hint="Kosong = CDP_TARGET di .env atau http://127.0.0.1:9222">
          <input className="field mono-input" value={d.cdpUrl} placeholder="http://127.0.0.1:9222" onChange={(e) => set("cdpUrl", e.target.value)} />
        </Field>
        <Toggle
          label="Buka browser otomatis"
          hint="Kalau belum ada browser di port CDP, Rune membukanya dengan profil khusus (login sekali, sesi tersimpan)."
          checked={d.autoLaunch}
          onChange={(v) => set("autoLaunch", v)}
        />
        <div className="field-grid">
          <Field label="Path browser" hint="Kosong = deteksi otomatis">
            <input className="field mono-input" value={d.browserPath} placeholder="otomatis" onChange={(e) => set("browserPath", e.target.value)} />
          </Field>
          <Field label="Folder profil" hint="Default ~/.rune-chrome-profile">
            <input className="field mono-input" value={d.userDataDir} placeholder="~/.rune-chrome-profile" onChange={(e) => set("userDataDir", e.target.value)} />
          </Field>
        </div>
        <p className="pane-note">
          Atau jalankan sendiri: <span className="mono-xs">scripts/launch-chrome.sh</span> /{" "}
          <span className="mono-xs">launch-chrome.ps1</span>.
        </p>
      </section>

      <section className="pane-card">
        <div className="pane-card-title">Keamanan & cara kerja</div>
        <Toggle
          label="Mode read-only"
          hint="Hanya status, list_tabs, snapshot, get_text, screenshot, scroll. Klik/ketik/buka tab dimatikan total."
          checked={d.readOnly}
          onChange={(v) => set("readOnly", v)}
        />
        <Field label="Domain yang boleh dibuka" hint="Satu per baris; kosong = semua. Berlaku untuk open_url & navigate.">
          <textarea className="field mono-input" rows={3} value={d.allowHosts} placeholder={"tokopedia.com\nmail.google.com"} onChange={(e) => set("allowHosts", e.target.value)} />
        </Field>
        <div className="field-grid">
          <Field label="Maks elemen per snapshot" hint="Elemen interaktif bernomor (ref) untuk model teks.">
            <NumberField value={d.maxSnapshotElements} min={20} max={1000} step={10} onChange={(v) => set("maxSnapshotElements", v)} />
          </Field>
          <div className="form-field">
            <span>&nbsp;</span>
            <Toggle
              label="Screenshot ke model vision"
              hint="Diatur lebih lanjut di Agent loop → vision."
              checked={d.screenshotToModel}
              onChange={(v) => set("screenshotToModel", v)}
            />
          </div>
        </div>
      </section>

      <Footer
        dirty={dirty}
        saving={saving}
        onReset={() =>
          setD({
            cdpUrl: "",
            autoLaunch: false,
            readOnly: false,
            screenshotToModel: true,
            allowHosts: "",
            maxSnapshotElements: "150",
            browserPath: "",
            userDataDir: "",
          })
        }
        onSave={async () => {
          setSaving(true);
          const config: Record<string, unknown> = {
            ...browser.config,
            cdpUrl: d.cdpUrl.trim(),
            autoLaunch: d.autoLaunch,
            readOnly: d.readOnly,
            screenshotToModel: d.screenshotToModel,
            allowHosts: lines(d.allowHosts),
            maxSnapshotElements: num(d.maxSnapshotElements, 150),
          };
          if (d.browserPath.trim()) config.browserPath = d.browserPath.trim();
          else delete config.browserPath;
          if (d.userDataDir.trim()) config.userDataDir = d.userDataDir.trim();
          else delete config.userDataDir;
          await onBrowserSave(browser, config);
          setSaving(false);
        }}
      />
    </div>
  );
}
