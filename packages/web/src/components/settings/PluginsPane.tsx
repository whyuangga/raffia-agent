import { useCallback, useEffect, useRef, useState } from "react";
import type { InstalledPlugin, PluginSearchItem, PluginState } from "@rune/shared";
import { installPlugin, listPlugins, searchPlugins, uninstallPlugin, updatePlugin } from "../../api";
import { IconDownload, IconExternal, IconSearch, IconWrench } from "../icons";

interface Props {
  /** false when the server runs with RUNE_DISABLE_PLUGINS */
  enabled: boolean;
}

const STATE_LABEL: Record<PluginState, string> = {
  active: "Aktif",
  pending: "Butuh service DSH",
  failed: "Gagal dimuat",
  disabled: "Nonaktif",
  invalid: "Bukan plugin DSH",
};

function compact(n?: number) {
  if (n === undefined) return "";
  return new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export default function PluginsPane({ enabled }: Props) {
  const [tab, setTab] = useState<"installed" | "browse">("installed");
  const [installed, setInstalled] = useState<InstalledPlugin[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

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
  }, [enabled, reload]);

  useEffect(() => {
    if (!enabled) return;
    if (installed && installed.length === 0) setTab("browse");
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

  const doInstall = async (spec: string) => {
    const name = spec.trim();
    if (!name) return;
    setBusyFor(name, "Memasang…");
    setNotice(null);
    try {
      const p = await installPlugin(name);
      setNotice({
        ok: p.state === "active",
        text:
          p.state === "active"
            ? `${p.name} terpasang${p.tools.length ? ` · ${p.tools.filter((t) => !t.conflict).length} tool aktif` : ""}.`
            : `${p.name} terpasang, status: ${STATE_LABEL[p.state]}.`,
      });
      await reload();
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    } finally {
      setBusyFor(name, null);
    }
  };

  if (!enabled) {
    return (
      <div className="pane">
        <PaneHead />
        <div className="pane-empty">Sistem plugin dimatikan di server (RUNE_DISABLE_PLUGINS=1).</div>
      </div>
    );
  }

  return (
    <div className="pane">
      <PaneHead />

      <div className="seg pane-seg">
        <button type="button" className={`seg-btn ${tab === "installed" ? "active" : ""}`} onClick={() => setTab("installed")}>
          Terpasang{installed && installed.length ? ` (${installed.length})` : ""}
        </button>
        <button type="button" className={`seg-btn ${tab === "browse" ? "active" : ""}`} onClick={() => setTab("browse")}>
          Jelajahi
        </button>
      </div>

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}

      {tab === "installed" ? (
        <InstalledList
          plugins={installed}
          error={loadError}
          busy={busy}
          onBrowse={() => setTab("browse")}
          onToggle={async (p) => {
            setBusyFor(p.name, p.enabled ? "Menonaktifkan…" : "Mengaktifkan…");
            await updatePlugin(p.name, { enabled: !p.enabled }).catch((e) => setNotice({ ok: false, text: e.message }));
            setBusyFor(p.name, null);
            await reload();
          }}
          onSaveConfig={async (p, config) => {
            setBusyFor(p.name, "Menyimpan…");
            try {
              await updatePlugin(p.name, { config });
              setNotice({ ok: true, text: `Konfigurasi ${p.name} disimpan dan plugin dimuat ulang.` });
            } catch (e) {
              setNotice({ ok: false, text: (e as Error).message });
            }
            setBusyFor(p.name, null);
            await reload();
          }}
          onUninstall={async (p) => {
            setBusyFor(p.name, "Mencopot…");
            try {
              await uninstallPlugin(p.name);
              setNotice({ ok: true, text: `${p.name} dicopot.` });
            } catch (e) {
              setNotice({ ok: false, text: (e as Error).message });
            }
            setBusyFor(p.name, null);
            await reload();
          }}
        />
      ) : (
        <Browse busy={busy} installedNames={new Set((installed ?? []).map((p) => p.name))} onInstall={doInstall} />
      )}
    </div>
  );
}

function PaneHead() {
  return (
    <header className="pane-head">
      <h2>Plugins</h2>
      <p>
        Pasang plugin <strong>DeepSeek Harness (DSH)</strong> dari npm. Rune menjalankannya di runtime Cordis dan
        menyediakan service <span className="mono-xs">tools</span>, jadi plugin yang menambah tool untuk agent langsung
        jalan. Plugin UI/sesi/memori butuh runtime DSH penuh.{" "}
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
  onUninstall: (p: InstalledPlugin) => void;
}

function InstalledList({ plugins, error, busy, onBrowse, onToggle, onSaveConfig, onUninstall }: InstalledProps) {
  const [configOpen, setConfigOpen] = useState<string | null>(null);
  const [configDraft, setConfigDraft] = useState("");
  const [configError, setConfigError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  if (plugins === null) {
    return (
      <div className="pane-empty">
        <span className="spinner" /> Memuat plugin…
      </div>
    );
  }
  if (error) return <div className="pane-notice err">{error}</div>;
  if (plugins.length === 0) {
    return (
      <div className="pane-empty">
        Belum ada plugin terpasang.{" "}
        <button type="button" className="text-btn accent" onClick={onBrowse}>
          Jelajahi plugin DSH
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
                <span className={`state-chip ${p.state}`}>{STATE_LABEL[p.state]}</span>
              </div>
              <label className={`switch ${isBusy ? "busy" : ""}`} title={p.enabled ? "Nonaktifkan" : "Aktifkan"}>
                <input type="checkbox" checked={p.enabled} disabled={Boolean(isBusy)} onChange={() => onToggle(p)} />
                <span className="switch-track" />
              </label>
            </div>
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
                Dilewati karena namanya bentrok dengan tool lain:{" "}
                {p.tools
                  .filter((t) => t.conflict)
                  .map((t) => t.name)
                  .join(", ")}
              </div>
            )}
            {p.state === "active" && p.tools.length === 0 && (
              <div className="plugin-hint">
                Aktif, tapi tidak mendaftarkan tool. Plugin ini mungkin memakai hook DSH (event/UI) yang belum disediakan Rune.
              </div>
            )}
            {p.state === "pending" && p.missingServices.length > 0 && (
              <div className="plugin-hint">
                Menunggu service yang belum ada di Rune:{" "}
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
                    Batal
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      try {
                        const parsed = JSON.parse(configDraft || "{}");
                        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Harus objek JSON");
                        onSaveConfig(p, parsed);
                        setConfigOpen(null);
                      } catch (e) {
                        setConfigError(`JSON tidak valid: ${(e as Error).message}`);
                      }
                    }}
                  >
                    Simpan & muat ulang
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
                  <span className="confirm-text">Copot plugin ini?</span>
                  <button type="button" className="pill-btn" onClick={() => setConfirmRemove(null)}>
                    Batal
                  </button>
                  <button
                    type="button"
                    className="pill-btn danger-solid"
                    onClick={() => {
                      setConfirmRemove(null);
                      onUninstall(p);
                    }}
                  >
                    Copot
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
                    Konfigurasi
                  </button>
                  {p.homepage && (
                    <a className="pill-btn" href={p.homepage} target="_blank" rel="noreferrer">
                      Repo <IconExternal size={11} />
                    </a>
                  )}
                  <button type="button" className="text-btn danger" onClick={() => setConfirmRemove(p.name)}>
                    Copot
                  </button>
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
  busy: Record<string, string>;
  installedNames: Set<string>;
  onInstall: (spec: string) => Promise<void>;
}

function Browse({ busy, installedNames, onInstall }: BrowseProps) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<PluginSearchItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const reqId = useRef(0);

  const run = useCallback(async (q: string, from = 0) => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await searchPlugins(q, from);
      if (id !== reqId.current) return;
      setTotal(res.total);
      setItems((prev) => (from ? [...prev, ...res.items] : res.items));
    } catch (e) {
      if (id === reqId.current) setError((e as Error).message);
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => run(query), query ? 350 : 0);
    return () => clearTimeout(t);
  }, [query, run]);

  const askInstall = (name: string) => setConfirm(name);

  return (
    <div className="browse">
      <div className="browse-bar">
        <div className="model-search boxed grow">
          <IconSearch size={14} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari plugin DSH di npm (cth: search, database, git)…"
            aria-label="Cari plugin"
          />
          {loading && <span className="spinner" />}
        </div>
      </div>

      {confirm && (
        <div className="install-confirm">
          <div>
            <strong>Pasang {confirm}?</strong>
            <p>
              Plugin menjalankan kode dengan akses penuh di mesin agent. Pasang hanya dari sumber yang kamu percaya — cek
              repo-nya dulu kalau ragu.
            </p>
          </div>
          <div className="set-row end">
            <button type="button" className="btn-secondary" onClick={() => setConfirm(null)}>
              Batal
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={async () => {
                const name = confirm;
                setConfirm(null);
                await onInstall(name);
                setItems((prev) => prev.map((it) => (it.name === name ? { ...it, installed: true } : it)));
              }}
            >
              Pasang
            </button>
          </div>
        </div>
      )}

      {error && <div className="pane-notice err">{error}</div>}

      <div className="plugin-list">
        {items.map((it) => {
          const isInstalled = it.installed || installedNames.has(it.name);
          const isBusy = busy[it.name];
          return (
            <div key={it.name} className="plugin-card result">
              <div className="plugin-top">
                <div className="plugin-title">
                  <a className="plugin-name link" href={it.npmUrl} target="_blank" rel="noreferrer">
                    {it.name}
                  </a>
                  <span className="mono-xs plugin-version">v{it.version}</span>
                </div>
                {isBusy ? (
                  <span className="busy-label">
                    <span className="spinner" /> {isBusy}
                  </span>
                ) : isInstalled ? (
                  <span className="state-chip active">Terpasang</span>
                ) : (
                  <button type="button" className="pill-btn" onClick={() => askInstall(it.name)}>
                    <IconDownload size={13} /> Pasang
                  </button>
                )}
              </div>
              {it.description && <div className="plugin-desc">{it.description}</div>}
              <div className="plugin-meta mono-xs">
                {it.weeklyDownloads !== undefined && <span>{compact(it.weeklyDownloads)} unduhan/minggu</span>}
                {it.date && <span>diperbarui {new Date(it.date).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })}</span>}
                {it.publisher && <span>@{it.publisher}</span>}
                {it.repositoryUrl && (
                  <a href={it.repositoryUrl} target="_blank" rel="noreferrer">
                    repo
                  </a>
                )}
              </div>
            </div>
          );
        })}
        {!loading && !error && items.length === 0 && <div className="pane-empty">Tidak ada plugin yang cocok.</div>}
      </div>

      {items.length > 0 && items.length < total && (
        <button type="button" className="btn-secondary full" disabled={loading} onClick={() => run(query, items.length)}>
          {loading ? "Memuat…" : `Muat lagi (${items.length} dari ${total.toLocaleString("id-ID")})`}
        </button>
      )}

      <form
        className="pane-card manual-install"
        onSubmit={(e) => {
          e.preventDefault();
          if (manual.trim()) askInstall(manual.trim());
          setManual("");
        }}
      >
        <div className="pane-card-title">Pasang manual</div>
        <div className="pane-card-sub">Nama paket npm, opsional dengan versi — cth: dsh-hello-tool@0.1.0</div>
        <div className="field-with-btn">
          <input className="field mono-input" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="nama-paket@versi" />
          <button type="submit" className="btn-secondary" disabled={!manual.trim()}>
            Pasang
          </button>
        </div>
      </form>
    </div>
  );
}
