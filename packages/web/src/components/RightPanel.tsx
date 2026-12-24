import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AccessMode, ChangedFile, PluginPanelInfo, ToolActivity, WorkspaceEntry } from "@raffia/shared";
import type { BrowserView } from "../App";
import { ACCESS_MODE_INFO } from "./AccessMode";
import ChunkError from "./ChunkError";
import { loadChunk } from "../lazyChunk";
import { listChangedFiles, listPluginPanels, listWorkspaceTree } from "../api";
import { PATH_DRAG_TYPE, mentionToken } from "../commands";
import { formatBytes, formatDuration, shortModelName } from "../format";
import {
  IconBot,
  IconChevronRight,
  IconEye,
  IconEyeOff,
  IconFile,
  IconFolderOpen,
  IconList,
  IconPanelRight,
  IconPuzzle,
  IconRefresh,
  IconSearch,
  IconTerminal,
  IconTree,
} from "./icons";
import { t, tk, type TKey } from "../i18n";
import { useBackLayer } from "../back";

// The file viewer (with its preview / raw modes) is only loaded when a file is opened in the panel
const FileViewer = lazy(
  loadChunk(
    () => import("./FileViewer"),
    () => ({ default: () => <ChunkError /> })
  )
);

// Review panel (File → Berubah) and the built-in terminal: loaded when first shown
const ReviewPane = lazy(loadChunk(() => import("./ReviewPane"), () => ({ default: () => <ChunkError /> })));
const TerminalPane = lazy(loadChunk(() => import("./TerminalPane"), () => ({ default: () => <ChunkError /> })));
const PluginPanelView = lazy(loadChunk(() => import("./PluginPanelView"), () => ({ default: () => <ChunkError /> })));

type Tab = "files" | "agents" | "shells" | `plugin:${string}`;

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
  /** Show this file (a result file of the last turn, a chip under a reply); `seq` makes a repeat request count */
  openRequest?: { path: string; seq: number } | null;
  /** Bumped while the agent changes files: the open file reloads */
  fileTick?: number;
  /** Puts a file's / folder's @mention in the chat box (the "@" button; phones can't drag) */
  onMention?: (path: string) => void;
  /** The browser page the agent works on in this chat ("Tonton langsung") */
  browserView?: BrowserView | null;
  /** The agent is still working on this chat (the picture is live) */
  browserLive?: boolean;
  /** Stop the agent */
  onStop?: () => void;
  /** Desktop app: the work folder in the file manager */
  onOpenFolder?: () => void;
  /** The AI opened / used a built-in terminal: show it (`seq` makes a repeat request count) */
  terminalRequest?: { id?: string; seq: number } | null;
  /** Review comments, "ask Raffia": into the chat */
  onSendToChat?: (text: string) => void;
  /** Puts text into the chat box without sending it (terminal output) */
  onPutInChat?: (text: string) => void;
  /** Active conversation id (for worktree-aware file editing, #23) */
  conversationId?: string;
  /** Dedicated AI review pass over uncommitted changes (#7) */
  onAiReview?: () => void;
  /** Called when the user saves an edited file in CodeEditor (#23 / #29) */
  onUserSavedFile?: () => void;
}

export default function RightPanel(props: Props) {
  const [tab, setTab] = useState<Tab>("files");
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [pluginPanels, setPluginPanels] = useState<PluginPanelInfo[]>([]);
  const { openRequest, browserView, browserLive, terminalRequest } = props;
  const [shellView, setShellView] = useState<"terminal" | "agent">("terminal");

  useEffect(() => {
    listPluginPanels()
      .then((list) => setPluginPanels(list))
      .catch(() => setPluginPanels([]));
  }, [props.refreshToken]);

  useEffect(() => {
    if (!terminalRequest) return;
    setTab("shells");
    setShellView("terminal");
  }, [terminalRequest]);

  useEffect(() => {
    if (!openRequest) return;
    setTab("files");
    setOpenPath(openRequest.path);
  }, [openRequest]);

  // The agent starts working in the browser: show the live picture once (unless a file is open)
  const shownFor = useRef<string | null>(null);
  const viewKey = browserView ? `${browserView.conversationId ?? ""}` : null;
  useEffect(() => {
    if (!viewKey || !browserLive || shownFor.current === viewKey) return;
    shownFor.current = viewKey;
    if (!openPath) setTab("agents");
  }, [viewKey, browserLive, openPath]);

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
          {browserView && browserLive && tab !== "agents" ? (
            <span
              className="rp-live"
              title={browserView.tool === "pc" ? t("Agent sedang mengendalikan PC") : t("Agent sedang memakai browser")}
              aria-label={browserView.tool === "pc" ? t("Agent sedang mengendalikan PC") : t("Agent sedang memakai browser")}
            />
          ) : (
            <span className="rp-badge">1</span>
          )}
        </button>
        <button type="button" className={`rp-tab ${tab === "shells" ? "active" : ""}`} onClick={() => setTab("shells")}>
          <IconTerminal size={15} />
          <span>{t("Terminal")}</span>
          {props.shells.length > 0 && <span className="rp-badge">{props.shells.length}</span>}
        </button>
        {pluginPanels.map((pp) => {
          const pTab = `plugin:${pp.id}` as const;
          return (
            <button key={pp.id} type="button" className={`rp-tab ${tab === pTab ? "active" : ""}`} onClick={() => setTab(pTab)}>
              <IconPuzzle size={15} />
              <span>{pp.title}</span>
            </button>
          );
        })}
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

      {tab.startsWith("plugin:") && (() => {
        const activePanel = pluginPanels.find((pp) => `plugin:${pp.id}` === tab);
        return activePanel ? (
          <Suspense fallback={null}>
            <PluginPanelView panel={activePanel} conversationId={props.conversationId} />
          </Suspense>
        ) : null;
      })()}

      {tab === "files" && (
        <FilesTab
          workspaceName={props.workspaceName}
          refreshToken={props.refreshToken}
          fileTick={props.fileTick ?? 0}
          conversationId={props.conversationId}
          aiBusy={props.streaming}
          onMention={props.onMention}
          onOpenFolder={props.onOpenFolder}
          openPath={openPath}
          setOpenPath={setOpenPath}
          onSendToChat={props.onSendToChat}
          onAiReview={props.onAiReview}
          onUserSavedFile={props.onUserSavedFile}
        />
      )}
      {tab === "agents" && (
        <>
          {browserView && <LiveBrowser view={browserView} live={Boolean(browserLive)} onStop={props.onStop} />}
          <AgentsTab streaming={props.streaming} model={props.model} accessMode={props.accessMode} shells={props.shells} />
        </>
      )}
      {tab === "shells" && (
        <div className="rp-body">
          <div className="rp-seg">
            <button type="button" className={`rp-seg-btn ${shellView === "terminal" ? "active" : ""}`} onClick={() => setShellView("terminal")}>
              <IconTerminal size={14} />
              <span>{t("Terminal")}</span>
            </button>
            <button type="button" className={`rp-seg-btn ${shellView === "agent" ? "active" : ""}`} onClick={() => setShellView("agent")}>
              <IconBot size={14} />
              <span>{t("Perintah agent")}</span>
              {props.shells.length > 0 && <span className="rp-count">{props.shells.length}</span>}
            </button>
          </div>
          {shellView === "terminal" ? (
            <Suspense fallback={<div className="rp-body" aria-busy="true" />}>
              <TerminalPane request={terminalRequest} onToChat={props.onPutInChat} />
            </Suspense>
          ) : (
            <ShellsTab shells={props.shells} />
          )}
        </div>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------- Files

function FilesTab({
  workspaceName,
  refreshToken,
  fileTick,
  conversationId,
  aiBusy,
  openPath,
  setOpenPath,
  onMention,
  onOpenFolder: openFolder,
  onSendToChat,
  onAiReview,
  onUserSavedFile,
}: {
  workspaceName: string;
  refreshToken: number;
  fileTick: number;
  conversationId?: string;
  aiBusy?: boolean;
  openPath: string | null;
  setOpenPath: (path: string | null) => void;
  onMention?: (path: string) => void;
  onOpenFolder?: () => void;
  onSendToChat?: (text: string) => void;
  onAiReview?: () => void;
  onUserSavedFile?: () => void;
}) {
  // Back goes from an open file to the file list
  useBackLayer(Boolean(openPath), () => setOpenPath(null));
  const [mode, setMode] = useState<"changed" | "all">("all");
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [children, setChildren] = useState<Record<string, WorkspaceEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [changed, setChanged] = useState<ChangedFile[]>([]);
  const [error, setError] = useState<string | null>(null);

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
      const r = await listChangedFiles();
      setChanged(r.files);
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

  const openFile = (filePath: string) => setOpenPath(filePath);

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


  if (openPath) {
    return (
      <Suspense fallback={<div className="rp-body" aria-busy="true" />}>
        <FileViewer
          path={openPath}
          reloadKey={`${refreshToken}:${fileTick}`}
          conversationId={conversationId}
          aiBusy={aiBusy}
          onBack={() => setOpenPath(null)}
          onMention={onMention}
          onSavedFile={() => {
            void reload();
            onUserSavedFile?.();
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="rp-body">
      <div className="rp-folder-head">
        <span className="rp-folder-title">{t("Folder kerja")}</span>
        <span className="mono-xs rp-folder-name">{workspaceName}</span>
        {openFolder && (
          <button
            type="button"
            className="ghost-icon rp-eye"
            onClick={openFolder}
            title={t("Buka di file manager")}
            aria-label={t("Buka di file manager")}
          >
            <IconFolderOpen size={16} />
          </button>
        )}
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

      {mode === "changed" && (
        <Suspense fallback={<div className="rp-body" aria-busy="true" />}>
          <ReviewPane refreshToken={refreshToken} fileTick={fileTick} query={query} onOpenFile={openFile} onSendToChat={onSendToChat} onAiReview={onAiReview} />
        </Suspense>
      )}
      <div className="rp-tree" style={mode === "changed" ? { display: "none" } : undefined}>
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
                {...dragPath(`${entry.path}/`)}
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
                {...dragPath(entry.path)}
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

      </div>
    </div>
  );
}

/** A right-panel row that can be dropped into the chat box (it becomes an @mention there) */
function dragPath(path: string) {
  return {
    draggable: true,
    title: t("Seret ke kotak chat untuk menyebutnya"),
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(PATH_DRAG_TYPE, path);
      // Other apps get the plain mention
      e.dataTransfer.setData("text/plain", mentionToken(path));
      e.dataTransfer.effectAllowed = "copy";
    },
  };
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
  { id: "subagent", label: "subagent" },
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

/** "Tonton langsung": a small picture of the page (browser) or the app window (Kendali PC) after each step, with Stop */
export function LiveBrowser({ view, live, onStop }: { view: BrowserView; live: boolean; onStop?: () => void }) {
  const pc = view.tool === "pc";
  const title = pc ? (live ? t("Langsung · Kendali PC") : t("Terakhir di PC")) : live ? t("Langsung · browser agent") : t("Terakhir di browser");
  return (
    <div className={`live-card ${live ? "on" : ""}`} role="region" aria-label={pc ? t("Kendali PC") : t("Browser agent")}>
      <div className="live-head">
        <span className="live-dot" aria-hidden="true" />
        <span className="live-title">{title}</span>
        {live && onStop && (
          <button type="button" className="btn-secondary live-stop" onClick={onStop} title={t("Hentikan agent")}>
            {t("Hentikan")}
          </button>
        )}
      </div>
      <img className="live-img" src={`data:${view.mimeType};base64,${view.data}`} alt={view.caption || (pc ? t("Jendela yang dikendalikan agent") : t("Halaman yang dibuka agent"))} />
      {view.caption && (
        <div className="live-caption" title={view.caption}>
          {view.caption}
        </div>
      )}
      <div className="live-url mono-xs" title={view.url}>
        {view.url}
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
