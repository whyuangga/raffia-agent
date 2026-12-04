import { useCallback, useEffect, useMemo, useState } from "react";
import type { AccessMode, ChangedFile, ToolActivity, WorkspaceEntry, WorkspaceFileContent } from "@raffia/shared";
import { ACCESS_MODE_INFO } from "./AccessMode";
import { listChangedFiles, listWorkspaceTree, readWorkspaceFile } from "../api";
import { formatBytes, formatDuration, shortModelName } from "../format";
import {
  IconBot,
  IconChevronLeft,
  IconChevronRight,
  IconEye,
  IconEyeOff,
  IconFile,
  IconList,
  IconPanelRight,
  IconRefresh,
  IconSearch,
  IconTerminal,
  IconTree,
} from "./icons";
import { t, tk, type TKey } from "../i18n";

type Tab = "files" | "agents" | "shells";

interface Props {
  workspaceName: string;
  refreshToken: number;
  shells: ToolActivity[];
  streaming: boolean;
  model: string;
  accessMode: AccessMode;
  onClose: () => void;
  /** Playing the exit animation */
  closing?: boolean;
}

export default function RightPanel(props: Props) {
  const [tab, setTab] = useState<Tab>("files");

  return (
    <aside className={`rpanel ${props.closing ? "closing" : ""}`} aria-hidden={props.closing || undefined}>
      <div className="rp-tabs">
        <button type="button" className={`rp-tab ${tab === "files" ? "active" : ""}`} onClick={() => setTab("files")}>
          <IconFile size={15} />
          <span>{t("File")}</span>
        </button>
        <button type="button" className={`rp-tab ${tab === "agents" ? "active" : ""}`} onClick={() => setTab("agents")}>
          <IconBot size={15} />
          <span>{t("Agent")}</span>
          <span className="rp-badge">1</span>
        </button>
        <button type="button" className={`rp-tab ${tab === "shells" ? "active" : ""}`} onClick={() => setTab("shells")}>
          <IconTerminal size={15} />
          <span>{t("Shell")}</span>
          {props.shells.length > 0 && <span className="rp-badge">{props.shells.length}</span>}
        </button>
        <button
          type="button"
          className="ghost-icon rp-close"
          onClick={props.onClose}
          title={t("Tutup panel")}
          aria-label={t("Tutup panel")}
        >
          <IconPanelRight size={18} />
        </button>
      </div>

      {tab === "files" && <FilesTab workspaceName={props.workspaceName} refreshToken={props.refreshToken} />}
      {tab === "agents" && (
        <AgentsTab streaming={props.streaming} model={props.model} accessMode={props.accessMode} shells={props.shells} />
      )}
      {tab === "shells" && <ShellsTab shells={props.shells} />}
    </aside>
  );
}

// ---------------------------------------------------------------- Files

function FilesTab({ workspaceName, refreshToken }: { workspaceName: string; refreshToken: number }) {
  const [mode, setMode] = useState<"changed" | "all">("all");
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [children, setChildren] = useState<Record<string, WorkspaceEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [changed, setChanged] = useState<ChangedFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<WorkspaceFileContent | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const loadDir = useCallback(async (dir: string) => {
    try {
      const entries = await listWorkspaceTree(dir);
      setChildren((prev) => ({ ...prev, [dir]: entries }));
      setError(null);
    } catch (e: unknown) {
      setError((e as Error)?.message ?? t("Gagal memuat file"));
    }
  }, []);

  const reload = useCallback(async () => {
    const dirs = ["", ...Array.from(expanded)];
    await Promise.all(dirs.map((d) => loadDir(d)));
    try {
      setChanged(await listChangedFiles());
    } catch {
      setChanged([]);
    }
  }, [expanded, loadDir]);

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const toggleDir = (dir: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) {
        next.delete(dir);
      } else {
        next.add(dir);
        if (!children[dir]) loadDir(dir);
      }
      return next;
    });
  };

  const openFile = async (filePath: string) => {
    setPreviewError(null);
    try {
      setPreview(await readWorkspaceFile(filePath));
    } catch (e: unknown) {
      setPreview(null);
      setPreviewError(`${filePath}: ${(e as Error)?.message ?? t("gagal dibuka")}`);
    }
  };

  // Flatten visible tree rows
  const rows = useMemo(() => {
    const out: { entry: WorkspaceEntry; depth: number }[] = [];
    const q = query.trim().toLowerCase();
    const walk = (dir: string, depth: number) => {
      for (const entry of children[dir] ?? []) {
        if (!showHidden && entry.name.startsWith(".")) continue;
        const matches = !q || entry.name.toLowerCase().includes(q);
        if (matches || entry.type === "dir") {
          if (matches) out.push({ entry, depth });
          if (entry.type === "dir" && (expanded.has(entry.path) || (q && children[entry.path]))) {
            walk(entry.path, matches ? depth + 1 : depth);
          }
        }
      }
    };
    walk("", 0);
    return out;
  }, [children, expanded, showHidden, query]);

  const changedRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return changed.filter((c) => !q || c.path.toLowerCase().includes(q));
  }, [changed, query]);

  if (preview || previewError) {
    return (
      <div className="rp-body">
        <div className="rp-preview-head">
          <button
            type="button"
            className="ghost-icon"
            onClick={() => {
              setPreview(null);
              setPreviewError(null);
            }}
            aria-label={t("Kembali")}
          >
            <IconChevronLeft size={16} />
          </button>
          <span className="mono-sm rp-preview-path">{preview?.path ?? "Error"}</span>
        </div>
        {previewError ? (
          <div className="rp-note">{previewError}</div>
        ) : preview?.binary ? (
          <div className="rp-note">{t("File biner — tidak bisa ditampilkan.")}</div>
        ) : (
          <pre className="rp-preview">
            {preview?.content}
            {preview?.truncated ? t("\n… (dipotong)") : ""}
          </pre>
        )}
      </div>
    );
  }

  return (
    <div className="rp-body">
      <div className="rp-folder-head">
        <span className="rp-folder-title">{t("Folder kerja")}</span>
        <span className="mono-xs rp-folder-name">{workspaceName}</span>
        <button
          type="button"
          className="ghost-icon rp-eye"
          onClick={() => setShowHidden((v) => !v)}
          title={showHidden ? t("Sembunyikan dotfiles") : t("Tampilkan dotfiles")}
        >
          {showHidden ? <IconEyeOff size={16} /> : <IconEye size={16} />}
        </button>
      </div>

      <div className="rp-seg">
        <button type="button" className={`rp-seg-btn ${mode === "changed" ? "active" : ""}`} onClick={() => setMode("changed")}>
          <IconList size={14} />
          <span>{t("Berubah")}</span>
          {changed.length > 0 && <span className="rp-count">{changed.length}</span>}
        </button>
        <button type="button" className={`rp-seg-btn ${mode === "all" ? "active" : ""}`} onClick={() => setMode("all")}>
          <IconTree size={14} />
          <span>{t("Semua")}</span>
        </button>
      </div>

      <div className="rp-search-row">
        <label className="rp-search">
          <IconSearch size={14} />
          <input type="text" value={query} placeholder={t("Cari")} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button type="button" className="ghost-icon" onClick={reload} title={t("Muat ulang")} aria-label={t("Muat ulang")}>
          <IconRefresh size={15} />
        </button>
      </div>

      <div className="rp-tree">
        {error && <div className="rp-note">{error}</div>}
        {mode === "all" &&
          rows.map(({ entry, depth }) =>
            entry.type === "dir" ? (
              <button
                key={entry.path}
                type="button"
                className="tree-row"
                style={{ paddingLeft: 10 + depth * 14 }}
                onClick={() => toggleDir(entry.path)}
              >
                <IconChevronRight size={13} className={`tree-caret ${expanded.has(entry.path) ? "down" : ""}`} />
                <span className="tree-name">{entry.name}/</span>
              </button>
            ) : (
              <button
                key={entry.path}
                type="button"
                className="tree-row"
                style={{ paddingLeft: 10 + depth * 14 }}
                onClick={() => openFile(entry.path)}
              >
                <IconFile size={13} className="tree-file-icon" />
                <span className="tree-name">{entry.name}</span>
                <span className="tree-size">{formatBytes(entry.size)}</span>
              </button>
            )
          )}
        {mode === "all" && !error && rows.length === 0 && (
          <div className="rp-note">{query ? t("Tidak ada yang cocok") : t("Folder kosong")}</div>
        )}

        {mode === "changed" &&
          (changedRows.length === 0 ? (
            <div className="rp-note">{t("Tidak ada perubahan (git status bersih).")}</div>
          ) : (
            changedRows.map((c) => (
              <button key={c.path} type="button" className="tree-row" onClick={() => openFile(c.path)}>
                <span className={`git-badge s-${c.status.replace("?", "u").charAt(0).toLowerCase()}`}>
                  {c.status === "??" ? "U" : c.status.charAt(0)}
                </span>
                <span className="tree-name">{c.path}</span>
              </button>
            ))
          ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Agents

const SHELL_SCOPE: Record<AccessMode, TKey> = {
  "read-only": tk("shell: perintah baca saja"),
  "workspace-write": tk("shell: tulis di dalam workspace"),
  "danger-full-access": tk("shell: tanpa batas folder"),
};

const EDIT_SCOPE: Record<AccessMode, TKey> = {
  "read-only": tk("edit file: setiap perubahan minta izin"),
  "workspace-write": tk("edit file: di dalam workspace"),
  "danger-full-access": tk("edit file: tanpa batas folder"),
};

const TOOLS: { id: string; label: string; limited?: (m: AccessMode) => boolean; scope?: Record<AccessMode, TKey> }[] = [
  { id: "shell", label: "shell", limited: (m) => m !== "danger-full-access" },
  { id: "edit_file", label: "edit_file", limited: (m) => m !== "danger-full-access", scope: EDIT_SCOPE },
  { id: "write_file", label: "write_file", limited: (m) => m !== "danger-full-access", scope: EDIT_SCOPE },
  { id: "read_file", label: "read_file" },
  { id: "search_files", label: "search_files" },
  { id: "web_search", label: "web_search" },
  { id: "web_fetch", label: "web_fetch" },
  { id: "browser", label: "browser" },
  { id: "use_skill", label: "skills" },
  { id: "install_plugin", label: "plugins" },
];

function AgentsTab({
  streaming,
  model,
  accessMode,
  shells,
}: {
  streaming: boolean;
  model: string;
  accessMode: AccessMode;
  shells: ToolActivity[];
}) {
  return (
    <div className="rp-body">
      <div className="agent-card">
        <div className="agent-head">
          <span aria-hidden="true" className="raffia-logo agent-logo" />
          <div className="agent-meta">
            <div className="agent-name">Raffia</div>
            <div className="agent-sub mono-xs">{model ? shortModelName(model) : t("model belum dipilih")}</div>
          </div>
          <span className={`agent-status ${streaming ? "busy" : ""}`}>
            <i />
            {streaming ? "Working" : "Idle"}
          </span>
        </div>
        <div className="agent-section-label">Tools</div>
        <div className="agent-tools">
          {TOOLS.map((tool) => {
            const limited = tool.limited?.(accessMode) ?? false;
            return (
              <span
                key={tool.id}
                className={`tool-chip ${limited ? "limited" : ""}`}
                title={limited ? t("{scope} — selebihnya minta izin", { scope: t((tool.scope ?? SHELL_SCOPE)[accessMode]) }) : t("Aktif")}
              >
                {tool.label}
              </span>
            );
          })}
        </div>
        <div className="agent-foot">
          {t("{n} perintah shell di sesi ini · mode {mode} ({scope})", { n: shells.length, mode: ACCESS_MODE_INFO[accessMode].label, scope: t(SHELL_SCOPE[accessMode]) })}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Shells

function ShellsTab({ shells }: { shells: ToolActivity[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (shells.length === 0) {
    return (
      <div className="rp-body">
        <div className="rp-note">{t("Belum ada perintah shell di sesi ini.")}</div>
      </div>
    );
  }
  return (
    <div className="rp-body">
      <div className="rp-tree">
        {shells.map((s, idx) => (
          <div key={idx} className="shell-item">
            <button type="button" className="tree-row" onClick={() => setOpen(open === idx ? null : idx)}>
              <IconTerminal size={13} className="tree-file-icon" />
              <span className="tree-name">{String(s.args?.command ?? "")}</span>
              <span className="tree-size">
                {s.status === "running" ? <span className="spinner" /> : formatDuration(s.durationMs)}
              </span>
            </button>
            {open === idx && s.output && <pre className="rp-preview small">{s.output.slice(0, 4000)}</pre>}
          </div>
        ))}
      </div>
    </div>
  );
}
