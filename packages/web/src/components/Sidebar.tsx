import { useState } from "react";
import type { AccentTheme, Conversation, Folder, PublicConfig } from "@rune/shared";
import Settings from "./Settings";

interface Props {
  open: boolean;
  onToggle: () => void;
  folders: Folder[];
  conversations: Conversation[];
  activeId: string | null;
  selectedFolderId: string | null;
  onSelectConversation: (id: string) => void;
  onNewChat: (folderId?: string | null) => void;
  onCreateConversationInFolder: (folderId: string) => void;
  onMoveConversation: (convId: string, folderId: string | null) => void;
  onDeleteConversation: (id: string) => void;
  onCreateFolder: (name: string) => void;
  onDeleteFolder: (id: string) => void;
  settingsOpen: boolean;
  setSettingsOpen: (v: boolean) => void;
  accent: AccentTheme;
  setAccent: (a: AccentTheme) => void;
  serverConfig: PublicConfig | null;
  serverUrl: string;
  authToken: string;
  onSaveConnection: (serverUrl: string, authToken: string) => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
}

export default function Sidebar(props: Props) {
  const { open, folders, conversations, activeId } = props;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [moveMenuConvId, setMoveMenuConvId] = useState<string | null>(null);

  const toggleFolder = (id: string) =>
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));

  const submitFolder = () => {
    const trimmed = folderName.trim();
    if (trimmed) {
      props.onCreateFolder(trimmed);
    }
    setFolderName("");
    setCreatingFolder(false);
  };

  const uncategorized = conversations.filter((c) => !c.folderId);

  return (
    <>
      {open && <div className="sidebar-backdrop" onClick={props.onToggle} />}
      <aside className={`sidebar ${open ? "expanded" : "collapsed"}`}>
        {/* Slim icon rail always visible on desktop */}
        <div className="sidebar-rail">
          <button
            className="rail-btn"
            onClick={props.onToggle}
            title={open ? "Tutup sidebar" : "Buka sidebar"}
            aria-label="Toggle sidebar"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>

          <button
            className="rail-btn active-soft"
            onClick={() => props.onNewChat(null)}
            title="New chat"
            aria-label="New chat"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </button>

          <div className="rail-spacer" />

          <div className="rail-settings-wrap">
            <button
              className={`rail-btn ${props.settingsOpen ? "active-soft" : ""}`}
              onClick={() => props.setSettingsOpen(!props.settingsOpen)}
              title="Settings & Accent"
              aria-label="Settings"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.41 1.09H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </div>
        </div>

        {/* Expanded drawer panel */}
        {open && (
          <div className="sidebar-panel">
            <div className="sidebar-header">
              <div className="brand-lockup">
                <img
                  src="/assets/logo_rune_favicon_traced.svg"
                  alt="Rune"
                  className="brand-mark"
                />
                <span className="brand-logo">Rune</span>
              </div>
            </div>

            <button className="new-chat-btn" onClick={() => props.onNewChat(null)}>
              <span className="plus-sign">＋</span> New chat
            </button>

            <div className="sidebar-scroll">
              {folders.map((folder) => {
                const items = conversations.filter((c) => c.folderId === folder.id);
                const isOpen = expanded[folder.id] ?? true;
                const hasActive = items.some((c) => c.id === activeId);

                return (
                  <div className={`folder-group ${hasActive ? "has-active" : ""}`} key={folder.id}>
                    <div className="folder-row">
                      <button
                        type="button"
                        className="folder-label-btn"
                        onClick={() => toggleFolder(folder.id)}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                        </svg>
                        <span className="folder-title">{folder.name}</span>
                      </button>

                      <div className="folder-actions">
                        <button
                          type="button"
                          className="mini-action"
                          title="Chat baru di folder ini"
                          onClick={() => props.onCreateConversationInFolder(folder.id)}
                        >
                          ＋
                        </button>
                        <button
                          type="button"
                          className="mini-action"
                          title="Hapus folder"
                          onClick={() => props.onDeleteFolder(folder.id)}
                        >
                          ×
                        </button>
                        <button
                          type="button"
                          className="chevron-btn"
                          onClick={() => toggleFolder(folder.id)}
                          aria-label="Toggle folder"
                        >
                          {isOpen ? "▾" : "▸"}
                        </button>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="folder-children">
                        {items.length === 0 ? (
                          <div className="folder-empty">Kosong</div>
                        ) : (
                          items.map((c) => (
                            <ConversationRow
                              key={c.id}
                              conv={c}
                              active={c.id === activeId}
                              folders={folders}
                              moveMenuOpen={moveMenuConvId === c.id}
                              onToggleMoveMenu={() =>
                                setMoveMenuConvId(moveMenuConvId === c.id ? null : c.id)
                              }
                              onMove={(folderId) => {
                                setMoveMenuConvId(null);
                                props.onMoveConversation(c.id, folderId);
                              }}
                              onSelect={() => props.onSelectConversation(c.id)}
                              onDelete={() => props.onDeleteConversation(c.id)}
                            />
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Recent / uncategorized sessions */}
              {uncategorized.length > 0 && (
                <div className="folder-group">
                  <div className="folder-row static">
                    <span className="folder-label-static">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                      </svg>
                      <span className="folder-title">Recent Chats</span>
                    </span>
                  </div>
                  <div className="folder-children">
                    {uncategorized.map((c) => (
                      <ConversationRow
                        key={c.id}
                        conv={c}
                        active={c.id === activeId}
                        folders={folders}
                        moveMenuOpen={moveMenuConvId === c.id}
                        onToggleMoveMenu={() =>
                          setMoveMenuConvId(moveMenuConvId === c.id ? null : c.id)
                        }
                        onMove={(folderId) => {
                          setMoveMenuConvId(null);
                          props.onMoveConversation(c.id, folderId);
                        }}
                        onSelect={() => props.onSelectConversation(c.id)}
                        onDelete={() => props.onDeleteConversation(c.id)}
                      />
                    ))}
                  </div>
                </div>
              )}

              {creatingFolder ? (
                <div className="new-folder-form">
                  <input
                    autoFocus
                    value={folderName}
                    placeholder="Nama folder..."
                    onChange={(e) => setFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") submitFolder();
                      if (e.key === "Escape") setCreatingFolder(false);
                    }}
                  />
                  <button type="button" className="mini-action confirm" onClick={submitFolder}>
                    ✓
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="add-folder-btn"
                  onClick={() => setCreatingFolder(true)}
                >
                  + New folder
                </button>
              )}
            </div>
          </div>
        )}

        {props.settingsOpen && (
          <Settings
            accent={props.accent}
            setAccent={props.setAccent}
            serverConfig={props.serverConfig}
            serverUrl={props.serverUrl}
            authToken={props.authToken}
            onSaveConnection={props.onSaveConnection}
            canInstallPwa={props.canInstallPwa}
            onInstallPwa={props.onInstallPwa}
            onClose={() => props.setSettingsOpen(false)}
          />
        )}
      </aside>
    </>
  );
}

function ConversationRow({
  conv,
  active,
  folders,
  moveMenuOpen,
  onToggleMoveMenu,
  onMove,
  onSelect,
  onDelete,
}: {
  conv: Conversation;
  active: boolean;
  folders: Folder[];
  moveMenuOpen: boolean;
  onToggleMoveMenu: () => void;
  onMove: (folderId: string | null) => void;
  onSelect: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={`conv-item ${active ? "active" : ""}`}>
      <button type="button" className="conv-select-btn" onClick={onSelect}>
        {conv.title}
      </button>

      <div className="conv-actions">
        {folders.length > 0 && (
          <button
            type="button"
            className="mini-action"
            title="Pindahkan ke folder"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMoveMenu();
            }}
          >
            📁
          </button>
        )}
        <button
          type="button"
          className="mini-action"
          title="Hapus chat"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          ×
        </button>
      </div>

      {moveMenuOpen && (
        <div className="move-popover">
          <button type="button" onClick={() => onMove(null)}>
            Recent Chats (tanpa folder)
          </button>
          {folders.map((f) => (
            <button key={f.id} type="button" onClick={() => onMove(f.id)}>
              📁 {f.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
