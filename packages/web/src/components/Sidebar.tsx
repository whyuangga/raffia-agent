import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { Conversation, Folder } from "@raffia/shared";
import { formatRelative } from "../format";
import {
  IconSettings,
  IconChevronRight,
  IconCode,
  IconFork,
  IconFolder,
  IconFolderOpen,
  IconCheck,
  IconFolderPlus,
  IconMoreH,
  IconPanelLeft,
  IconPencil,
  IconPin,
  IconPinOff,
  IconSearch,
  IconSliders,
  IconTrash,
  IconX,
  IconFlask,
} from "./icons";
import CheckCommandForm from "./CheckCommandForm";
import { locale, t, tk } from "../i18n";
import { useBackLayer } from "../back";
import { groupByTime, timeGroupLabel } from "../sessionGroups";
import { isPinned, orderWorkspaces, splitPinned } from "../pins";
import { ConfirmDelete, InlineRename } from "./InlineRename";
import { loadChunk } from "../lazyChunk";

// Matches inside the messages of every session: loaded the first time the search box gets words
const SearchHits = lazy(loadChunk(() => import("./SearchHits"), () => ({ default: () => null })));

interface Props {
  open: boolean;
  onToggle: () => void;
  folders: Folder[];
  conversations: Conversation[];
  activeId: string | null;
  streamingId: string | null;
  unreadIds: Set<string>;
  onSelectConversation: (id: string) => void;
  onNewChat: (folderId?: string | null) => void;
  onCreateConversationInFolder: (folderId: string) => void;
  onMoveConversation: (convId: string, folderId: string | null) => void;
  onDeleteConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => void;
  onPinConversation: (id: string, pinned: boolean) => void;
  onCreateFolder: (name: string) => void;
  onDeleteFolder: (id: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onPinFolder: (id: string, pinned: boolean) => void;
  onOpenSettings: () => void;
  /** Settings → "Cek tes" is on: the workspace menu offers "Perintah tes" */
  testCheck?: boolean;
  /** Desktop app: the work folder in the file manager (every workspace's sessions share it) */
  onOpenFolder?: () => void;
  /** A search match in a session's messages: open it and find the words there */
  onOpenSearchHit?: (conversationId: string, query: string) => void;
}

/** Sessions without a folder live in the built-in "Default workspace". */
const DEFAULT_WS = "__default__";
export const DEFAULT_WORKSPACE_NAME = "Default workspace";

type SortMode = "updated" | "title";
const PREFS_KEY = "raffia.sidebar";

interface Prefs {
  sort: SortMode;
  showTime: boolean;
  /** Sessions grouped by time (Today, Yesterday, This week…) when sorted by last update */
  groupByTime: boolean;
  collapsed: Record<string, boolean>;
}

function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return {
      sort: raw.sort === "title" ? "title" : "updated",
      showTime: raw.showTime !== false,
      groupByTime: raw.groupByTime !== false,
      collapsed: raw.collapsed && typeof raw.collapsed === "object" ? raw.collapsed : {},
    };
  } catch {
    return { sort: "updated", showTime: true, groupByTime: true, collapsed: {} };
  }
}

export default function Sidebar(props: Props) {
  const { open, folders, conversations, activeId } = props;
  /** Desktop app: every workspace's sessions work in the same work folder, which this opens in the file manager */
  const openFolder = props.onOpenFolder;
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [wsMenuFor, setWsMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [viewMenu, setViewMenu] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [now, setNow] = useState(Date.now());
  const viewMenuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Keep relative times ("34m") fresh
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);

  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  useEffect(() => {
    if (!viewMenu) return;
    const onDoc = (e: MouseEvent) => {
      if (viewMenuRef.current && !viewMenuRef.current.contains(e.target as Node)) setViewMenu(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [viewMenu]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? conversations.filter((c) => c.title.toLowerCase().includes(q)) : [...conversations];
    if (prefs.sort === "title") list.sort((a, b) => a.title.localeCompare(b.title, locale(), { sensitivity: "base" }));
    return list;
  }, [conversations, query, prefs.sort]);

  const workspaces = useMemo(() => {
    const known = new Set(folders.map((f) => f.id));
    return orderWorkspaces(
      {
        id: DEFAULT_WS,
        folderId: null as string | null,
        name: DEFAULT_WORKSPACE_NAME,
        pinnedAt: null as number | null | undefined,
        items: filtered.filter((c) => !c.folderId || !known.has(c.folderId)),
      },
      folders.map((f) => ({
        id: f.id,
        folderId: f.id as string | null,
        name: f.name,
        pinnedAt: f.pinnedAt,
        items: filtered.filter((c) => c.folderId === f.id),
      }))
    );
  }, [folders, filtered]);

  const submitFolder = () => {
    const trimmed = folderName.trim();
    if (trimmed) props.onCreateFolder(trimmed);
    setFolderName("");
    setCreatingFolder(false);
  };

  const submitRename = () => {
    if (renaming) {
      const name = renaming.name.trim();
      const current = folders.find((f) => f.id === renaming.id)?.name;
      if (name && name !== current) props.onRenameFolder(renaming.id, name);
    }
    setRenaming(null);
  };

  const closeSearch = () => {
    setQuery("");
    setSearching(false);
  };
  // Back closes an open menu (session ⋯, workspace ⋯, view), then the search box; a half-typed workspace name
  // (new or renamed) is dropped, like Esc. Only while the sidebar is shown: a hidden search must not eat a Back.
  useBackLayer(open && searching, closeSearch);
  useBackLayer(open && creatingFolder, () => {
    setCreatingFolder(false);
    setFolderName("");
  });
  useBackLayer(open && renaming !== null, () => setRenaming(null));
  useBackLayer(open && Boolean(menuFor || wsMenuFor || viewMenu), () => {
    setMenuFor(null);
    setWsMenuFor(null);
    setViewMenu(false);
  });

  const setCollapsed = (id: string, value: boolean) =>
    setPrefs((p) => ({ ...p, collapsed: { ...p.collapsed, [id]: value } }));

  const setAllCollapsed = (value: boolean) =>
    setPrefs((p) => ({ ...p, collapsed: Object.fromEntries(workspaces.map((w) => [w.id, value])) }));

  /**
   * A workspace's sessions: pinned ones first under "Pinned", then the rest under "Today / Yesterday / This week…"
   * labels when they span more than one period (or follow a "Pinned" label, so it's clear where the pins end)
   */
  const renderItems = (items: Conversation[]) => {
    const { pinned, rest } = splitPinned(items);
    const grouped = prefs.groupByTime && prefs.sort === "updated";
    const groups = grouped ? groupByTime(rest, now) : [];
    const timeLabels = grouped && (groups.length >= 2 || (pinned.length > 0 && groups.length > 0));
    const pinnedBlock =
      pinned.length > 0 && rest.length > 0 ? (
        <div
          className={`sb-group sb-pinned ${timeLabels ? "" : "sep"}`}
          key="__pinned__"
          role="group"
          aria-label={t("Disematkan")}
        >
          <div className="sb-group-label">{t("Disematkan")}</div>
          {pinned.map(renderRow)}
        </div>
      ) : (
        pinned.map(renderRow)
      );
    if (!timeLabels) return [pinnedBlock, ...rest.map(renderRow)];
    return [
      pinnedBlock,
      ...groups.map((g) => (
        <div className="sb-group" key={g.group} role="group" aria-label={timeGroupLabel(g.group)}>
          <div className="sb-group-label">{timeGroupLabel(g.group)}</div>
          {g.items.map(renderRow)}
        </div>
      )),
    ];
  };

  const renderRow = (c: Conversation) => (
    <SessionRow
      key={c.id}
      conv={c}
      now={now}
      showTime={prefs.showTime}
      active={c.id === activeId}
      running={c.id === props.streamingId}
      unread={props.unreadIds.has(c.id)}
      folders={folders}
      menuOpen={menuFor === c.id}
      onMenu={() => setMenuFor(menuFor === c.id ? null : c.id)}
      onCloseMenu={() => setMenuFor(null)}
      onSelect={() => props.onSelectConversation(c.id)}
      onMove={(fid) => {
        setMenuFor(null);
        // Show where it went (a closed workspace would hide it)
        setCollapsed(fid ?? DEFAULT_WS, false);
        props.onMoveConversation(c.id, fid);
      }}
      onDelete={() => {
        setMenuFor(null);
        props.onDeleteConversation(c.id);
      }}
      onRename={(title) => props.onRenameConversation(c.id, title)}
      onPin={() => {
        setMenuFor(null);
        props.onPinConversation(c.id, !isPinned(c));
      }}
    />
  );

  return (
    <>
      {open && <div className="sb-backdrop" onClick={props.onToggle} />}
      <aside className={`sidebar ${open ? "is-open" : "is-closed"}`} aria-hidden={!open}>
        <div className="sb-header">
          <button
            type="button"
            className="sb-brand"
            onClick={() => props.onNewChat(null)}
            title={t("Sesi baru")}
            aria-label={t("raffia-agent — sesi baru")}
          >
            <span aria-hidden="true" className="raffia-logo sb-brand-logo" />
            <span className="sb-brand-text">raffia-agent</span>
          </button>
          <button
            type="button"
            className="ghost-icon"
            onClick={props.onToggle}
            title={t("Ciutkan sidebar")}
            aria-label={t("Ciutkan sidebar")}
          >
            <IconPanelLeft size={17} />
          </button>
        </div>

        <div className="sb-ws-head">
          <span className="sb-ws-title">Workspaces</span>
          <div className="sb-ws-tools">
            <button
              type="button"
              className={`ghost-icon sm ${searching ? "on" : ""}`}
              onClick={() => (searching ? closeSearch() : setSearching(true))}
              title={t("Cari sesi")}
              aria-label={t("Cari sesi")}
              aria-pressed={searching}
            >
              <IconSearch size={15} />
            </button>
            <div className="sb-view-wrap" ref={viewMenuRef}>
              <button
                type="button"
                className={`ghost-icon sm ${viewMenu ? "on" : ""}`}
                onClick={() => setViewMenu((v) => !v)}
                title={t("Tampilan")}
                aria-label={t("Opsi tampilan")}
                aria-expanded={viewMenu}
              >
                <IconSliders size={15} />
              </button>
              {viewMenu && (
                <div className="menu-pop sb-view-menu" role="menu">
                  <div className="menu-label">{t("Urutkan sesi")}</div>
                  {(
                    [
                      ["updated", tk("Terakhir diperbarui")],
                      ["title", tk("Judul A–Z")],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitemradio"
                      aria-checked={prefs.sort === mode}
                      className={`menu-item ${prefs.sort === mode ? "selected" : ""}`}
                      onClick={() => setPrefs((p) => ({ ...p, sort: mode }))}
                    >
                      <span>{t(label)}</span>
                      {prefs.sort === mode && <span className="sb-check">✓</span>}
                    </button>
                  ))}
                  <div className="menu-sep" />
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={prefs.showTime}
                    className="menu-item"
                    onClick={() => setPrefs((p) => ({ ...p, showTime: !p.showTime }))}
                  >
                    <span>{t("Tampilkan waktu")}</span>
                    {prefs.showTime && <span className="sb-check">✓</span>}
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={prefs.groupByTime}
                    disabled={prefs.sort !== "updated"}
                    title={prefs.sort !== "updated" ? t("Hanya saat diurutkan menurut terakhir diperbarui") : undefined}
                    className="menu-item"
                    onClick={() => setPrefs((p) => ({ ...p, groupByTime: !p.groupByTime }))}
                  >
                    <span>{t("Kelompokkan per waktu")}</span>
                    {prefs.groupByTime && prefs.sort === "updated" && <span className="sb-check">✓</span>}
                  </button>
                  <div className="menu-sep" />
                  <button type="button" className="menu-item" onClick={() => setAllCollapsed(false)}>
                    {t("Buka semua workspace")}
                  </button>
                  <button type="button" className="menu-item" onClick={() => setAllCollapsed(true)}>
                    {t("Ciutkan semua workspace")}
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              className="ghost-icon sm"
              onClick={() => setCreatingFolder(true)}
              title={t("Workspace baru")}
              aria-label={t("Workspace baru")}
            >
              <IconFolderPlus size={15} />
            </button>
          </div>
        </div>

        {searching && (
          <label className="sb-search">
            <IconSearch size={14} />
            <input
              ref={searchRef}
              type="text"
              value={query}
              placeholder={t("Cari judul dan isi chat…")}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") closeSearch();
              }}
            />
            <button type="button" className="sb-search-clear" onClick={closeSearch} aria-label={t("Tutup pencarian")}>
              <IconX size={13} />
            </button>
          </label>
        )}

        <div className="sb-scroll">
          {creatingFolder && (
            <div className="sb-folder-create">
              <IconFolder size={15} />
              <input
                autoFocus
                type="text"
                value={folderName}
                placeholder={t("Nama workspace…")}
                onChange={(e) => setFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submitFolder();
                  if (e.key === "Escape") {
                    setCreatingFolder(false);
                    setFolderName("");
                  }
                }}
                onBlur={submitFolder}
              />
            </div>
          )}

          {workspaces.map((ws) => {
            if (query && ws.items.length === 0) return null;
            const isCollapsed = !query && (prefs.collapsed[ws.id] ?? false);
            const isDefault = ws.id === DEFAULT_WS;
            return (
              <div className="sb-ws" key={ws.id}>
                <div className="sb-ws-row">
                  {renaming?.id === ws.id ? (
                    <div className="sb-folder-create sb-ws-rename">
                      <IconFolderOpen size={16} className="sb-ws-icon" />
                      <input
                        autoFocus
                        type="text"
                        value={renaming.name}
                        onChange={(e) => setRenaming({ id: ws.id, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") submitRename();
                          if (e.key === "Escape") setRenaming(null);
                        }}
                        onBlur={submitRename}
                      />
                    </div>
                  ) : (
                  <button
                    type="button"
                    className="sb-ws-toggle"
                    onClick={() => setCollapsed(ws.id, !isCollapsed)}
                    aria-expanded={!isCollapsed}
                    title={ws.name}
                  >
                    {isCollapsed ? (
                      <IconFolder size={16} className="sb-ws-icon" />
                    ) : (
                      <IconFolderOpen size={16} className="sb-ws-icon" />
                    )}
                    <span className="sb-ws-name">{ws.name}</span>
                    {isPinned(ws) && (
                      <IconPin size={12} className="sb-ws-pin" role="img" aria-hidden={false} aria-label={t("Disematkan")} />
                    )}
                    <IconChevronRight size={12} className={`sb-caret ${isCollapsed ? "" : "down"}`} />
                  </button>
                  )}
                  <span className="sb-ws-actions">
                    <button
                      type="button"
                      className="ghost-icon xs"
                      title={t("Sesi baru di {ws}", { ws: ws.name })}
                      aria-label={t("Sesi baru di {ws}", { ws: ws.name })}
                      onClick={() => props.onNewChat(ws.folderId)}
                    >
                      <IconPencil size={13} />
                    </button>
                    {(!isDefault || openFolder || props.testCheck) && (
                      <button
                        type="button"
                        className="ghost-icon xs"
                        title={t("Opsi workspace")}
                        aria-label={t("Opsi workspace")}
                        onClick={() => setWsMenuFor(wsMenuFor === ws.id ? null : ws.id)}
                      >
                        <IconMoreH size={13} />
                      </button>
                    )}
                  </span>
                  {wsMenuFor === ws.id && (
                    <WorkspaceMenu
                      onClose={() => setWsMenuFor(null)}
                      onOpenFolder={
                        openFolder
                          ? () => {
                              setWsMenuFor(null);
                              openFolder();
                            }
                          : undefined
                      }
                      pinned={isPinned(ws)}
                      checkFolderId={props.testCheck ? ws.folderId ?? null : undefined}
                      onPin={
                        ws.folderId
                          ? () => {
                              setWsMenuFor(null);
                              props.onPinFolder(ws.folderId as string, !isPinned(ws));
                            }
                          : undefined
                      }
                      onRename={
                        ws.folderId
                          ? () => {
                              setWsMenuFor(null);
                              setRenaming({ id: ws.id, name: ws.name });
                            }
                          : undefined
                      }
                      onDelete={
                        ws.folderId
                          ? () => {
                              setWsMenuFor(null);
                              props.onDeleteFolder(ws.folderId as string);
                            }
                          : undefined
                      }
                    />
                  )}
                </div>
                {!isCollapsed && (
                  <div className="sb-ws-items">
                    {ws.items.length === 0 ? (
                      <button type="button" className="sb-empty sb-empty-btn" onClick={() => props.onNewChat(ws.folderId)}>
                        {query ? t("Tidak ada hasil") : t("Belum ada sesi — mulai baru")}
                      </button>
                    ) : (
                      renderItems(ws.items)
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {query && workspaces.every((w) => w.items.length === 0) && <div className="sb-empty">{t("Tidak ada judul yang cocok")}</div>}
          {searching && query.trim().length >= 2 && (
            <Suspense fallback={null}>
              <SearchHits
                query={query}
                activeId={activeId}
                now={now}
                onOpen={(id, q) => (props.onOpenSearchHit ? props.onOpenSearchHit(id, q) : props.onSelectConversation(id))}
              />
            </Suspense>
          )}
        </div>
        <div className="sb-foot">
          <button type="button" className="sb-foot-btn" onClick={props.onOpenSettings}>
            <IconSettings size={16} />
            <span>Settings</span>
          </button>
        </div>
      </aside>
    </>
  );
}

function WorkspaceMenu({
  onClose,
  onOpenFolder,
  pinned,
  onPin,
  onRename,
  onDelete,
  checkFolderId,
}: {
  onClose: () => void;
  pinned: boolean;
  /** "Perintah tes" for this workspace (null = Default); absent when "Cek tes" is off */
  checkFolderId?: string | null;
  /** Absent for the Default workspace (it sits right under the pinned ones) */
  onPin?: () => void;
  /** Desktop app only: the work folder in the file manager */
  onOpenFolder?: () => void;
  /** Absent for the Default workspace */
  onRename?: () => void;
  onDelete?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [checkForm, setCheckForm] = useState(false);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [onClose]);
  return (
    <div className="menu-pop sb-row-menu" ref={ref}>
      {checkForm && checkFolderId !== undefined ? (
        <CheckCommandForm folderId={checkFolderId} onDone={onClose} />
      ) : confirming && onDelete ? (
        <ConfirmDelete
          title={t("Hapus workspace ini?")}
          text={t("Sesinya tidak ikut terhapus: semuanya pindah ke {name}.", { name: DEFAULT_WORKSPACE_NAME })}
          onConfirm={onDelete}
          onCancel={() => setConfirming(false)}
        />
      ) : (
      <>
      {onOpenFolder && (
        <button type="button" className="menu-item" onClick={onOpenFolder} title={t("Semua workspace memakai folder kerja yang sama")}>
          <span>{t("Buka folder kerja")}</span>
          <IconFolderOpen size={14} />
        </button>
      )}
      {onOpenFolder && (onPin || onRename || checkFolderId !== undefined) && <div className="menu-sep" />}
      {onPin && (
        <button type="button" className="menu-item" onClick={onPin}>
          <span>{pinned ? t("Lepas sematan") : t("Sematkan workspace")}</span>
          {pinned ? <IconPinOff size={14} /> : <IconPin size={14} />}
        </button>
      )}
      {onRename && (
        <button type="button" className="menu-item" onClick={onRename}>
          <span>{t("Ganti nama")}</span>
          <IconPencil size={14} />
        </button>
      )}
      {checkFolderId !== undefined && (
        <button type="button" className="menu-item" onClick={() => setCheckForm(true)}>
          <span>{t("Perintah tes")}</span>
          <IconFlask size={14} />
        </button>
      )}
      {onDelete && (
        <>
          <div className="menu-sep" />
          <button type="button" className="menu-item danger" onClick={() => setConfirming(true)}>
            <span>{t("Hapus workspace")}</span>
            <IconTrash size={14} />
          </button>
          <div className="menu-hint">{t("Sesi di dalamnya pindah ke {name}.", { name: DEFAULT_WORKSPACE_NAME })}</div>
        </>
      )}
      </>
      )}
    </div>
  );
}

function SessionRow({
  conv,
  now,
  showTime,
  active,
  running,
  unread,
  folders,
  menuOpen,
  onMenu,
  onCloseMenu,
  onSelect,
  onMove,
  onDelete,
  onRename,
  onPin,
}: {
  conv: Conversation;
  now: number;
  showTime: boolean;
  active: boolean;
  running: boolean;
  unread: boolean;
  folders: Folder[];
  menuOpen: boolean;
  onMenu: () => void;
  onCloseMenu: () => void;
  onSelect: () => void;
  onMove: (folderId: string | null) => void;
  onDelete: () => void;
  onRename: (title: string) => void;
  onPin: () => void;
}) {
  const pinned = isPinned(conv);
  const menuRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState(false);
  useBackLayer(renaming, () => setRenaming(false));
  const [confirming, setConfirming] = useState(false);
  const currentFolder = conv.folderId && folders.some((f) => f.id === conv.folderId) ? conv.folderId : null;

  // Closing the menu drops a half-done "Delete?" question
  useEffect(() => {
    if (!menuOpen) setConfirming(false);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onCloseMenu();
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuOpen, onCloseMenu]);

  const meta = running ? (
    <span className="sb-dot running" title={t("Sedang berjalan")} />
  ) : unread ? (
    <span className="sb-dot" title={t("Ada balasan baru")} />
  ) : showTime ? (
    <span className="sb-time">{formatRelative(conv.updatedAt, now)}</span>
  ) : null;

  return (
    <div className={`sb-row ${active ? "active" : ""} ${unread || running ? "bold" : ""} ${renaming ? "renaming" : ""}`}>
      {renaming ? (
        <div className="sb-row-main sb-row-rename">
          <InlineRename value={conv.title} onSave={onRename} onDone={() => setRenaming(false)} />
        </div>
      ) : (
        <button
          type="button"
          className="sb-row-main"
          onClick={onSelect}
          onDoubleClick={() => setRenaming(true)}
          title={`${conv.worktree ? `${conv.title}\n${t("Sesi terpisah · {branch}", { branch: conv.worktree.branch })}` : conv.workspaceDir ? `${conv.title}\n${t("Dari editor kode · {dir}", { dir: conv.workspaceDir })}` : conv.title}\n${t("Klik dua kali untuk ganti nama")}`}
        >
          {pinned && <IconPin size={12} className="sb-row-pin" aria-label={t("Disematkan")} role="img" aria-hidden={false} />}
          {conv.worktree ? <IconFork size={13} className="sb-row-editor" /> : conv.workspaceDir && <IconCode size={13} className="sb-row-editor" />}
          <span className="sb-row-title">{conv.title}</span>
        </button>
      )}
      {!renaming && <span className="sb-row-meta">{meta}</span>}
      {!renaming && (
      <button
        type="button"
        className="sb-row-more"
        onClick={(e) => {
          e.stopPropagation();
          onMenu();
        }}
        aria-label={t("Opsi sesi")}
      >
        <IconMoreH size={15} />
      </button>
      )}

      {menuOpen && (
        <div className="menu-pop sb-row-menu" ref={menuRef}>
          {confirming ? (
            <ConfirmDelete onConfirm={onDelete} onCancel={() => setConfirming(false)} />
          ) : (
          <>
          <button type="button" className="menu-item" onClick={onPin}>
            <span>{pinned ? t("Lepas sematan") : t("Sematkan")}</span>
            {pinned ? <IconPinOff size={14} /> : <IconPin size={14} />}
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onCloseMenu();
              setRenaming(true);
            }}
          >
            <span>{t("Ganti nama")}</span>
            <IconPencil size={14} />
          </button>
          <div className="menu-sep" />
          <div className="menu-label">{t("Pindahkan ke")}</div>
          {[{ id: null as string | null, name: DEFAULT_WORKSPACE_NAME }, ...folders].map((f) => {
            // The workspace it's already in can't be picked (it would only look like something happened)
            const here = f.id === currentFolder;
            return (
              <button
                key={f.id ?? "default"}
                type="button"
                className="menu-item"
                disabled={here}
                aria-current={here || undefined}
                title={here ? t("Sesi ini sudah di sini") : undefined}
                onClick={() => onMove(f.id)}
              >
                <span>{f.name}</span>
                {here && <IconCheck size={14} />}
              </button>
            );
          })}
          <div className="menu-sep" />
          <button type="button" className="menu-item danger" onClick={() => setConfirming(true)}>
            <span>{t("Hapus sesi")}</span>
            <IconTrash size={14} />
          </button>
          </>
          )}
        </div>
      )}
    </div>
  );
}
