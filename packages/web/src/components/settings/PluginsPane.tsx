import { useCallback, useEffect, useRef, useState } from "react";
import type { BuiltinSettingsPublic, InstalledPlugin, PluginSearchItem, PluginSource, PluginState } from "@raffia/shared";
import {
  getBuiltinSettings,
  installPlugin,
  listPlugins,
  refreshPlugin,
  searchPlugins,
  uninstallPlugin,
  updateBuiltinSettings,
  updatePlugin,
} from "../../api";
import { BROWSER_PLUGIN, BuiltinDetail, BuiltinList, type BuiltinId } from "./BuiltinSettings";
import {
  IconDownload,
  IconExternal,
  IconFolder,
  IconGithub,
  IconPackage,
  IconRefresh,
  IconSearch,
  IconShieldCheck,
  IconStar,
  IconWrench,
} from "../icons";
import { locale, t, tMaybe, tk, tx, type TKey } from "../../i18n";

interface Props {
  /** false when the server runs with RAFFIA_DISABLE_PLUGINS */
  enabled: boolean;
  /** Open this built-in plugin's settings right away */
  initialDetail?: BuiltinId;
}

const STATE_LABEL: Record<PluginState, TKey> = {
  active: tk("Aktif"),
  pending: tk("Butuh service DSH"),
  failed: tk("Gagal dimuat"),
  disabled: tk("Nonaktif"),
  invalid: tk("Bukan plugin DSH"),
};

const SOURCE_LABEL: Record<PluginSource, TKey> = { npm: tk("npm"), github: tk("GitHub"), local: tk("Lokal"), builtin: tk("Bawaan Raffia") };

type Tab = "installed" | "browse" | "custom";
type BrowseSource = "npm" | "github";

function compact(n?: number) {
  if (n === undefined) return "";
  return new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export default function PluginsPane({ enabled, initialDetail }: Props) {
  const [tab, setTab] = useState<Tab>("installed");
  const [browseSource, setBrowseSource] = useState<BrowseSource>("npm");
  const [installed, setInstalled] = useState<InstalledPlugin[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [builtin, setBuiltin] = useState<BuiltinSettingsPublic | null>(null);
  const [detail, setDetail] = useState<BuiltinId | null>(initialDetail ?? null);

  const reload = useCallback(async () => {
    try {
      setInstalled(await listPlugins());
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
      setInstalled([]);
    }
  }, []);

  useEffect(() => {
    if (enabled) reload();
    getBuiltinSettings()
      .then(setBuiltin)
      .catch(() => setBuiltin(null));
  }, [enabled, reload]);

  const browserPlugin = installed?.find((p) => p.name === BROWSER_PLUGIN && p.source === "builtin");
  const userPlugins = installed?.filter((p) => p.source !== "builtin") ?? null;

  useEffect(() => {
    if (!enabled) return;
    if (userPlugins && userPlugins.length === 0) setTab("browse");
    // only on first load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installed === null]);

  const setBusyFor = (name: string, label: string | null) =>
    setBusy((prev) => {
      const next = { ...prev };
      if (label) next[name] = label;
      else delete next[name];
      return next;
    });

  const doInstall = async (spec: string): Promise<boolean> => {
    const name = spec.trim();
    if (!name) return false;
    setBusyFor(name, t("Memasang…"));
    setNotice(null);
    try {
      const p = await installPlugin(name);
      setNotice({
        ok: p.state === "active",
        text:
          p.state === "active"
            ? p.tools.length
              ? t("{name} terpasang · {n} tool aktif.", { name: p.name, n: p.tools.filter((tool) => !tool.conflict).length })
              : t("{name} terpasang.", { name: p.name })
            : t("{name} terpasang, status: {state}.", { name: p.name, state: t(STATE_LABEL[p.state]) }),
      });
      await reload();
      return true;
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setBusyFor(name, null);
    }
  };

  const togglePlugin = async (p: InstalledPlugin) => {
    setBusyFor(p.name, p.enabled ? t("Menonaktifkan…") : t("Mengaktifkan…"));
    await updatePlugin(p.name, { enabled: !p.enabled }).catch((e) => setNotice({ ok: false, text: e.message }));
    setBusyFor(p.name, null);
    await reload();
  };

  const savePluginConfig = async (p: InstalledPlugin, config: Record<string, unknown>) => {
    setBusyFor(p.name, t("Menyimpan…"));
    try {
      await updatePlugin(p.name, { config });
      setNotice({ ok: true, text: t("Konfigurasi {name} disimpan dan plugin dimuat ulang.", { name: p.name }) });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
    setBusyFor(p.name, null);
    await reload();
  };

  const refresh = async (p: InstalledPlugin) => {
    const reloadOnly = p.source === "local" || p.source === "builtin";
    setBusyFor(p.name, reloadOnly ? t("Memuat ulang…") : t("Memperbarui…"));
    try {
      const r = await refreshPlugin(p.name);
      setNotice({
        ok: r.state !== "failed",
        text:
          p.source === "builtin"
            ? t("{name} dimuat ulang.", { name: p.name })
            : p.source === "local"
              ? t("{name} dimuat ulang dari {src}.", { name: p.name, src: p.sourceSpec })
              : t("{name} diperbarui ke v{version}.", { name: p.name, version: `${r.version}${r.sourceRef ? ` (${r.sourceRef})` : ""}` }),
      });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
    setBusyFor(p.name, null);
    await reload();
  };

  if (detail && builtin) {
    return (
      <>
        {notice && detail === "browser" && (
          <div className={`pane-notice floating ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>
        )}
        <BuiltinDetail
          id={detail}
          settings={builtin}
          browser={browserPlugin}
          busy={browserPlugin ? busy[browserPlugin.name] : undefined}
          onBack={() => {
            setDetail(null);
            setNotice(null);
          }}
          onSave={async (patch) => {
            try {
              setBuiltin(await updateBuiltinSettings(patch));
              return true;
            } catch (e) {
              setNotice({ ok: false, text: (e as Error).message });
              return false;
            }
          }}
          onBrowserToggle={togglePlugin}
          onBrowserSave={savePluginConfig}
          onBrowserReload={refresh}
        />
      </>
    );
  }

  if (!enabled) {
    return (
      <div className="pane">
        <PaneHead />
        <BuiltinList settings={builtin} onOpen={setDetail} />
        <div className="pane-empty">{t("Sistem plugin dimatikan di server (RAFFIA_DISABLE_PLUGINS=1).")}</div>
      </div>
    );
  }

  return (
    <div className="pane">
      <PaneHead />

      <BuiltinList settings={builtin} browser={browserPlugin} onOpen={setDetail} />

      <div className="builtin-section-title">{t("Plugin DSH")}</div>
      <div className="seg pane-seg">
        <button type="button" className={`seg-btn ${tab === "installed" ? "active" : ""}`} onClick={() => setTab("installed")}>
          {t("Terpasang")}
          {userPlugins && userPlugins.length ? ` (${userPlugins.length})` : ""}
        </button>
        <button type="button" className={`seg-btn ${tab === "browse" ? "active" : ""}`} onClick={() => setTab("browse")}>
          {t("Jelajahi")}
        </button>
        <button type="button" className={`seg-btn ${tab === "custom" ? "active" : ""}`} onClick={() => setTab("custom")}>
          Custom
        </button>
      </div>

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}

      {tab === "installed" ? (
        <InstalledList
          plugins={userPlugins}
          error={loadError}
          busy={busy}
          onBrowse={() => setTab("browse")}
          onToggle={togglePlugin}
          onSaveConfig={savePluginConfig}
          onRefresh={refresh}
          onUninstall={async (p) => {
            setBusyFor(p.name, t("Mencopot…"));
            try {
              await uninstallPlugin(p.name);
              setNotice({ ok: true, text: t("{name} dicopot.", { name: p.name }) });
            } catch (e) {
              setNotice({ ok: false, text: (e as Error).message });
            }
            setBusyFor(p.name, null);
            await reload();
          }}
        />
      ) : tab === "browse" ? (
        <Browse
          source={browseSource}
          setSource={setBrowseSource}
          busy={busy}
          installed={installed ?? []}
          onInstall={doInstall}
          onCustom={() => setTab("custom")}
        />
      ) : (
        <CustomInstall
          busy={busy}
          onInstall={async (spec) => {
            const ok = await doInstall(spec);
            if (ok) setTab("installed");
            return ok;
          }}
          onBrowseGithub={() => {
            setBrowseSource("github");
            setTab("browse");
          }}
        />
      )}
    </div>
  );
}

function PaneHead() {
  return (
    <header className="pane-head">
      <h2>Plugins</h2>
      <p>
        {tx(
          "Pasang plugin {dsh} dari npm, GitHub, atau folder lokal. Raffia menjalankannya di runtime Cordis dan menyediakan service {tools}, jadi plugin yang menambah tool untuk agent langsung jalan. Plugin UI/sesi/memori butuh runtime DSH penuh. Bisa juga lewat chat, mis. “cari plugin git lalu pasang” atau “matikan plugin X” — di mode Full access tanpa kartu izin.",
          { dsh: <strong>DeepSeek Harness (DSH)</strong>, tools: <span className="mono-xs">tools</span> }
        )}{" "}
        <a href="https://dsh-plugin.org/tools" target="_blank" rel="noreferrer" className="inline-link">
          dsh-plugin.org <IconExternal size={12} />
        </a>
      </p>
    </header>
  );
}

// ---------------------------------------------------------------------------

interface InstalledProps {
  plugins: InstalledPlugin[] | null;
  error: string | null;
  busy: Record<string, string>;
  onBrowse: () => void;
  onToggle: (p: InstalledPlugin) => void;
  onSaveConfig: (p: InstalledPlugin, config: Record<string, unknown>) => void;
  onRefresh: (p: InstalledPlugin) => void;
  onUninstall: (p: InstalledPlugin) => void;
}

function SourceLine({ p }: { p: InstalledPlugin }) {
  const Icon =
    p.source === "github" ? IconGithub : p.source === "local" ? IconFolder : p.source === "builtin" ? IconShieldCheck : IconPackage;
  const repoPath = p.sourceSpec.split("#")[0].split("/");
  const ghUrl =
    p.source === "github"
      ? `https://github.com/${repoPath.slice(0, 2).join("/")}${
          repoPath.length > 2 ? `/tree/${p.sourceSpec.split("#")[1] ?? "HEAD"}/${repoPath.slice(2).join("/")}` : ""
        }`
      : null;
  return (
    <div className={`plugin-source src-${p.source}`}>
      <span className="source-chip">
        <Icon size={11} /> {t(SOURCE_LABEL[p.source])}
      </span>
      {ghUrl ? (
        <a className="mono-xs source-spec" href={ghUrl} target="_blank" rel="noreferrer" title={p.sourceSpec}>
          {p.sourceSpec}
        </a>
      ) : (
        p.sourceSpec !== p.name && (
          <span className="mono-xs source-spec" title={p.sourceSpec}>
            {p.sourceSpec}
          </span>
        )
      )}
      {p.sourceRef && <span className="mono-xs source-ref">@{p.sourceRef}</span>}
    </div>
  );
}

function InstalledList({ plugins, error, busy, onBrowse, onToggle, onSaveConfig, onRefresh, onUninstall }: InstalledProps) {
  const [configOpen, setConfigOpen] = useState<string | null>(null);
  const [configDraft, setConfigDraft] = useState("");
  const [configError, setConfigError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  if (plugins === null) {
    return (
      <div className="pane-empty">
        <span className="spinner" /> {t("Memuat plugin…")}
      </div>
    );
  }
  if (error) return <div className="pane-notice err">{error}</div>;
  if (plugins.length === 0) {
    return (
      <div className="pane-empty">
        {t("Belum ada plugin terpasang.")}{" "}
        <button type="button" className="text-btn accent" onClick={onBrowse}>
          {t("Jelajahi plugin DSH")}
        </button>
      </div>
    );
  }

  return (
    <div className="plugin-list">
      {plugins.map((p) => {
        const isBusy = busy[p.name];
        const activeTools = p.tools.filter((t) => !t.conflict);
        return (
          <div key={p.name} className={`plugin-card state-${p.state}`}>
            <div className="plugin-top">
              <div className="plugin-title">
                <span className="plugin-name">{p.name}</span>
                <span className="mono-xs plugin-version">v{p.version}</span>
                <span className={`state-chip ${p.state}`}>{t(STATE_LABEL[p.state])}</span>
              </div>
              <label className={`switch ${isBusy ? "busy" : ""}`} title={p.enabled ? t("Nonaktifkan") : t("Aktifkan")}>
                <input type="checkbox" checked={p.enabled} disabled={Boolean(isBusy)} onChange={() => onToggle(p)} />
                <span className="switch-track" />
              </label>
            </div>
            <SourceLine p={p} />
            {p.description && <div className="plugin-desc">{p.description}</div>}

            {activeTools.length > 0 && (
              <div className="chip-list">
                {activeTools.map((t) => (
                  <span key={t.name} className="tool-chip" title={t.description}>
                    <IconWrench size={11} /> {t.name}
                  </span>
                ))}
              </div>
            )}
            {p.tools.some((t) => t.conflict) && (
              <div className="plugin-hint">
                {t("Dilewati karena namanya bentrok dengan tool lain:")}{" "}
                {p.tools
                  .filter((t) => t.conflict)
                  .map((t) => t.name)
                  .join(", ")}
              </div>
            )}
            {p.state === "active" && p.tools.length === 0 && (
              <div className="plugin-hint">
                {t("Aktif, tapi tidak mendaftarkan tool. Plugin ini mungkin memakai hook DSH (event/UI) yang belum disediakan Raffia.")}
              </div>
            )}
            {p.state === "pending" && p.missingServices.length > 0 && (
              <div className="plugin-hint">
                {t("Menunggu service yang belum ada di Raffia:")}{" "}
                <span className="mono-xs">{p.missingServices.join(", ")}</span>
              </div>
            )}
            {p.error && <pre className="plugin-error">{p.error}</pre>}

            {configOpen === p.name && (
              <div className="config-editor">
                <textarea
                  className="field mono-input"
                  value={configDraft}
                  onChange={(e) => {
                    setConfigDraft(e.target.value);
                    setConfigError(null);
                  }}
                  rows={Math.min(14, Math.max(4, configDraft.split("\n").length + 1))}
                  spellCheck={false}
                />
                {configError && <div className="form-error">{configError}</div>}
                <div className="set-row end">
                  <button type="button" className="btn-secondary" onClick={() => setConfigOpen(null)}>
                    {t("Batal")}
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      try {
                        const parsed = JSON.parse(configDraft || "{}");
                        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(t("Harus objek JSON"));
                        onSaveConfig(p, parsed);
                        setConfigOpen(null);
                      } catch (e) {
                        setConfigError(t("JSON tidak valid: {error}", { error: (e as Error).message }));
                      }
                    }}
                  >
                    {t("Simpan & muat ulang")}
                  </button>
                </div>
              </div>
            )}

            <div className="plugin-actions">
              {isBusy ? (
                <span className="busy-label">
                  <span className="spinner" /> {isBusy}
                </span>
              ) : confirmRemove === p.name ? (
                <>
                  <span className="confirm-text">{t("Copot plugin ini?")}</span>
                  <button type="button" className="pill-btn" onClick={() => setConfirmRemove(null)}>
                    {t("Batal")}
                  </button>
                  <button
                    type="button"
                    className="pill-btn danger-solid"
                    onClick={() => {
                      setConfirmRemove(null);
                      onUninstall(p);
                    }}
                  >
                    {t("Copot")}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => {
                      setConfigOpen(configOpen === p.name ? null : p.name);
                      setConfigDraft(JSON.stringify(p.config, null, 2));
                      setConfigError(null);
                    }}
                  >
                    {t("Konfigurasi")}
                  </button>
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => onRefresh(p)}
                    title={
                      p.source === "builtin"
                        ? t("Muat ulang plugin (terapkan konfigurasi / sambung ulang)")
                        : p.source === "local"
                          ? t("Impor ulang kode dari folder (setelah kamu edit/build)")
                          : p.source === "github"
                            ? t("Ambil commit terbaru dari GitHub")
                            : t("Pasang versi terbaru dari npm")
                    }
                  >
                    <IconRefresh size={12} /> {p.source === "local" || p.source === "builtin" ? t("Muat ulang") : t("Perbarui")}
                  </button>
                  {p.homepage && p.source !== "github" && (
                    <a className="pill-btn" href={p.homepage} target="_blank" rel="noreferrer">
                      Repo <IconExternal size={11} />
                    </a>
                  )}
                  {p.source !== "builtin" && (
                    <button type="button" className="text-btn danger" onClick={() => setConfirmRemove(p.name)}>
                      {t("Copot")}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------

interface BrowseProps {
  source: BrowseSource;
  setSource: (s: BrowseSource) => void;
  busy: Record<string, string>;
  installed: InstalledPlugin[];
  onInstall: (spec: string) => Promise<boolean>;
  onCustom: () => void;
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
}

function InstallConfirm({
  spec,
  onCancel,
  onConfirm,
}: {
  spec: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="install-confirm">
      <div>
        <strong>{tx("Pasang {spec}?", { spec: <span className="mono-sm">{spec}</span> })}</strong>
        <p>
          {t("Plugin menjalankan kode dengan akses penuh di mesin agent. Pasang hanya dari sumber yang kamu percaya — cek repo-nya dulu kalau ragu.")}
        </p>
      </div>
      <div className="set-row end">
        <button type="button" className="btn-secondary" onClick={onCancel}>
          {t("Batal")}
        </button>
        <button type="button" className="btn-primary" onClick={onConfirm}>
          {t("Pasang")}
        </button>
      </div>
    </div>
  );
}

function Browse({ source, setSource, busy, installed, onInstall, onCustom }: BrowseProps) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<PluginSearchItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const reqId = useRef(0);

  const installedNpm = new Set(installed.filter((p) => p.source === "npm").map((p) => p.name));
  const installedRepos = new Set(
    installed
      .filter((p) => p.source === "github")
      .map((p) => p.sourceSpec.split("#")[0].split("/").slice(0, 2).join("/").toLowerCase())
  );

  const run = useCallback(
    async (q: string, from = 0) => {
      const id = ++reqId.current;
      setLoading(true);
      setError(null);
      if (!from) setNotice(null);
      try {
        const res = await searchPlugins(q, from, source);
        if (id !== reqId.current) return;
        setTotal(res.total);
        setNotice(res.notice ?? null);
        setItems((prev) => (from ? [...prev, ...res.items] : res.items));
      } catch (e) {
        if (id === reqId.current) setError((e as Error).message);
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    },
    [source]
  );

  useEffect(() => {
    setItems([]);
    const t = setTimeout(() => run(query), query ? (source === "github" ? 600 : 350) : 0);
    return () => clearTimeout(t);
  }, [query, run, source]);

  return (
    <div className="browse">
      <div className="browse-bar">
        <div className="seg seg-sm" role="tablist" aria-label={t("Sumber")}>
          <button type="button" className={`seg-btn ${source === "npm" ? "active" : ""}`} onClick={() => setSource("npm")}>
            <IconPackage size={13} /> npm
          </button>
          <button
            type="button"
            className={`seg-btn ${source === "github" ? "active" : ""}`}
            onClick={() => setSource("github")}
          >
            <IconGithub size={13} /> GitHub
          </button>
        </div>
        <div className="model-search boxed grow">
          <IconSearch size={14} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              source === "github" ? t("Cari repo bertopik dsh-plugin (cth: memory, tool, git)…") : t("Cari plugin DSH di npm (cth: search, database, git)…")
            }
            aria-label={t("Cari plugin")}
          />
          {loading && <span className="spinner" />}
        </div>
      </div>

      {source === "github" && (
        <div className="browse-note">
          {tx("Repo dari {link}, diurutkan berdasarkan bintang. Plugin di subfolder monorepo atau branch tertentu? {custom}.", {
            link: (
              <a href="https://github.com/topics/dsh-plugin" target="_blank" rel="noreferrer" className="inline-link">
                github.com/topics/dsh-plugin <IconExternal size={11} />
              </a>
            ),
            custom: (
              <button type="button" className="text-link" onClick={onCustom}>
                {t("Pakai tab Custom")}
              </button>
            ),
          })}
        </div>
      )}

      {confirm && (
        <InstallConfirm
          spec={confirm}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            const spec = confirm;
            setConfirm(null);
            if (await onInstall(spec)) {
              setItems((prev) => prev.map((it) => (it.installSpec === spec ? { ...it, installed: true } : it)));
            }
          }}
        />
      )}

      {notice && <div className="pane-notice warn">{notice}</div>}
      {error && <div className="pane-notice err">{error}</div>}

      <div className="plugin-list">
        {items.map((it) => {
          const isInstalled =
            it.installed ||
            (it.source === "npm" ? installedNpm.has(it.name) : installedRepos.has(it.name.toLowerCase()));
          const isBusy = busy[it.installSpec];
          return (
            <div key={`${it.source}:${it.name}`} className="plugin-card result">
              <div className="plugin-top">
                <div className="plugin-title">
                  {it.source === "github" && <IconGithub size={14} className="title-icon" />}
                  <a className="plugin-name link" href={it.npmUrl} target="_blank" rel="noreferrer">
                    {it.name}
                  </a>
                  {it.source === "npm" ? (
                    <span className="mono-xs plugin-version">v{it.version}</span>
                  ) : (
                    it.stars !== undefined && (
                      <span className="mono-xs plugin-stars">
                        <IconStar size={11} /> {compact(it.stars)}
                      </span>
                    )
                  )}
                </div>
                {isBusy ? (
                  <span className="busy-label">
                    <span className="spinner" /> {isBusy}
                  </span>
                ) : isInstalled ? (
                  <span className="state-chip active">{t("Terpasang")}</span>
                ) : (
                  <button type="button" className="pill-btn" onClick={() => setConfirm(it.installSpec)}>
                    <IconDownload size={13} /> {t("Pasang")}
                  </button>
                )}
              </div>
              {it.description && <div className="plugin-desc">{it.description}</div>}
              <div className="plugin-meta mono-xs">
                {it.weeklyDownloads !== undefined && <span>{t("{n} unduhan/minggu", { n: compact(it.weeklyDownloads) })}</span>}
                {it.date && <span>{t("diperbarui {date}", { date: fmtDate(it.date) })}</span>}
                {it.publisher && <span>@{it.publisher}</span>}
                {it.source === "npm" && it.repositoryUrl && (
                  <a href={it.repositoryUrl} target="_blank" rel="noreferrer">
                    repo
                  </a>
                )}
                {it.source === "github" && it.keywords.slice(0, 4).map((k) => <span key={k}>#{k}</span>)}
              </div>
            </div>
          );
        })}
        {!loading && !error && !notice && items.length === 0 && <div className="pane-empty">{t("Tidak ada plugin yang cocok.")}</div>}
      </div>

      {items.length > 0 && items.length < total && (
        <button type="button" className="btn-secondary full" disabled={loading} onClick={() => run(query, items.length)}>
          {loading ? t("Memuat…") : t("Muat lagi ({n} dari {total})", { n: items.length, total: total.toLocaleString(locale()) })}
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

type CustomKind = "github" | "local" | "npm";

const CUSTOM: Record<
  CustomKind,
  { label: string; title: string; sub: string; placeholder: string; examples: string[]; tips: string[] }
> = {
  github: {
    label: "GitHub",
    title: "Repo GitHub",
    sub: "Raffia meng-clone repo ke folder plugin, memasang dependency, dan build otomatis kalau repo belum menyertakan hasil build.",
    placeholder: "owner/repo  ·  https://github.com/owner/repo",
    examples: ["owner/repo", "owner/repo#v1.2.0", "owner/repo/packages/nama-plugin", "https://github.com/owner/repo/tree/main/packages/x"],
    tips: [
      "Tambahkan #branch, #tag, atau #commit untuk versi tertentu.",
      "Monorepo: tulis path subfolder-nya. Raffia akan menyarankan subfolder kalau ketemu.",
      "Tombol Perbarui mengambil commit terbaru dari branch yang sama.",
    ],
  },
  local: {
    label: "Folder lokal",
    title: "Folder di mesin agent",
    sub: "Untuk plugin buatan sendiri. Folder di-link (symlink), bukan disalin, jadi perubahan kode langsung terbaca setelah Muat ulang.",
    placeholder: "/home/kamu/dsh-plugin-saya",
    examples: ["~/dev/dsh-plugin-saya", "/Users/kamu/code/my-tool"],
    tips: [
      "Path di komputer tempat server Raffia berjalan, bukan di HP/browser.",
      'Butuh package.json dengan "dsh": { "bundle": { "patch": "./cordis.patch.yml" } } dan file hasil build (mis. lib/index.js).',
      "Dependency yang tidak ada di folder kamu (dsh-tools, schemastery, cordis) diambil dari runtime Raffia.",
      "Raffia tidak pernah mengubah atau menghapus folder kamu, termasuk saat dicopot.",
    ],
  },
  npm: {
    label: "npm",
    title: "Paket npm",
    sub: "Nama paket, opsional dengan versi atau tag.",
    placeholder: "nama-paket@versi",
    examples: ["dsh-hello-tool", "dsh-hello-tool@0.1.0", "@scope/nama@next"],
    tips: ["Paket harus punya dsh.bundle.patch di package.json."],
  },
};

function CustomInstall({
  busy,
  onInstall,
  onBrowseGithub,
}: {
  busy: Record<string, string>;
  onInstall: (spec: string) => Promise<boolean>;
  onBrowseGithub: () => void;
}) {
  const [kind, setKind] = useState<CustomKind>("github");
  const [value, setValue] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const meta = CUSTOM[kind];
  const spec = value.trim();
  const pending = Object.entries(busy).find(([k]) => k === spec || k === confirm);

  const KindIcon = { github: IconGithub, local: IconFolder, npm: IconPackage };

  return (
    <div className="custom-install">
      <div className="source-picker" role="tablist" aria-label={t("Sumber plugin")}>
        {(Object.keys(CUSTOM) as CustomKind[]).map((k) => {
          const Icon = KindIcon[k];
          return (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={kind === k}
              className={`source-option ${kind === k ? "active" : ""}`}
              onClick={() => {
                setKind(k);
                setValue("");
                setConfirm(null);
              }}
            >
              <Icon size={18} />
              <span>{tMaybe(CUSTOM[k].label)}</span>
            </button>
          );
        })}
      </div>

      <form
        className="pane-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (spec) setConfirm(spec);
        }}
      >
        <div className="pane-card-title">{tMaybe(meta.title)}</div>
        <div className="pane-card-sub">{tMaybe(meta.sub)}</div>
        <div className="field-with-btn">
          <input
            className="field mono-input"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setConfirm(null);
            }}
            placeholder={tMaybe(meta.placeholder)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          <button type="submit" className="btn-primary" disabled={!spec || Boolean(pending)}>
            {pending ? (
              <>
                <span className="spinner" /> {pending[1]}
              </>
            ) : (
              t("Pasang")
            )}
          </button>
        </div>
        <div className="example-row">
          <span className="example-label">{t("Contoh:")}</span>
          {meta.examples.map((raw) => {
            const ex = tMaybe(raw);
            return (
              <button key={raw} type="button" className="example-chip mono-xs" onClick={() => setValue(ex)}>
                {ex}
              </button>
            );
          })}
        </div>
        <ul className="tip-list">
          {meta.tips.map((tip) => (
            <li key={tip}>{tMaybe(tip)}</li>
          ))}
        </ul>
        {kind === "github" && (
          <div className="set-row">
            <button type="button" className="pill-btn" onClick={onBrowseGithub}>
              <IconSearch size={12} /> {t("Telusuri repo bertopik dsh-plugin")}
            </button>
            <a className="pill-btn" href="https://github.com/topics/dsh-plugin" target="_blank" rel="noreferrer">
              github.com/topics/dsh-plugin <IconExternal size={11} />
            </a>
          </div>
        )}
      </form>

      {confirm && (
        <InstallConfirm
          spec={confirm}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            const s = confirm;
            setConfirm(null);
            if (await onInstall(s)) setValue("");
          }}
        />
      )}
    </div>
  );
}
