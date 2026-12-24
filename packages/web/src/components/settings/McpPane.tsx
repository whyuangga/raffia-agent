import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  McpApproval,
  DiscoveredExternalMcp,
  McpCatalogItem,
  McpConnectResult,
  McpKeyValue,
  McpRegistryItem,
  McpServerInfo,
  McpServerInput,
  McpState,
  McpStatus,
  McpTemplate,
  McpTemplateField,
  McpToolApproval,
  McpTransport,
} from "@raffia/shared";
import {
  addMcpServer,
  connectMcpServer,
  exportMcpConfig,
  getExternalDiscovery,
  getMcpCatalog,
  importExternalMcp,
  importMcpConfig,
  listMcp,
  logoutMcpServer,
  removeMcpServer,
  searchMcpRegistry,
  updateMcpServer,
} from "../../api";
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconDownload,
  IconExternal,
  IconGlobe,
  IconKey,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTerminal,
  IconTrash,
  IconUpload,
} from "../icons";
import { getLang, locale, t, tk, tx, type TKey } from "../../i18n";
import { useBackLayer } from "../../back";
import type { BrandIcon } from "../../brandIcons";
import { brandIconFor, glyphColor } from "../../mcpBrand";

interface Props {
  /** false when the server runs with RAFFIA_DISABLE_MCP */
  enabled: boolean;
}

type Notice = { ok: boolean; text: string; link?: string };
type View = { kind: "list" } | { kind: "add" } | { kind: "edit"; server: McpServerInfo };
type AddTab = "catalog" | "registry" | "manual" | "import";

const STATUS: Record<McpStatus, { label: TKey; cls: string }> = {
  disabled: { label: tk("Nonaktif"), cls: "disabled" },
  idle: { label: tk("Siap"), cls: "" },
  connecting: { label: tk("Menyambung…"), cls: "pending" },
  connected: { label: tk("Tersambung"), cls: "active" },
  needs_auth: { label: tk("Perlu login"), cls: "pending" },
  error: { label: tk("Error"), cls: "failed" },
};

const TRANSPORT_LABEL: Record<McpTransport, TKey> = {
  http: tk("HTTP"),
  sse: tk("SSE (lama)"),
  stdio: tk("Lokal (stdio)"),
};

const APPROVAL_LABEL: Record<McpApproval, TKey> = {
  mode: tk("Ikuti mode akses"),
  always: tk("Selalu tanya"),
  never: tk("Jangan tanya (tepercaya)"),
};

const TOOL_APPROVAL_LABEL: Record<McpToolApproval, TKey> = {
  default: tk("Ikuti server"),
  ask: tk("Selalu tanya"),
  auto: tk("Langsung jalan"),
};

const CATEGORY_LABEL: Record<McpCatalogItem["category"], TKey> = {
  design: tk("Desain"),
  work: tk("Kerja & catatan"),
  dev: tk("Developer"),
  docs: tk("Dokumentasi"),
  local: tk("Lokal (jalan di PC ini)"),
};

const AUTH_LABEL: Record<McpCatalogItem["auth"], TKey | null> = {
  oauth: tk("Login (OAuth)"),
  token: tk("Butuh token"),
  optional: tk("Token opsional"),
  none: null,
};

const RUNTIME_LABEL: Record<NonNullable<McpRegistryItem["runtime"]>, string> = {
  node: "Node.js (npx)",
  python: "Python (uvx)",
  docker: "Docker",
};

const en = () => getLang() === "en";
const fmt = (n: number) => n.toLocaleString(locale());

function badgeColor(name: string, catalog: McpCatalogItem[] | null, catalogId?: string, icon?: BrandIcon | null): string {
  const c = catalogId && catalog?.find((x) => x.id === catalogId);
  if (c) return c.color;
  if (icon) return `#${icon.hex}`;
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 45% 45%)`;
}

/** Brand glyph (Simple Icons, see brandIcons.ts) when the service is recognised, otherwise the first letter. */
function Badge({ name, color, icon }: { name: string; color: string; icon?: BrandIcon | null }) {
  return (
    <span className={`mcp-badge${icon ? " has-icon" : ""}`} style={{ background: color }} aria-hidden title={icon?.title}>
      {icon ? (
        <svg viewBox="0 0 24 24" width="14" height="14" fill={glyphColor(color)} focusable="false">
          <path d={icon.path} />
        </svg>
      ) : (
        (name.trim()[0] ?? "?").toUpperCase()
      )}
    </span>
  );
}

/** Open the sign-in page. Returns false when a popup blocker stopped it (the card then shows a link). */
function openAuth(url: string): boolean {
  try {
    // no "noopener" feature: with it window.open always returns null, so a blocked popup could not be told apart
    const w = window.open(url, "_blank");
    if (w) w.opener = null;
    return Boolean(w);
  } catch {
    return false;
  }
}

export default function McpPane({ enabled }: Props) {
  const [state, setState] = useState<McpState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<McpCatalogItem[] | null>(null);
  const [externalMcp, setExternalMcp] = useState<DiscoveredExternalMcp[]>([]);
  const [view, setView] = useState<View>({ kind: "list" });
  // Back from a sub-page (add / edit) returns to the list before it closes Settings
  useBackLayer(view.kind !== "list", () => setView({ kind: "list" }));
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [authUrls, setAuthUrls] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showExport, setShowExport] = useState(false);
  const waitingLogin = useRef(0);

  const reload = useCallback(async () => {
    try {
      const [s, ext] = await Promise.all([listMcp(), getExternalDiscovery().catch(() => ({ skills: [], mcpServers: [] }))]);
      setState(s);
      setExternalMcp(ext.mcpServers);
      setLoadError(null);
      return s;
    } catch (e) {
      setLoadError((e as Error).message);
      return null;
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    try {
      setCatalog(await getMcpCatalog());
    } catch {
      /* the catalog tab shows its own error */
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload();
    void loadCatalog();
  }, [enabled, reload, loadCatalog]);

  // After opening a sign-in page: refresh while the user approves in the browser
  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => {
      if (waitingLogin.current > Date.now()) void reload();
    }, 2500);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [enabled, reload]);

  // Drop sign-in links once the server is signed in
  useEffect(() => {
    if (!state) return;
    setAuthUrls((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const id of Object.keys(prev)) {
        const s = state.servers.find((x) => x.id === id);
        if (!s || s.status !== "needs_auth") {
          delete next[id];
          changed = true;
          if (s?.status === "connected") {
            setNotice({ ok: true, text: t("{name} tersambung — {n} tool.", { name: s.name, n: s.tools.length }) });
          }
        }
      }
      return changed ? next : prev;
    });
  }, [state]);

  const setBusyFor = (id: string, label: string | null) =>
    setBusy((b) => {
      const n = { ...b };
      if (label) n[id] = label;
      else delete n[id];
      return n;
    });

  const replaceServer = (s: McpServerInfo) =>
    setState((prev) => {
      if (!prev) return prev;
      const exists = prev.servers.some((x) => x.id === s.id);
      const servers = exists ? prev.servers.map((x) => (x.id === s.id ? s : x)) : [...prev.servers, s];
      return { ...prev, servers, tokens: servers.reduce((sum, x) => sum + (x.enabled ? x.tokens : 0), 0) };
    });

  /** Handle a connect/add result: open the sign-in page when the server asks for it. */
  const afterConnect = (r: McpConnectResult, okText: string) => {
    replaceServer(r.server);
    if (r.authUrl) {
      setAuthUrls((a) => ({ ...a, [r.server.id]: r.authUrl! }));
      waitingLogin.current = Date.now() + 5 * 60_000;
      const opened = openAuth(r.authUrl);
      setNotice({
        ok: true,
        text: opened
          ? t("Halaman login {name} dibuka di browser. Setujui akses Raffia di sana, lalu kembali ke sini.", { name: r.server.name })
          : t("Klik “Buka halaman login” di kartu {name} untuk login.", { name: r.server.name }),
      });
    } else if (r.server.status === "error") {
      setNotice({ ok: false, text: r.server.error ?? t("Gagal tersambung.") });
    } else {
      setNotice({ ok: true, text: okText });
    }
  };

  const run = async (s: McpServerInfo, label: string, fn: () => Promise<void>) => {
    setBusyFor(s.id, label);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
    setBusyFor(s.id, null);
  };

  const connect = (s: McpServerInfo) =>
    run(s, t("Menyambung…"), async () => {
      const r = await connectMcpServer(s.id);
      afterConnect(
        r,
        t("{name} tersambung — {n} tool.", { name: r.server.name, n: r.server.tools.length })
      );
    });

  const patch = (s: McpServerInfo, p: McpServerInput, label = t("Menyimpan…")) =>
    run(s, label, async () => {
      const r = await updateMcpServer(s.id, p);
      replaceServer(r.server);
      if (r.authUrl) setAuthUrls((a) => ({ ...a, [r.server.id]: r.authUrl! }));
    });

  if (!enabled) {
    return (
      <div className="pane">
        <PaneHead />
        <div className="pane-empty">{t("MCP dimatikan di server (RAFFIA_DISABLE_MCP=1).")}</div>
      </div>
    );
  }

  if (view.kind === "add") {
    return (
      <AddServer
        catalog={catalog}
        onReloadCatalog={loadCatalog}
        onBack={() => setView({ kind: "list" })}
        onAdded={(r, text) => {
          setView({ kind: "list" });
          afterConnect(r, text);
          void loadCatalog();
        }}
        onImported={async (text) => {
          setView({ kind: "list" });
          setNotice({ ok: true, text });
          await reload();
          void loadCatalog();
        }}
      />
    );
  }

  if (view.kind === "edit") {
    const s = view.server;
    return (
      <div className="pane">
        <header className="pane-head with-back">
          <button type="button" className="back-link" onClick={() => setView({ kind: "list" })}>
            <IconChevronLeft size={15} /> MCP
          </button>
          <h2>{t("Edit {name}", { name: s.name })}</h2>
          <p>{t("Perubahan langsung dipakai. Rahasia (token, header, env) yang dikosongkan tetap memakai nilai lama.")}</p>
        </header>
        <ServerForm
          initial={s}
          submitLabel={t("Simpan")}
          onCancel={() => setView({ kind: "list" })}
          onSubmit={async (input) => {
            const r = await updateMcpServer(s.id, input);
            setView({ kind: "list" });
            afterConnect(r, t("{name} disimpan.", { name: r.server.name }));
          }}
        />
      </div>
    );
  }

  const servers = state?.servers ?? [];
  const totalTools = servers.reduce((n, s) => n + (s.enabled ? s.tools.filter((x) => x.enabled).length : 0), 0);

  return (
    <div className="pane">
      <PaneHead />

      <div className="mcp-toolbar">
        <div className="mcp-summary mono-xs">
          {state
            ? t("{servers} server · {tools} tool aktif · ±{tokens} token per pesan", {
                servers: servers.length,
                tools: totalTools,
                tokens: fmt(state.tokens),
              })
            : t("Memuat…")}
        </div>
        <button type="button" className="text-btn" onClick={() => setShowExport((v) => !v)} disabled={!servers.length}>
          <IconUpload size={13} /> {t("Export")}
        </button>
        <button type="button" className="pill-btn" onClick={() => setView({ kind: "add" })}>
          <IconPlus size={13} /> {t("Tambah server")}
        </button>
      </div>

      {showExport && <ExportBox onClose={() => setShowExport(false)} />}

      {externalMcp.filter((m) => !m.alreadyAdded).length > 0 && (
        <div className="pane-card" style={{ marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            {t("Server MCP terdeteksi dari Claude / Cursor ({n})", { n: externalMcp.filter((m) => !m.alreadyAdded).length })}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {externalMcp
              .filter((m) => !m.alreadyAdded)
              .slice(0, 8)
              .map((m) => (
                <div key={m.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: 12.5 }}>{m.name}</strong>{" "}
                    <span className="mono-xs faint-text">
                      ({m.origin} · {m.transport})
                    </span>
                    <div className="mono-xs faint-text" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {m.summary}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={Boolean(busy[m.id])}
                    onClick={async () => {
                      setBusy((prev) => ({ ...prev, [m.id]: t("Mengimpor…") }));
                      try {
                        const r = await importExternalMcp(m.id);
                        setNotice({ ok: true, text: t("Server MCP {name} diimpor ke Raffia.", { name: r.name }) });
                        await reload();
                      } catch (e) {
                        setNotice({ ok: false, text: (e as Error).message });
                      }
                      setBusy((prev) => {
                        const n = { ...prev };
                        delete n[m.id];
                        return n;
                      });
                    }}
                  >
                    {busy[m.id] || t("Pakai di Raffia")}
                  </button>
                </div>
              ))}
          </div>
        </div>
      )}

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}
      {loadError && <div className="pane-notice err">{loadError}</div>}

      {state && servers.length === 0 && (
        <div className="mcp-empty">
          <p>{t("Belum ada server MCP. Tambahkan Framer, GitHub, Notion, dan lainnya dengan sekali klik.")}</p>
          <button type="button" className="pill-btn" onClick={() => setView({ kind: "add" })}>
            <IconPlus size={13} /> {t("Buka katalog")}
          </button>
        </div>
      )}

      <div className="plugin-list">
        {servers.map((s) => {
          const icon = brandIconFor({ catalogId: s.catalogId, registryId: s.registryName, url: s.url, args: s.args, name: s.name });
          return (
            <ServerCard
              key={s.id}
              s={s}
              color={badgeColor(s.name, catalog, s.catalogId, icon)}
              icon={icon}
              busy={busy[s.id]}
              authUrl={authUrls[s.id]}
              expanded={Boolean(expanded[s.id])}
              onExpand={() => setExpanded((e) => ({ ...e, [s.id]: !e[s.id] }))}
              onToggle={() => patch(s, { enabled: !s.enabled }, s.enabled ? t("Menonaktifkan…") : t("Mengaktifkan…"))}
              onConnect={() => connect(s)}
              onLogout={() =>
                run(s, t("Logout…"), async () => {
                  replaceServer(await logoutMcpServer(s.id));
                  setNotice({ ok: true, text: t("Logout dari {name}. Token login dihapus dari Raffia.", { name: s.name }) });
                })
              }
              onEdit={() => setView({ kind: "edit", server: s })}
              onRemove={() =>
                run(s, t("Menghapus…"), async () => {
                  if (!window.confirm(t("Hapus server MCP {name}?", { name: s.name }))) return;
                  await removeMcpServer(s.id);
                  setState((prev) =>
                    prev ? { ...prev, servers: prev.servers.filter((x) => x.id !== s.id), tokens: prev.tokens - (s.enabled ? s.tokens : 0) } : prev
                  );
                  setNotice({ ok: true, text: t("{name} dihapus.", { name: s.name }) });
                  void loadCatalog();
                })
              }
              onApproval={(approval) => patch(s, { approval })}
              onTools={(tools) => patch(s, { tools })}
            />
          );
        })}
      </div>
    </div>
  );
}

function PaneHead() {
  return (
    <header className="pane-head">
      <h2>MCP</h2>
      <p>
        {tx(
          "Sambungkan Raffia ke aplikasi lain lewat {mcp} — Framer, GitHub, Notion, Figma, database, dan ribuan server lain. Tool-nya muncul sebagai {example}. Bisa juga lewat chat, mis. “tambahkan MCP Framer” — di mode Full access tanpa kartu izin.",
          { mcp: <strong>Model Context Protocol</strong>, example: <span className="mono-xs">framer__create_page</span> }
        )}{" "}
        <a href="https://modelcontextprotocol.io" target="_blank" rel="noreferrer" className="inline-link">
          modelcontextprotocol.io <IconExternal size={12} />
        </a>
      </p>
    </header>
  );
}

// ---------- installed server card ----------

interface CardProps {
  s: McpServerInfo;
  color: string;
  icon: BrandIcon | null;
  busy?: string;
  authUrl?: string;
  expanded: boolean;
  onExpand: () => void;
  onToggle: () => void;
  onConnect: () => void;
  onLogout: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onApproval: (a: McpApproval) => void;
  onTools: (tools: NonNullable<McpServerInput["tools"]>) => void;
}

function ServerCard({ s, color, icon, busy, authUrl, expanded, onExpand, onToggle, onConnect, onLogout, onEdit, onRemove, onApproval, onTools }: CardProps) {
  const st = STATUS[s.enabled ? s.status : "disabled"];
  const enabledTools = s.tools.filter((x) => x.enabled).length;
  const where = s.transport === "stdio" ? [s.command, ...s.args].join(" ") : s.url;
  return (
    <div className={`plugin-card mcp-card ${s.enabled ? "" : "off"}`}>
      <div className="plugin-top">
        <div className="plugin-title">
          <Badge name={s.name} color={color} icon={icon} />
          <span className="plugin-name">{s.name}</span>
          <span className="state-chip">{t(TRANSPORT_LABEL[s.transport])}</span>
          <span className={`state-chip ${st.cls}`}>{t(st.label)}</span>
          {s.oauth && (
            <span className="state-chip active" title={t("Token login disimpan di server Raffia, tidak pernah dikirim ke browser.")}>
              <IconKey size={11} /> OAuth
            </span>
          )}
        </div>
        <label className={`switch ${busy ? "busy" : ""}`} title={s.enabled ? t("Nonaktifkan") : t("Aktifkan")}>
          <input type="checkbox" checked={s.enabled} disabled={Boolean(busy)} onChange={onToggle} />
          <span className="switch-track" />
        </label>
      </div>

      <div className="mcp-where mono-xs" title={where}>
        {s.transport === "stdio" ? <IconTerminal size={12} /> : <IconGlobe size={12} />}
        <span>{where}</span>
      </div>
      {s.description && <div className="plugin-desc">{s.description}</div>}

      <div className="plugin-meta mono-xs">
        {s.serverName && (
          <span>
            {s.serverName}
            {s.serverVersion ? ` v${s.serverVersion}` : ""}
          </span>
        )}
        {s.tools.length > 0 ? (
          <span>{t("{on}/{all} tool aktif", { on: enabledTools, all: s.tools.length })}</span>
        ) : (
          s.status === "idle" && s.enabled && <span>{t("tersambung saat pertama dipakai")}</span>
        )}
        {s.tokens > 0 && <span>{t("±{n} token", { n: fmt(s.tokens) })}</span>}
        {s.homepage && (
          <a href={s.homepage} target="_blank" rel="noreferrer">
            {t("situs")}
          </a>
        )}
      </div>

      {s.enabled && s.status === "needs_auth" && (
        <div className="plugin-hint mcp-auth">
          <span>{t("Server ini butuh login. Klik Login, setujui akses Raffia di browser, lalu kembali ke sini.")}</span>
          {authUrl && (
            <a className="inline-link" href={authUrl} target="_blank" rel="noreferrer">
              {t("Buka halaman login")} <IconExternal size={11} />
            </a>
          )}
        </div>
      )}
      {s.enabled && s.status === "error" && s.error && <pre className="plugin-error">{s.error}</pre>}
      {s.stderr && (s.status === "error" || expanded) && (
        <details className="mcp-stderr">
          <summary>{t("Log proses")}</summary>
          <pre>{s.stderr}</pre>
        </details>
      )}

      <div className="plugin-actions">
        {busy ? (
          <span className="busy-label">
            <span className="spinner" /> {busy}
          </span>
        ) : (
          <>
            {s.enabled && s.status === "needs_auth" ? (
              <button type="button" className="pill-btn" onClick={onConnect}>
                <IconKey size={13} /> {t("Login")}
              </button>
            ) : (
              <button type="button" className="pill-btn" onClick={onConnect} disabled={!s.enabled}>
                <IconRefresh size={13} /> {t("Tes koneksi")}
              </button>
            )}
            {(s.tools.length > 0 || expanded) && (
              <button type="button" className="text-btn" onClick={onExpand} aria-expanded={expanded}>
                {expanded ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />} {t("Tool & izin")}
              </button>
            )}
            <button type="button" className="text-btn" onClick={onEdit}>
              <IconPencil size={13} /> {t("Edit")}
            </button>
            {s.oauth && (
              <button type="button" className="text-btn" onClick={onLogout}>
                {t("Logout")}
              </button>
            )}
            <button type="button" className="text-btn danger" onClick={onRemove}>
              <IconTrash size={13} /> {t("Hapus")}
            </button>
          </>
        )}
      </div>

      {expanded && <ToolsPanel s={s} disabled={Boolean(busy)} onApproval={onApproval} onTools={onTools} />}
    </div>
  );
}

function ToolsPanel({
  s,
  disabled,
  onApproval,
  onTools,
}: {
  s: McpServerInfo;
  disabled: boolean;
  onApproval: (a: McpApproval) => void;
  onTools: (tools: NonNullable<McpServerInput["tools"]>) => void;
}) {
  const setAll = (enabled: boolean) => onTools(Object.fromEntries(s.tools.map((x) => [x.name, { enabled }])));
  return (
    <div className="mcp-tools">
      <label className="form-field">
        <span>{t("Izin sebelum menjalankan tool")}</span>
        <select className="field" value={s.approval} disabled={disabled} onChange={(e) => onApproval(e.target.value as McpApproval)}>
          {(Object.keys(APPROVAL_LABEL) as McpApproval[]).map((a) => (
            <option key={a} value={a}>
              {t(APPROVAL_LABEL[a])}
            </option>
          ))}
        </select>
        <small>
          {s.approval === "mode"
            ? t("Read-only & Workspace: tanya dulu untuk tool yang bisa mengubah sesuatu. Full access: langsung jalan.")
            : s.approval === "always"
              ? t("Kartu izin muncul untuk setiap tool, di semua mode.")
              : t("Semua tool langsung jalan tanpa kartu izin, di semua mode.")}
        </small>
      </label>

      {s.tools.length > 0 ? (
        <>
          <div className="mcp-tools-head">
            <span>{t("Matikan tool yang tidak dipakai supaya hemat context.")}</span>
            <button type="button" className="text-btn" disabled={disabled} onClick={() => setAll(true)}>
              {t("Semua on")}
            </button>
            <button type="button" className="text-btn" disabled={disabled} onClick={() => setAll(false)}>
              {t("Semua off")}
            </button>
          </div>
          <div className="mcp-tool-list">
            {s.tools.map((tool) => (
              <div key={tool.name} className={`mcp-tool ${tool.enabled ? "" : "off"}`}>
                <label className={`switch sm ${disabled ? "busy" : ""}`}>
                  <input
                    type="checkbox"
                    checked={tool.enabled}
                    disabled={disabled}
                    onChange={() => onTools({ [tool.name]: { enabled: !tool.enabled } })}
                    aria-label={tool.name}
                  />
                  <span className="switch-track" />
                </label>
                <div className="mcp-tool-main">
                  <div className="mcp-tool-name">
                    <span className="mono-xs">{tool.name}</span>
                    {tool.readOnly && <span className="state-chip active">{t("baca saja")}</span>}
                    {tool.destructive && <span className="state-chip failed">{t("bisa menghapus")}</span>}
                    <span className="mono-xs muted">{t("±{n} token", { n: fmt(tool.tokens) })}</span>
                  </div>
                  {(tool.title || tool.description) && <div className="mcp-tool-desc">{tool.title && tool.title !== tool.name ? `${tool.title} — ` : ""}{tool.description}</div>}
                </div>
                <select
                  className="field mcp-tool-approval"
                  value={tool.approval}
                  disabled={disabled}
                  onChange={(e) => onTools({ [tool.name]: { approval: e.target.value as McpToolApproval } })}
                  aria-label={t("Izin {tool}", { tool: tool.name })}
                >
                  {(Object.keys(TOOL_APPROVAL_LABEL) as McpToolApproval[]).map((a) => (
                    <option key={a} value={a}>
                      {t(TOOL_APPROVAL_LABEL[a])}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className="browse-note">{t("Daftar tool muncul setelah server tersambung. Klik Tes koneksi.")}</div>
      )}
    </div>
  );
}

function ExportBox({ onClose }: { onClose: () => void }) {
  const [secrets, setSecrets] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    exportMcpConfig(secrets)
      .then((r) => alive && setText(JSON.stringify(r, null, 2)))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [secrets]);
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = "mcp.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="pane-card mcp-export">
      <div className="mcp-tools-head">
        <span>{t("Format mcpServers — bisa dipakai di Claude Desktop, Cursor, atau Raffia lain.")}</span>
        <button type="button" className="text-btn" onClick={onClose}>
          {t("Tutup")}
        </button>
      </div>
      {error ? (
        <div className="pane-notice err">{error}</div>
      ) : (
        <textarea className="field mono-input" rows={8} readOnly value={text} />
      )}
      <div className="plugin-actions">
        <label className="mcp-check">
          <input type="checkbox" checked={secrets} onChange={(e) => setSecrets(e.target.checked)} />
          {t("Sertakan token & rahasia")}
        </label>
        <span className="grow" />
        <button
          type="button"
          className="text-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          <IconCopy size={13} /> {copied ? t("Disalin") : t("Salin")}
        </button>
        <button type="button" className="pill-btn" onClick={download}>
          <IconDownload size={13} /> mcp.json
        </button>
      </div>
    </div>
  );
}

// ---------- add server: catalog / registry / manual / import ----------

function AddServer({
  catalog,
  onReloadCatalog,
  onBack,
  onAdded,
  onImported,
}: {
  catalog: McpCatalogItem[] | null;
  onReloadCatalog: () => Promise<void>;
  onBack: () => void;
  onAdded: (r: McpConnectResult, text: string) => void;
  onImported: (text: string) => void | Promise<void>;
}) {
  const [tab, setTab] = useState<AddTab>("catalog");
  const added = (r: McpConnectResult) =>
    onAdded(
      r,
      r.server.status === "connected"
        ? t("{name} ditambahkan — {n} tool siap dipakai.", { name: r.server.name, n: r.server.tools.length })
        : t("{name} ditambahkan.", { name: r.server.name })
    );
  const tabs: [AddTab, TKey][] = [
    ["catalog", tk("Katalog")],
    ["registry", tk("MCP Registry")],
    ["manual", tk("Manual")],
    ["import", tk("Import JSON")],
  ];
  return (
    <div className="pane">
      <header className="pane-head with-back">
        <button type="button" className="back-link" onClick={onBack}>
          <IconChevronLeft size={15} /> MCP
        </button>
        <h2>{t("Tambah server MCP")}</h2>
        <p>{t("Pilih dari katalog, cari di MCP Registry resmi, isi manual, atau tempel config dari Claude Desktop / Cursor / VS Code.")}</p>
      </header>
      <div className="seg pane-seg">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" className={`seg-btn ${tab === id ? "active" : ""}`} onClick={() => setTab(id)}>
            {t(label)}
          </button>
        ))}
      </div>
      {tab === "catalog" && <CatalogList catalog={catalog} onReload={onReloadCatalog} onAdded={added} />}
      {tab === "registry" && <RegistrySearch onAdded={added} />}
      {tab === "manual" && (
        <ServerForm
          submitLabel={t("Tambah")}
          onCancel={onBack}
          onSubmit={async (server) => added(await addMcpServer({ server }))}
        />
      )}
      {tab === "import" && <ImportBox onImported={onImported} />}
    </div>
  );
}

function CatalogList({
  catalog,
  onReload,
  onAdded,
}: {
  catalog: McpCatalogItem[] | null;
  onReload: () => Promise<void>;
  onAdded: (r: McpConnectResult) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!catalog) void onReload();
  }, [catalog, onReload]);
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (catalog ?? []).filter(
      (c) => !q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q) || c.descriptionEn.toLowerCase().includes(q)
    );
    const order: McpCatalogItem["category"][] = ["design", "work", "dev", "docs", "local"];
    return order.map((cat) => [cat, list.filter((c) => c.category === cat)] as const).filter(([, l]) => l.length);
  }, [catalog, query]);

  if (!catalog) return <div className="pane-empty"><span className="spinner" /></div>;
  return (
    <div className="browse">
      <div className="model-search boxed">
        <IconSearch size={14} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Cari di katalog (cth: framer, github, database)…")} aria-label={t("Cari di katalog")} />
      </div>
      {groups.map(([cat, items]) => (
        <section key={cat} className="mcp-group">
          <div className="builtin-section-title">{t(CATEGORY_LABEL[cat])}</div>
          <div className="plugin-list">
            {items.map((c) => (
              <TemplateCard
                key={c.id}
                title={c.name}
                color={c.color}
                icon={brandIconFor({ catalogId: c.id })}
                description={en() ? c.descriptionEn : c.description}
                note={en() ? c.noteEn ?? c.note : c.note}
                chips={[AUTH_LABEL[c.auth] ? t(AUTH_LABEL[c.auth]!) : null, c.transport === "stdio" ? t("Lokal") : null]}
                homepage={c.homepage}
                fields={c.fields ?? []}
                added={c.added}
                open={open === c.id}
                onOpen={() => setOpen(open === c.id ? null : c.id)}
                onSubmit={async (values) => onAdded(await addMcpServer({ catalogId: c.id, values }))}
              />
            ))}
          </div>
        </section>
      ))}
      {groups.length === 0 && (
        <div className="pane-empty">{t("Tidak ada di katalog. Coba tab MCP Registry atau Manual.")}</div>
      )}
    </div>
  );
}

const regIcon = (it: McpRegistryItem) =>
  brandIconFor({ registryId: it.id, url: it.template?.url, args: it.template?.args, name: it.title });

function RegistrySearch({ onAdded }: { onAdded: (r: McpConnectResult) => void }) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<McpRegistryItem[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const seq = useRef(0);

  const search = useCallback(async (q: string, after?: string) => {
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const r = await searchMcpRegistry(q, after);
      if (my !== seq.current) return;
      setItems((prev) => (after ? [...prev, ...r.items] : r.items));
      setCursor(r.nextCursor);
      if (r.error) setError(r.error);
    } catch (e) {
      if (my === seq.current) setError((e as Error).message);
    }
    if (my === seq.current) setLoading(false);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => void search(query.trim()), query ? 400 : 0);
    return () => window.clearTimeout(id);
  }, [query, search]);

  return (
    <div className="browse">
      <div className="model-search boxed">
        <IconSearch size={14} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("Cari di MCP Registry resmi (cth: notion, postgres, slack)…")}
          aria-label={t("Cari di MCP Registry")}
        />
        {loading && <span className="spinner" />}
      </div>
      <div className="browse-note">
        {tx("Server dari {link}. Nama reverse-DNS (mis. com.notion/mcp) sudah diverifikasi pemilik domainnya; selain itu dari komunitas — pasang yang kamu percaya saja.", {
          link: (
            <a href="https://registry.modelcontextprotocol.io" target="_blank" rel="noreferrer" className="inline-link">
              registry.modelcontextprotocol.io <IconExternal size={11} />
            </a>
          ),
        })}
      </div>
      {error && <div className="pane-notice err">{error}</div>}
      <div className="plugin-list">
        {items.map((it) => (
          <TemplateCard
            key={it.id}
            title={it.title}
            subtitle={it.id}
            version={it.version}
            color={badgeColor(it.title, null, undefined, regIcon(it))}
            icon={regIcon(it)}
            description={it.description}
            chips={[it.runtime ? RUNTIME_LABEL[it.runtime] : it.template ? t("Remote") : null]}
            homepage={it.websiteUrl ?? it.repositoryUrl}
            fields={it.template?.fields ?? []}
            added={it.added}
            unsupported={it.template ? undefined : it.reason ?? t("Tidak bisa ditambahkan otomatis")}
            open={open === it.id}
            onOpen={() => setOpen(open === it.id ? null : it.id)}
            onSubmit={async (values) => onAdded(await addMcpServer({ template: it.template as McpTemplate, values }))}
          />
        ))}
      </div>
      {!loading && !error && items.length === 0 && <div className="pane-empty">{t("Tidak ada hasil.")}</div>}
      {cursor && (
        <button type="button" className="pill-btn mcp-more" disabled={loading} onClick={() => void search(query.trim(), cursor)}>
          {t("Muat lagi")}
        </button>
      )}
    </div>
  );
}

function TemplateCard(p: {
  title: string;
  subtitle?: string;
  version?: string;
  color: string;
  icon?: BrandIcon | null;
  description: string;
  note?: string;
  chips: (string | null)[];
  homepage?: string;
  fields: McpTemplateField[];
  added: boolean;
  unsupported?: string;
  open: boolean;
  onOpen: () => void;
  onSubmit: (values: Record<string, string>) => Promise<void>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const visible = p.fields;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onSubmit(values);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const quick = visible.length === 0;

  return (
    <div className="plugin-card result mcp-template">
      <div className="plugin-top">
        <div className="plugin-title">
          <Badge name={p.title} color={p.color} icon={p.icon} />
          {p.homepage ? (
            <a className="plugin-name link" href={p.homepage} target="_blank" rel="noreferrer">
              {p.title}
            </a>
          ) : (
            <span className="plugin-name">{p.title}</span>
          )}
          {p.version && <span className="mono-xs plugin-version">v{p.version}</span>}
          {p.chips.filter(Boolean).map((c) => (
            <span key={c} className="state-chip">
              {c}
            </span>
          ))}
        </div>
        {busy ? (
          <span className="busy-label">
            <span className="spinner" /> {t("Menambahkan…")}
          </span>
        ) : p.added ? (
          <span className="state-chip active">{t("Sudah ditambahkan")}</span>
        ) : p.unsupported ? null : (
          <button type="button" className="pill-btn" onClick={quick ? submit : p.onOpen} aria-expanded={quick ? undefined : p.open}>
            <IconPlus size={13} /> {t("Tambah")}
          </button>
        )}
      </div>
      {p.subtitle && <div className="mono-xs muted">{p.subtitle}</div>}
      {p.description && <div className="plugin-desc">{p.description}</div>}
      {p.note && <div className="plugin-hint">{p.note}</div>}
      {p.unsupported && <div className="browse-note">{p.unsupported}</div>}
      {p.open && !quick && !p.added && (
        <form
          className="config-editor mcp-fields"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {visible.map((f) => (
            <label key={f.key} className="form-field">
              <span className="form-field-row">
                <span>
                  {en() && f.labelEn ? f.labelEn : f.label} {!f.required && <em>{t("(opsional)")}</em>}
                </span>
                {f.helpUrl && (
                  <a className="inline-link" href={f.helpUrl} target="_blank" rel="noreferrer">
                    {t("Dapatkan")} <IconExternal size={11} />
                  </a>
                )}
              </span>
              <input
                className={`field ${f.secret ? "mono-input" : ""}`}
                type={f.secret ? "password" : "text"}
                autoComplete="off"
                value={values[f.key] ?? (f.default && f.default !== "{workspace}" ? f.default : "")}
                placeholder={f.default === "{workspace}" ? t("Kosong = folder workspace Raffia") : f.placeholder ?? ""}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </label>
          ))}
          {error && <div className="pane-notice err">{error}</div>}
          <div className="plugin-actions">
            <span className="grow" />
            <button type="button" className="text-btn" onClick={p.onOpen}>
              {t("Batal")}
            </button>
            <button type="submit" className="pill-btn" disabled={busy}>
              <IconPlus size={13} /> {t("Tambah")}
            </button>
          </div>
        </form>
      )}
      {quick && error && <div className="pane-notice err">{error}</div>}
    </div>
  );
}

function ImportBox({ onImported }: { onImported: (text: string) => void | Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await importMcpConfig(text);
      const parts = [r.added.length ? t("Ditambahkan: {names}.", { names: r.added.join(", ") }) : t("Tidak ada server baru.")];
      if (r.skipped.length) parts.push(t("Dilewati: {list}.", { list: r.skipped.map((s) => `${s.name} (${s.reason})`).join(", ") }));
      await onImported(parts.join(" "));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div className="config-editor">
      <div className="browse-note">
        {t("Tempel isi claude_desktop_config.json, .cursor/mcp.json, .vscode/mcp.json, atau opencode.json. Server yang namanya sudah ada dilewati.")}
      </div>
      <textarea
        className="field mono-input"
        rows={12}
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        placeholder={'{\n  "mcpServers": {\n    "framer": { "url": "https://mcp.framer.com/mcp" },\n    "chrome-devtools": { "command": "npx", "args": ["-y", "chrome-devtools-mcp@latest"] }\n  }\n}'}
      />
      {error && <div className="pane-notice err">{error}</div>}
      <div className="plugin-actions">
        <span className="grow" />
        <button type="button" className="pill-btn" disabled={busy || !text.trim()} onClick={submit}>
          {busy ? <span className="spinner" /> : <IconDownload size={13} />} {t("Import")}
        </button>
      </div>
    </div>
  );
}

// ---------- manual add / edit form ----------

function KvEditor({
  label,
  rows,
  onChange,
  namePlaceholder,
  valuePlaceholder,
}: {
  label: string;
  rows: McpKeyValue[];
  onChange: (rows: McpKeyValue[]) => void;
  namePlaceholder: string;
  valuePlaceholder: string;
}) {
  const set = (i: number, patch: Partial<McpKeyValue>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="form-field">
      <span>{label}</span>
      {rows.map((r, i) => (
        <div key={i} className="mcp-kv">
          <input className="field mono-input" value={r.name} placeholder={namePlaceholder} onChange={(e) => set(i, { name: e.target.value })} />
          <input
            className="field mono-input"
            type={r.secret ? "password" : "text"}
            autoComplete="off"
            value={r.value}
            placeholder={r.set ? t("tersimpan — kosongkan untuk tetap") : valuePlaceholder}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          <label className="mcp-check" title={t("Rahasia: tidak pernah dikirim balik ke browser")}>
            <input type="checkbox" checked={Boolean(r.secret)} onChange={(e) => set(i, { secret: e.target.checked })} />
            <IconKey size={12} />
          </label>
          <button type="button" className="ghost-icon" aria-label={t("Hapus")} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            <IconTrash size={13} />
          </button>
        </div>
      ))}
      <button type="button" className="text-btn accent mcp-kv-add" onClick={() => onChange([...rows, { name: "", value: "", secret: true }])}>
        <IconPlus size={12} /> {t("Tambah baris")}
      </button>
    </div>
  );
}

function ServerForm({
  initial,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial?: McpServerInfo;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (input: McpServerInput) => Promise<void>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [transport, setTransport] = useState<McpTransport>(initial?.transport ?? "http");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [args, setArgs] = useState((initial?.args ?? []).join("\n"));
  const [cwd, setCwd] = useState(initial?.cwd ?? "");
  const [headers, setHeaders] = useState<McpKeyValue[]>(initial?.headers ?? []);
  const [env, setEnv] = useState<McpKeyValue[]>(initial?.env ?? []);
  const [approval, setApproval] = useState<McpApproval>(initial?.approval ?? "mode");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const clean = (rows: McpKeyValue[]) =>
      rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), value: r.value, secret: r.secret }));
    try {
      await onSubmit({
        name: name.trim() || undefined,
        transport,
        url: transport === "stdio" ? "" : url.trim(),
        command: transport === "stdio" ? command.trim() : "",
        args: transport === "stdio" ? args.split("\n").map((a) => a.trim()).filter(Boolean) : [],
        cwd: transport === "stdio" ? cwd.trim() : "",
        headers: transport === "stdio" ? [] : clean(headers),
        env: transport === "stdio" ? clean(env) : [],
        approval,
      });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <form
      className="pane-card config-editor mcp-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label className="form-field">
        <span>{t("Nama")}</span>
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("cth: Framer")} />
        <small>{t("Dipakai sebagai awalan nama tool, mis. framer__create_page.")}</small>
      </label>
      <div className="form-field">
        <span>{t("Jenis")}</span>
        <div className="seg seg-sm">
          {(["http", "sse", "stdio"] as McpTransport[]).map((tr) => (
            <button key={tr} type="button" className={`seg-btn ${transport === tr ? "active" : ""}`} onClick={() => setTransport(tr)}>
              {tr === "stdio" ? <IconTerminal size={12} /> : <IconGlobe size={12} />} {t(TRANSPORT_LABEL[tr])}
            </button>
          ))}
        </div>
      </div>

      {transport === "stdio" ? (
        <>
          <div className="field-grid">
            <label className="form-field">
              <span>{t("Command")}</span>
              <input className="field mono-input" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" />
            </label>
            <label className="form-field">
              <span>
                {t("Folder kerja")} <em>{t("(opsional)")}</em>
              </span>
              <input className="field mono-input" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder={t("Kosong = folder workspace Raffia")} />
            </label>
          </div>
          <label className="form-field">
            <span>{t("Argumen (satu per baris)")}</span>
            <textarea className="field mono-input" rows={3} value={args} onChange={(e) => setArgs(e.target.value)} placeholder={"-y\nchrome-devtools-mcp@latest"} spellCheck={false} />
          </label>
          <KvEditor label={t("Environment variable")} rows={env} onChange={setEnv} namePlaceholder="API_KEY" valuePlaceholder={t("nilai")} />
          <div className="plugin-hint">{t("Server lokal menjalankan perintah ini di PC tempat Raffia berjalan. Tambahkan hanya dari sumber yang kamu percaya.")}</div>
        </>
      ) : (
        <>
          <label className="form-field">
            <span>{t("URL server")}</span>
            <input className="field mono-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" inputMode="url" />
            <small>{t("Kalau server butuh login, tombol Login muncul setelah disimpan. Token login disimpan di server Raffia.")}</small>
          </label>
          <KvEditor label={t("Header (opsional)")} rows={headers} onChange={setHeaders} namePlaceholder="Authorization" valuePlaceholder="Bearer …" />
        </>
      )}

      <label className="form-field">
        <span>{t("Izin sebelum menjalankan tool")}</span>
        <select className="field" value={approval} onChange={(e) => setApproval(e.target.value as McpApproval)}>
          {(Object.keys(APPROVAL_LABEL) as McpApproval[]).map((a) => (
            <option key={a} value={a}>
              {t(APPROVAL_LABEL[a])}
            </option>
          ))}
        </select>
      </label>

      {error && <div className="pane-notice err">{error}</div>}
      <div className="plugin-actions">
        <span className="grow" />
        <button type="button" className="text-btn" onClick={onCancel}>
          {t("Batal")}
        </button>
        <button type="submit" className="pill-btn" disabled={busy}>
          {busy && <span className="spinner" />} {submitLabel}
        </button>
      </div>
    </form>
  );
}
