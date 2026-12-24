import { useCallback, useEffect, useMemo, useState } from "react";
import type { DiscoveredExternalSkill, InstalledSkill, SkillCandidate, SkillDetail, SkillPreview, SkillSource } from "@raffia/shared";
import {
  createSkill,
  getExternalDiscovery,
  getSkill,
  importExternalSkill,
  installSkills,
  listSkills,
  previewSkills,
  refreshSkill,
  uninstallSkill,
  updateSkill,
} from "../../api";
import {
  IconBook,
  IconChevronDown,
  IconChevronRight,
  IconExternal,
  IconFile,
  IconFolder,
  IconGithub,
  IconMessage,
  IconPencil,
  IconRefresh,
  IconSearch,
  IconShieldCheck,
  IconTerminal,
} from "../icons";
import { t, tk, tx, type TKey } from "../../i18n";

type Tab = "installed" | "install" | "create";

const SOURCE_LABEL: Record<SkillSource, TKey> = {
  builtin: tk("Bawaan Raffia"),
  user: tk("Buatan sendiri"),
  github: tk("GitHub"),
  local: tk("Lokal"),
};

const SOURCE_ICON: Record<SkillSource, typeof IconGithub> = {
  builtin: IconShieldCheck,
  user: IconPencil,
  github: IconGithub,
  local: IconFolder,
};

const EXAMPLES = [
  "anthropics/skills",
  "https://github.com/anthropics/skills/tree/main/skills/frontend-design",
  "vercel-labs/agent-skills",
  "heilcheng/awesome-agent-skills",
];

const CHAT_PROMPT = tk("Pilihkan skill yang cocok untuk projek ini dari heilcheng/awesome-agent-skills");

function ghUrl(spec?: string): string | null {
  if (!spec) return null;
  const [p, ref] = spec.split("#");
  const segs = p.split("/");
  if (segs.length < 2) return null;
  return `https://github.com/${segs[0]}/${segs[1]}${segs.length > 2 ? `/tree/${ref ?? "HEAD"}/${segs.slice(2).join("/")}` : ""}`;
}

function bytes(n?: number) {
  if (n === undefined) return "";
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export default function SkillsPane() {
  const [tab, setTab] = useState<Tab>("installed");
  const [skills, setSkills] = useState<InstalledSkill[] | null>(null);
  const [externalSkills, setExternalSkills] = useState<DiscoveredExternalSkill[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = useCallback(async () => {
    try {
      const [list, ext] = await Promise.all([listSkills(), getExternalDiscovery().catch(() => ({ skills: [], mcpServers: [] }))]);
      setSkills(list);
      setExternalSkills(ext.skills);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
      setSkills([]);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const setBusyFor = (id: string, label: string | null) =>
    setBusy((prev) => {
      const next = { ...prev };
      if (label) next[id] = label;
      else delete next[id];
      return next;
    });

  const act = async (id: string, label: string, fn: () => Promise<string | void>) => {
    setBusyFor(id, label);
    setNotice(null);
    try {
      const text = await fn();
      if (text) setNotice({ ok: true, text });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
    setBusyFor(id, null);
    await reload();
  };

  const userCount = skills?.filter((s) => s.source !== "builtin").length ?? 0;

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>Skills</h2>
        <p>
          {tx(
            "Skill adalah instruksi siap pakai ({file}) yang dibaca agent saat tugasnya cocok, misalnya cara mendesain landing page atau mengolah PDF. Agent hanya melihat nama dan deskripsinya, lalu memuat isi lengkapnya bila perlu. Format sama dengan Claude Code, Codex, dan Hermes.",
            { file: <span className="mono-xs">SKILL.md</span> }
          )}{" "}
          <a href="https://agentskills.io" target="_blank" rel="noreferrer" className="inline-link">
            agentskills.io <IconExternal size={12} />
          </a>
        </p>
      </header>

      <div className="seg pane-seg">
        <button type="button" className={`seg-btn ${tab === "installed" ? "active" : ""}`} onClick={() => setTab("installed")}>
          {t("Terpasang")}
          {skills ? ` (${skills.length})` : ""}
        </button>
        <button type="button" className={`seg-btn ${tab === "install" ? "active" : ""}`} onClick={() => setTab("install")}>
          {t("Pasang")}
        </button>
        <button type="button" className={`seg-btn ${tab === "create" ? "active" : ""}`} onClick={() => setTab("create")}>
          {t("Buat skill")}
        </button>
      </div>

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}

      {externalSkills.length > 0 && (
        <div className="pane-card" style={{ marginBottom: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            {t("Terdeteksi dari Claude Code / Cursor ({n})", { n: externalSkills.length })}
          </div>
          <div className="faint-text" style={{ fontSize: 12 }}>
            {t("Raffia mengenali skill di folder proyek otomatis; klik Pakai di Raffia untuk menyalinnya ke semua workspace.")}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {externalSkills.slice(0, 8).map((es) => (
              <div key={es.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 12.5 }}>{es.name}</strong>{" "}
                  <span className="mono-xs faint-text">
                    ({es.origin} · {es.scope})
                  </span>
                  <div className="faint-text" style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {es.description}
                  </div>
                </div>
                {es.alreadyInstalled ? (
                  <span className="mono-xs faint-text">{t("Sudah ada")}</span>
                ) : (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={Boolean(busy[es.id])}
                    onClick={() =>
                      act(es.id, t("Mengimpor…"), async () => {
                        const r = await importExternalSkill(es.id);
                        return t("{id} diimpor ke Raffia.", { id: r.importedId });
                      })
                    }
                  >
                    {busy[es.id] || t("Pakai di Raffia")}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "installed" ? (
        <InstalledSkills
          skills={skills}
          error={loadError}
          busy={busy}
          showChatTip={userCount === 0}
          onInstall={() => setTab("install")}
          onToggle={(s) =>
            act(s.id, s.enabled ? t("Menonaktifkan…") : t("Mengaktifkan…"), async () => {
              await updateSkill(s.id, { enabled: !s.enabled });
            })
          }
          onRefresh={(s) =>
            act(s.id, s.source === "github" ? t("Memperbarui…") : t("Menyalin ulang…"), async () => {
              const r = await refreshSkill(s.id);
              return r.sourceRef ? t("{id} diperbarui ke {ref}.", { id: r.id, ref: r.sourceRef }) : t("{id} diperbarui.", { id: r.id });
            })
          }
          onRemove={(s) =>
            act(s.id, t("Mencopot…"), async () => {
              await uninstallSkill(s.id);
              return t("{id} dicopot.", { id: s.id });
            })
          }
          onSave={(s, content) =>
            act(s.id, t("Menyimpan…"), async () => {
              await updateSkill(s.id, { content });
              return t("{id} disimpan.", { id: s.id });
            })
          }
        />
      ) : tab === "install" ? (
        <InstallSkills
          installedIds={new Set(skills?.map((s) => s.id) ?? [])}
          onInstalled={async (text) => {
            setNotice({ ok: true, text });
            await reload();
            setTab("installed");
          }}
        />
      ) : (
        <CreateSkill
          onCreated={async (s) => {
            setNotice({ ok: true, text: t("{id} dibuat dan aktif.", { id: s.id }) });
            await reload();
            setTab("installed");
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function ChatTip() {
  const [copied, setCopied] = useState(false);
  return (
    <div className="skill-tip">
      <IconMessage size={16} />
      <div>
        <div className="skill-tip-title">{t("Biar agent yang memilihkan")}</div>
        <div className="skill-tip-sub">
          {t("Minta di chat, misalnya:")}{" "}
          <button
            type="button"
            className="example-chip mono-xs"
            title={t("Salin")}
            onClick={() => {
              navigator.clipboard?.writeText(t(CHAT_PROMPT)).catch(() => undefined);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? t("Disalin ✓") : `“${t(CHAT_PROMPT)}”`}
          </button>
          {t(". Agent membaca projekmu, membandingkan SKILL.md kandidat, mengusulkan 3–5 skill, lalu memasangnya setelah kamu setujui. Skill juga bisa dinyalakan/dimatikan lewat chat. Di mode Full access tanpa kartu izin.")}
        </div>
      </div>
    </div>
  );
}

function SkillSourceLine({ s }: { s: InstalledSkill }) {
  const Icon = SOURCE_ICON[s.source];
  const url = s.source === "github" ? ghUrl(s.sourceSpec) : null;
  return (
    <div className={`plugin-source src-${s.source === "user" ? "local" : s.source}`}>
      <span className="source-chip">
        <Icon size={11} /> {t(SOURCE_LABEL[s.source])}
      </span>
      {url ? (
        <a className="mono-xs source-spec" href={url} target="_blank" rel="noreferrer" title={s.sourceSpec}>
          {s.sourceSpec}
        </a>
      ) : (
        s.sourceSpec && (
          <span className="mono-xs source-spec" title={s.sourceSpec}>
            {s.sourceSpec}
          </span>
        )
      )}
      {s.sourceRef && <span className="mono-xs source-ref">@{s.sourceRef}</span>}
    </div>
  );
}

function FileChips({ files }: { files: { path: string; size?: number; script?: boolean }[] }) {
  const extra = files.filter((f) => f.path !== "SKILL.md");
  if (!extra.length) return null;
  const scripts = extra.filter((f) => f.script);
  return (
    <div className="skill-files">
      <span className="skill-files-count">
        <IconFile size={12} /> {t("{n} file pendukung", { n: extra.length })}
      </span>
      {scripts.length > 0 && (
        <span className="skill-files-count script" title={scripts.map((f) => f.path).join("\n")}>
          <IconTerminal size={12} /> {t("{n} script · jalan lewat shell sesuai mode akses", { n: scripts.length })}
        </span>
      )}
    </div>
  );
}

interface InstalledProps {
  skills: InstalledSkill[] | null;
  error: string | null;
  busy: Record<string, string>;
  showChatTip: boolean;
  onInstall: () => void;
  onToggle: (s: InstalledSkill) => void;
  onRefresh: (s: InstalledSkill) => void;
  onRemove: (s: InstalledSkill) => void;
  onSave: (s: InstalledSkill, content: string) => void;
}

function InstalledSkills({ skills, error, busy, showChatTip, onInstall, onToggle, onRefresh, onRemove, onSave }: InstalledProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const toggleOpen = async (s: InstalledSkill) => {
    setDraft(null);
    if (open === s.id) {
      setOpen(null);
      return;
    }
    setOpen(s.id);
    setDetail(null);
    try {
      setDetail(await getSkill(s.id));
    } catch {
      setDetail(null);
    }
  };

  if (skills === null) {
    return (
      <div className="pane-empty">
        <span className="spinner" /> {t("Memuat skill…")}
      </div>
    );
  }
  if (error) return <div className="pane-notice err">{error}</div>;

  const q = filter.trim().toLowerCase();
  const shown = q ? skills.filter((s) => `${s.id} ${s.description}`.toLowerCase().includes(q)) : skills;

  return (
    <>
      {showChatTip && <ChatTip />}
      {skills.length > 6 && (
        <div className="model-search boxed">
          <IconSearch size={14} />
          <input placeholder={t("Saring skill…")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      )}
      <div className="plugin-list">
        {shown.map((s) => {
          const isBusy = busy[s.id];
          const state = s.active ? "active" : s.enabled ? "pending" : "disabled";
          const editable = s.source === "user" || s.source === "local";
          return (
            <div key={s.id} className={`plugin-card skill-card state-${state}`}>
              <div className="plugin-top">
                <div className="plugin-title">
                  <IconBook size={15} className="title-icon" />
                  <span className="plugin-name">{s.name}</span>
                  <span className="mono-xs plugin-version">{s.namespace}/</span>
                  <span className={`state-chip ${state}`}>
                    {s.active ? t("Aktif") : s.enabled ? t("Butuh tool: {tools}", { tools: s.missingTools.join(", ") }) : t("Nonaktif")}
                  </span>
                </div>
                <label className={`switch ${isBusy ? "busy" : ""}`} title={s.enabled ? t("Nonaktifkan") : t("Aktifkan")}>
                  <input type="checkbox" checked={s.enabled} disabled={Boolean(isBusy)} onChange={() => onToggle(s)} aria-label={t("Aktifkan {name}", { name: s.id })} />
                  <span className="switch-track" />
                </label>
              </div>
              <SkillSourceLine s={s} />
              {s.description && <div className="plugin-desc">{s.description}</div>}
              <FileChips files={s.files} />

              {open === s.id && (
                <div className="skill-viewer">
                  {!detail ? (
                    <div className="pane-empty">
                      <span className="spinner" /> {t("Memuat SKILL.md…")}
                    </div>
                  ) : draft !== null ? (
                    <>
                      <textarea
                        className="field mono-input skill-editor"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        rows={Math.min(22, Math.max(8, draft.split("\n").length + 1))}
                        spellCheck={false}
                      />
                      <div className="set-row end">
                        <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>
                          {t("Batal")}
                        </button>
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => {
                            onSave(s, draft);
                            setOpen(null);
                            setDraft(null);
                          }}
                        >
                          {t("Simpan")}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <pre className="skill-md">{detail.content}</pre>
                      {detail.files.length > 1 && (
                        <ul className="skill-file-list">
                          {detail.files
                            .filter((f) => f.path !== "SKILL.md")
                            .map((f) => (
                              <li key={f.path} className={f.script ? "script" : ""}>
                                <span className="mono-xs">{f.path}</span>
                                <span className="mono-xs faint">{bytes(f.size)}</span>
                              </li>
                            ))}
                        </ul>
                      )}
                      {s.source !== "builtin" && <div className="mono-xs faint skill-dir">{detail.dir}</div>}
                    </>
                  )}
                </div>
              )}

              <div className="plugin-actions">
                {isBusy ? (
                  <span className="busy-label">
                    <span className="spinner" /> {isBusy}
                  </span>
                ) : confirmRemove === s.id ? (
                  <>
                    <span className="confirm-text">{t("Copot skill ini?")}</span>
                    <button type="button" className="pill-btn" onClick={() => setConfirmRemove(null)}>
                      {t("Batal")}
                    </button>
                    <button
                      type="button"
                      className="pill-btn danger-solid"
                      onClick={() => {
                        setConfirmRemove(null);
                        onRemove(s);
                      }}
                    >
                      {t("Copot")}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="pill-btn" onClick={() => toggleOpen(s)}>
                      {open === s.id ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />} SKILL.md
                    </button>
                    {editable && open === s.id && detail && draft === null && (
                      <button type="button" className="pill-btn" onClick={() => setDraft(detail.content)}>
                        <IconPencil size={12} /> Edit
                      </button>
                    )}
                    {(s.source === "github" || s.source === "local") && s.sourceSpec && (
                      <button
                        type="button"
                        className="pill-btn"
                        onClick={() => onRefresh(s)}
                        title={s.source === "github" ? t("Ambil versi terbaru dari GitHub") : t("Salin ulang dari folder sumber")}
                      >
                        <IconRefresh size={12} /> {t("Perbarui")}
                      </button>
                    )}
                    {s.source !== "builtin" && (
                      <button type="button" className="text-btn danger" onClick={() => setConfirmRemove(s.id)}>
                        {t("Copot")}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
        {shown.length === 0 && <div className="pane-empty">{t("Tidak ada skill yang cocok.")}</div>}
      </div>
      {skills.every((s) => s.source === "builtin") && (
        <div className="pane-empty">
          {t("Belum ada skill tambahan.")}{" "}
          <button type="button" className="text-btn accent" onClick={onInstall}>
            {t("Pasang dari GitHub")}
          </button>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

function InstallSkills({ installedIds, onInstalled }: { installedIds: Set<string>; onInstalled: (text: string) => void }) {
  const [spec, setSpec] = useState("");
  const [loading, setLoading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [history, setHistory] = useState<string[]>([]);

  const runPreview = async (raw: string, fromCatalog = false) => {
    const s = raw.trim();
    if (!s) return;
    setSpec(s);
    setLoading(true);
    setError(null);
    setExpanded(null);
    setFilter("");
    try {
      const p = await previewSkills(s);
      if (fromCatalog && preview) setHistory((h) => [...h, preview.spec]);
      else if (!fromCatalog) setHistory([]);
      setPreview(p);
      const fresh = p.candidates.filter((c) => !c.installed && !installedIds.has(c.id));
      setPicked(new Set(p.candidates.length === 1 || fresh.length <= 3 ? fresh.map((c) => c.path) : []));
    } catch (e) {
      setError((e as Error).message);
      setPreview(null);
    }
    setLoading(false);
  };

  const q = filter.trim().toLowerCase();
  const candidates = useMemo(
    () => (preview?.candidates ?? []).filter((c) => !q || `${c.name} ${c.path} ${c.description}`.toLowerCase().includes(q)),
    [preview, q]
  );
  const catalog = useMemo(
    () => (preview?.catalog ?? []).filter((c) => !q || `${c.title} ${c.url} ${c.description}`.toLowerCase().includes(q)),
    [preview, q]
  );
  const pickedScripts = (preview?.candidates ?? [])
    .filter((c) => picked.has(c.path))
    .reduce((n, c) => n + c.files.filter((f) => f.script).length, 0);

  const install = async () => {
    if (!preview || picked.size === 0) return;
    setInstalling(true);
    setError(null);
    try {
      const r = await installSkills(preview.spec, [...picked]);
      const skipped = r.skipped.length ? t(" · dilewati: {list}", { list: r.skipped.map((s) => `${s.path || "root"} (${s.reason})`).join(", ") }) : "";
      onInstalled(t("{n} skill terpasang: {list}", { n: r.installed.length, list: r.installed.map((s) => s.id).join(", ") }) + skipped);
    } catch (e) {
      setError((e as Error).message);
    }
    setInstalling(false);
  };

  return (
    <div className="custom-install">
      <form
        className="pane-card"
        onSubmit={(e) => {
          e.preventDefault();
          runPreview(spec);
        }}
      >
        <div className="pane-card-title">{t("Pasang dari GitHub atau folder")}</div>
        <div className="pane-card-sub">
          {tx("URL GitHub, {a}, {b}, atau path folder di mesin agent. Raffia menampilkan pratinjau SKILL.md dan script-nya dulu sebelum dipasang.", {
            a: <span className="mono-xs">owner/repo</span>,
            b: <span className="mono-xs">owner/repo/path</span>,
          })}
        </div>
        <div className="field-with-btn">
          <input
            className="field mono-input"
            value={spec}
            onChange={(e) => setSpec(e.target.value)}
            placeholder={t("https://github.com/owner/repo/tree/main/skills/nama")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          <button type="submit" className="btn-primary" disabled={!spec.trim() || loading}>
            {loading ? (
              <>
                <span className="spinner" /> {t("Membaca…")}
              </>
            ) : (
              t("Pratinjau")
            )}
          </button>
        </div>
        <div className="example-row">
          <span className="example-label">{t("Contoh:")}</span>
          {EXAMPLES.map((ex) => (
            <button key={ex} type="button" className="example-chip mono-xs" onClick={() => runPreview(ex)}>
              {ex.replace("https://github.com/", "")}
            </button>
          ))}
        </div>
      </form>

      {error && <div className="pane-notice err">{error}</div>}

      {preview && (
        <div className="skill-preview">
          <div className="skill-preview-head">
            {history.length > 0 && (
              <button
                type="button"
                className="pill-btn"
                onClick={() => {
                  const prev = history[history.length - 1];
                  setHistory((h) => h.slice(0, -1));
                  void previewSkills(prev).then((p) => {
                    setPreview(p);
                    setSpec(prev);
                    setPicked(new Set());
                  });
                }}
              >
                {t("← Kembali")}
              </button>
            )}
            <span className="source-chip">
              {preview.source === "github" ? <IconGithub size={11} /> : <IconFolder size={11} />}{" "}
              {preview.source === "github" ? "GitHub" : t("Lokal")}
            </span>
            <span className="mono-xs source-spec">{preview.spec}</span>
            {preview.sourceRef && <span className="mono-xs source-ref">@{preview.sourceRef}</span>}
            <span className="skill-preview-count">
              {preview.candidates.length
                ? t("{n} skill", { n: preview.candidates.length })
                : t("Katalog · {n} link", { n: preview.catalog?.length ?? 0 })}
            </span>
          </div>

          {(preview.candidates.length > 6 || (preview.catalog?.length ?? 0) > 6) && (
            <div className="model-search boxed">
              <IconSearch size={14} />
              <input placeholder={t("Saring: react, seo, pdf…")} value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
          )}

          {preview.candidates.length > 0 ? (
            <>
              <div className="skill-cand-list">
                {candidates.map((c) => (
                  <CandidateRow
                    key={c.path || "(root)"}
                    c={c}
                    installed={c.installed || installedIds.has(c.id)}
                    checked={picked.has(c.path)}
                    expanded={expanded === c.path}
                    onToggle={() =>
                      setPicked((prev) => {
                        const next = new Set(prev);
                        if (next.has(c.path)) next.delete(c.path);
                        else next.add(c.path);
                        return next;
                      })
                    }
                    onExpand={() => setExpanded(expanded === c.path ? null : c.path)}
                  />
                ))}
              </div>
              <div className="skill-install-bar">
                <span className="faint-text">
                  {t("{n} dipilih", { n: picked.size })}
                  {pickedScripts > 0 && t(" · {n} script (tidak dijalankan saat pasang)", { n: pickedScripts })}
                </span>
                <button type="button" className="btn-primary" disabled={picked.size === 0 || installing} onClick={install}>
                  {installing ? (
                    <>
                      <span className="spinner" /> {t("Memasang…")}
                    </>
                  ) : (
                    picked.size ? t("Pasang {n} skill", { n: picked.size }) : t("Pasang skill")
                  )}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="pane-notice warn">
                {t("Repo ini tidak berisi SKILL.md — ini daftar/katalog. Pilih link untuk melihat skill aslinya.")}
              </div>
              <div className="skill-catalog">
                {catalog.slice(0, 150).map((l) => (
                  <div key={l.url} className="skill-catalog-row">
                    <div className="skill-catalog-text">
                      <div className="skill-catalog-title">{l.title}</div>
                      {l.description && <div className="plugin-desc">{l.description}</div>}
                      <a className="mono-xs source-spec" href={l.url} target="_blank" rel="noreferrer">
                        {l.url.replace("https://github.com/", "")}
                      </a>
                    </div>
                    <button type="button" className="pill-btn" disabled={loading} onClick={() => runPreview(l.url, true)}>
                      {t("Pratinjau")}
                    </button>
                  </div>
                ))}
                {catalog.length > 150 && <div className="pane-empty">{t("+{n} lagi — persempit saringan.", { n: catalog.length - 150 })}</div>}
                {catalog.length === 0 && <div className="pane-empty">{t("Tidak ada link yang cocok.")}</div>}
              </div>
            </>
          )}
        </div>
      )}

      {!preview && <ChatTip />}
    </div>
  );
}

function CandidateRow({
  c,
  installed,
  checked,
  expanded,
  onToggle,
  onExpand,
}: {
  c: SkillCandidate;
  installed: boolean;
  checked: boolean;
  expanded: boolean;
  onToggle: () => void;
  onExpand: () => void;
}) {
  return (
    <div className={`skill-cand ${checked ? "checked" : ""}`}>
      <div className="skill-cand-top">
        <label className="skill-check">
          <input type="checkbox" checked={checked} onChange={onToggle} />
          <span className="plugin-name">{c.name}</span>
        </label>
        <span className="mono-xs faint">{c.path || "(root)"}</span>
        {installed && <span className="state-chip active">{t("Terpasang · akan diperbarui")}</span>}
      </div>
      <div className="plugin-desc">{c.description || "—"}</div>
      <FileChips files={c.files} />
      {c.warnings.filter((w) => !/script/.test(w)).map((w) => (
        <div key={w} className="plugin-hint">
          {w}
        </div>
      ))}
      <div className="plugin-actions">
        <button type="button" className="pill-btn" onClick={onExpand} disabled={!c.content}>
          {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />} {c.content ? t("Lihat SKILL.md") : t("SKILL.md (pratinjau link ini)")}
        </button>
        {c.files.some((f) => f.script) && (
          <span className="mono-xs faint" title={c.files.filter((f) => f.script).map((f) => f.path).join("\n")}>
            {c.files
              .filter((f) => f.script)
              .slice(0, 3)
              .map((f) => f.path)
              .join(", ")}
            {c.files.filter((f) => f.script).length > 3 ? ", …" : ""}
          </span>
        )}
      </div>
      {expanded && c.content && <pre className="skill-md">{c.content}</pre>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function CreateSkill({ onCreated }: { onCreated: (s: InstalledSkill) => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState(() => t("# Langkah\n\n1. \n2. \n\n# Aturan\n\n- "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return (
    <form
      className="pane-card skill-create"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        setError(null);
        try {
          onCreated(await createSkill({ name, description, body }));
        } catch (err) {
          setError((err as Error).message);
        }
        setSaving(false);
      }}
    >
      <div className="pane-card-title">{t("Tulis skill sendiri")}</div>
      <div className="pane-card-sub">
        {tx("Simpan cara kerjamu sebagai playbook. Deskripsi menentukan kapan agent memakainya, jadi tulis {when} skill ini harus dipakai.", {
          when: <em>{t("kapan")}</em>,
        })}
      </div>
      <label className="set-label">
        {t("Nama")}
        <input className="field mono-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="review-pr" />
        {slug && <span className="mono-xs faint">id: user/{slug}</span>}
      </label>
      <label className="set-label">
        {t("Deskripsi (kapan dipakai)")}
        <input
          className="field"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("Pakai saat pengguna minta review pull request atau diff kode.")}
        />
      </label>
      <label className="set-label">
        {t("Instruksi (Markdown)")}
        <textarea className="field mono-input skill-editor" rows={12} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
      </label>
      {error && <div className="form-error">{error}</div>}
      <div className="set-row end">
        <button type="submit" className="btn-primary" disabled={saving || !slug || !description.trim()}>
          {saving ? (
            <>
              <span className="spinner" /> {t("Menyimpan…")}
            </>
          ) : (
            t("Simpan skill")
          )}
        </button>
      </div>
    </form>
  );
}
