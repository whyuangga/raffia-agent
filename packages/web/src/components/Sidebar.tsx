import { useEffect, useMemo, useRef, useState } from "react";
import type { Conversation, Folder } from "@rune/shared";
import { formatRelative } from "../format";
import {
  IconSettings,
  IconChevronRight,
  IconFolderPlus,
  IconLaptop,
  IconMoreH,
  IconPanelLeft,
  IconPencil,
  IconPlus,
  IconSearch,
  IconX,
} from "./icons";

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
  onCreateFolder: (name: string) => void;
  onDeleteFolder: (id: string) => void;
  onOpenServer: () => void;
  onOpenSettings: () => void;
}

export default function Sidebar(props: Props) {
  const { open, folders, conversations, activeId } = props;
  const [query, setQuery] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(Date.now());

  // Keep relative times ("34m") fresh
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, query]);

  const recent = filtered.filter((c) => !c.folderId || !folders.some((f) => f.id === c.folderId));

  const submitFolder = () => {
    const trimmed = folderName.trim();
    if (trimmed) props.onCreateFolder(trimmed);
    setFolderName("");
    setCreatingFolder(false);
  };

  const renderRow = (c: Conversation) => (
    <SessionRow
      key={c.id}
      conv={c}
      now={now}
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
        props.onMoveConversation(c.id, fid);
      }}
      onDelete={() => {
        setMenuFor(null);
        props.onDeleteConversation(c.id);
      }}
    />
  );

  return (
    <>
      {open && <div className="sb-backdrop" onClick={props.onToggle} />}
      <aside className={`sidebar ${open ? "is-open" : "is-closed"}`} aria-hidden={!open}>
        <div className="sb-header">
          <span className="sb-brand">Rune</span>
          <div className="sb-header-actions">
            <button
              type="button"
              className="ghost-icon"
              onClick={props.onOpenServer}
              title="Server & koneksi"
              aria-label="Server & koneksi"
            >
              <IconLaptop size={17} />
            </button>
            <button
              type="button"
              className="ghost-icon"
              onClick={props.onToggle}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
            >
              <IconPanelLeft size={17} />
            </button>
          </div>
        </div>

        <nav className="sb-nav">
          <button
            type="button"
            className={`sb-nav-item ${activeId === null ? "active" : ""}`}
            onClick={() => props.onNewChat(null)}
          >
            <IconPencil size={16} />
            <span>New session</span>
          </button>
          <button
            type="button"
            className="sb-nav-item"
            onClick={() => setCreatingFolder(true)}
          >
            <IconFolderPlus size={16} />
            <span>New folder</span>
          </button>
        </nav>

        <label className="sb-search">
          <IconSearch size={15} />
          <input
            type="text"
            value={query}
            placeholder="Search sessions"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="sb-search-clear" onClick={() => setQuery("")} aria-label="Clear">
              <IconX size={13} />
            </button>
          )}
        </label>

        <div className="sb-scroll">
          {creatingFolder && (
            <div className="sb-folder-create">
              <input
                autoFocus
                type="text"
                value={folderName}
                placeholder="Nama folder…"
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

          <div className="sb-section">
            <div className="sb-section-label">Recent</div>
            {recent.length === 0 ? (
              <div className="sb-empty">{query ? "Tidak ada hasil" : "Belum ada sesi"}</div>
            ) : (
              recent.map(renderRow)
            )}
          </div>

          {folders.map((folder) => {
            const items = filtered.filter((c) => c.folderId === folder.id);
            if (query && items.length === 0) return null;
            const isCollapsed = collapsed[folder.id] ?? false;
            return (
              <div className="sb-section" key={folder.id}>
                <div className="sb-section-label with-actions">
                  <button
                    type="button"
                    className="sb-section-toggle"
                    onClick={() => setCollapsed((p) => ({ ...p, [folder.id]: !isCollapsed }))}
                  >
                    <span>{folder.name}</span>
                    <IconChevronRight size={12} className={`sb-caret ${isCollapsed ? "" : "down"}`} />
                  </button>
                  <span className="sb-section-actions">
                    <button
                      type="button"
                      className="ghost-icon xs"
                      title="Sesi baru di folder ini"
                      onClick={() => props.onCreateConversationInFolder(folder.id)}
                    >
                      <IconPlus size={13} />
                    </button>
                    <button
                      type="button"
                      className="ghost-icon xs"
                      title="Hapus folder"
                      onClick={() => props.onDeleteFolder(folder.id)}
                    >
                      <IconX size={13} />
                    </button>
                  </span>
                </div>
                {!isCollapsed &&
                  (items.length === 0 ? (
                    <div className="sb-empty">Kosong</div>
                  ) : (
                    items.map(renderRow)
                  ))}
              </div>
            );
          })}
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

function SessionRow({
  conv,
  now,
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
}: {
  conv: Conversation;
  now: number;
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
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onCloseMenu();
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuOpen, onCloseMenu]);

  const meta = running ? (
    <span className="sb-dot running" title="Sedang berjalan" />
  ) : unread ? (
    <span className="sb-dot" title="Ada balasan baru" />
  ) : (
    <span className="sb-time">{formatRelative(conv.updatedAt, now)}</span>
  );

  return (
    <div className={`sb-row ${active ? "active" : ""} ${unread || running ? "bold" : ""}`}>
      <button type="button" className="sb-row-main" onClick={onSelect} title={conv.title}>
        <span className="sb-row-title">{conv.title}</span>
      </button>
      <span className="sb-row-meta">{meta}</span>
      <button
        type="button"
        className="sb-row-more"
        onClick={(e) => {
          e.stopPropagation();
          onMenu();
        }}
        aria-label="Opsi sesi"
      >
        <IconMoreH size={15} />
      </button>

      {menuOpen && (
        <div className="menu-pop sb-row-menu" ref={menuRef}>
          <div className="menu-label">Pindahkan ke</div>
          <button type="button" className="menu-item" onClick={() => onMove(null)}>
            Recent
          </button>
          {folders.map((f) => (
            <button key={f.id} type="button" className="menu-item" onClick={() => onMove(f.id)}>
              {f.name}
            </button>
          ))}
          <div className="menu-sep" />
          <button type="button" className="menu-item danger" onClick={onDelete}>
            Hapus sesi
          </button>
        </div>
      )}
    </div>
  );
}
