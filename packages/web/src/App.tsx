import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AccentTheme,
  Attachment,
  ChatMessage,
  Conversation,
  Folder,
  PublicConfig,
  ToolActivity,
} from "@rune/shared";
import {
  createConversation,
  createFolder,
  deleteConversation,
  deleteFolder,
  getAuthToken,
  getConversationMessages,
  getPublicConfig,
  getServerUrl,
  isNativeApp,
  listConversations,
  listFolders,
  respondConfirmation,
  saveConnectionSettings,
  streamChat,
  updateConversation,
} from "./api";
import Sidebar from "./components/Sidebar";
import Chat from "./components/Chat";
import Composer from "./components/Composer";

export interface ConfirmPrompt {
  id: string;
  tool: string;
  action: string;
  args: Record<string, unknown>;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export default function App() {
  // Default theme: dark. Default accent: chaos (#38BDF8 / #4F86F7).
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const saved = localStorage.getItem("rune.theme");
    return saved === "light" ? "light" : "dark";
  });
  const [accent, setAccent] = useState<AccentTheme>(() => {
    const saved = localStorage.getItem("rune.accent");
    return saved === "abyssal" || saved === "primal" || saved === "chaos" ? saved : "chaos";
  });
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => window.innerWidth > 860);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [serverUrl, setServerUrl] = useState<string>(() => getServerUrl());
  const [authToken, setAuthToken] = useState<string>(() => getAuthToken());
  const [serverError, setServerError] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const [serverConfig, setServerConfig] = useState<PublicConfig | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [liveActivities, setLiveActivities] = useState<ToolActivity[]>([]);
  const [confirmPrompt, setConfirmPrompt] = useState<ConfirmPrompt | null>(null);

  // NO hardcoded default model: empty until loaded from LLM_MODEL or entered by user.
  const [model, setModel] = useState<string>(() => localStorage.getItem("rune.model") ?? "");
  const [recentModels, setRecentModels] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem("rune.recentModels") ?? "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [trusted, setTrusted] = useState<boolean>(
    () => localStorage.getItem("rune.trusted") === "true"
  );
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [streaming, setStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("rune.theme", theme);
    const fav = document.getElementById("dynamic-favicon") as HTMLLinkElement | null;
    if (fav) {
      fav.href = theme === "light" ? "/assets/favicon_krem-32.png" : "/assets/favicon-32.png";
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    localStorage.setItem("rune.accent", accent);
  }, [accent]);

  useEffect(() => {
    localStorage.setItem("rune.trusted", String(trusted));
  }, [trusted]);

  // Capture browser PWA install prompt when available
  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const triggerPwaInstall = useCallback(async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice.catch(() => null);
    setInstallPrompt(null);
  }, [installPrompt]);

  const applyModel = useCallback((nextModel: string) => {
    const trimmed = nextModel.trim();
    setModel(trimmed);
    localStorage.setItem("rune.model", trimmed);
    if (trimmed) {
      setRecentModels((prev) => {
        const next = [trimmed, ...prev.filter((m) => m !== trimmed)].slice(0, 8);
        localStorage.setItem("rune.recentModels", JSON.stringify(next));
        return next;
      });
    }
  }, []);

  const refresh = useCallback(async () => {
    if (isNativeApp() && !getServerUrl()) {
      return;
    }
    try {
      const [f, c] = await Promise.all([listFolders(), listConversations(null)]);
      setFolders(f);
      setConversations(c);
      setServerError(null);
    } catch (e: unknown) {
      setServerError((e as Error)?.message ?? "Tidak dapat terhubung ke server");
    }
  }, []);

  const loadRuntimeConfig = useCallback(async () => {
    if (isNativeApp() && !getServerUrl()) {
      setServerConfig(null);
      return;
    }
    try {
      const cfg = await getPublicConfig();
      setServerConfig(cfg);
      setServerError(null);
      if (cfg.model && !localStorage.getItem("rune.model")) {
        applyModel(cfg.model);
      }
    } catch (e: unknown) {
      setServerConfig(null);
      setServerError((e as Error)?.message ?? "Gagal memuat konfigurasi server");
    }
  }, [applyModel]);

  useEffect(() => {
    refresh();
    loadRuntimeConfig();
  }, [refresh, loadRuntimeConfig, serverUrl, authToken]);

  const handleSaveConnection = useCallback((nextUrl: string, nextToken: string) => {
    saveConnectionSettings(nextUrl, nextToken);
    setServerUrl(getServerUrl());
    setAuthToken(getAuthToken());
    setActiveId(null);
    setMessages([]);
  }, []);

  const selectConversation = useCallback(async (id: string) => {
    setActiveId(id);
    setLiveActivities([]);
    setConfirmPrompt(null);
    try {
      const msgs = await getConversationMessages(id);
      setMessages(msgs);
    } catch {
      setMessages([]);
    }
    if (window.innerWidth <= 860) {
      setSidebarOpen(false);
    }
  }, []);

  const newChat = useCallback(
    async (folderId: string | null = selectedFolderId) => {
      abortRef.current?.abort();
      setStreaming(false);
      setConfirmPrompt(null);
      setLiveActivities([]);
      setSelectedFolderId(folderId);
      setActiveId(null);
      setMessages([]);
      if (window.innerWidth <= 860) {
        setSidebarOpen(false);
      }
    },
    [selectedFolderId]
  );

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
    setStreaming(false);
    setConfirmPrompt(null);
  }, []);

  const handleConfirm = useCallback(async (id: string, approved: boolean) => {
    setConfirmPrompt(null);
    try {
      await respondConfirmation(id, approved);
    } catch {
      // ignore
    }
  }, []);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text && attachments.length === 0) return;
    if (!model.trim()) {
      return;
    }

    const currentAttachments = [...attachments];
    setInput("");
    setAttachments([]);
    setStreaming(true);
    setLiveActivities([]);
    setConfirmPrompt(null);

    const activeConv = conversations.find((c) => c.id === activeId);
    const targetFolderId = activeConv ? activeConv.folderId : selectedFolderId;

    const displayUserText =
      text +
      (currentAttachments.length
        ? `\n\n📎 ${currentAttachments.map((a) => a.name).join(", ")}`
        : "");

    const userMsg: ChatMessage = { role: "user", content: displayUserText.trim() };
    const assistantMsg: ChatMessage = { role: "assistant", content: "" };
    setMessages((prev) => [...prev, userMsg, assistantMsg]);

    const controller = new AbortController();
    abortRef.current = controller;

    const turnActivities: ToolActivity[] = [];

    try {
      const stream = streamChat({
        message: text,
        model: model.trim(),
        conversationId: activeId ?? undefined,
        folderId: targetFolderId,
        trusted,
        attachments: currentAttachments,
        signal: controller.signal,
      });

      for await (const ev of stream) {
        if (ev.type === "conversation") {
          setActiveId(ev.conversation.id);
          setConversations((prev) => {
            const others = prev.filter((c) => c.id !== ev.conversation.id);
            return [ev.conversation, ...others];
          });
        } else if (ev.type === "token") {
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") {
              copy[copy.length - 1] = { ...last, content: last.content + ev.text };
            }
            return copy;
          });
        } else if (ev.type === "tool_call") {
          const item: ToolActivity = { name: ev.name, args: ev.args ?? {}, status: "running" };
          turnActivities.push(item);
          setLiveActivities([...turnActivities]);
        } else if (ev.type === "tool_result") {
          const last = turnActivities[turnActivities.length - 1];
          if (last) {
            last.output = ev.output;
            last.status = "done";
          }
          setLiveActivities([...turnActivities]);
        } else if (ev.type === "confirm_request") {
          setConfirmPrompt({
            id: ev.id,
            tool: ev.tool,
            action: ev.action,
            args: ev.args,
          });
        } else if (ev.type === "error") {
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") {
              const prefix = last.content ? "\n\n" : "";
              copy[copy.length - 1] = {
                ...last,
                content: `${last.content}${prefix}⚠️ ${ev.message}`,
              };
            }
            return copy;
          });
        }
      }

      if (turnActivities.length > 0) {
        setMessages((prev) => {
          const copy = [...prev];
          const last = copy[copy.length - 1];
          if (last && last.role === "assistant") {
            copy[copy.length - 1] = { ...last, activities: [...turnActivities] };
          }
          return copy;
        });
        setLiveActivities([]);
      }
    } catch (e: unknown) {
      if ((e as Error)?.name !== "AbortError") {
        setMessages((prev) => {
          const copy = [...prev];
          const last = copy[copy.length - 1];
          if (last && last.role === "assistant") {
            const prefix = last.content ? "\n\n" : "";
            copy[copy.length - 1] = {
              ...last,
              content: `${last.content}${prefix}⚠️ ${(e as Error)?.message ?? String(e)}`,
            };
          }
          return copy;
        });
      }
    } finally {
      setStreaming(false);
      setConfirmPrompt(null);
      refresh();
    }
  }, [
    input,
    attachments,
    model,
    activeId,
    selectedFolderId,
    conversations,
    trusted,
    refresh,
  ]);

  const activeConversation = conversations.find((c) => c.id === activeId);

  return (
    <div className="app-shell">
      <Sidebar
        open={sidebarOpen}
        onToggle={() => setSidebarOpen((o) => !o)}
        folders={folders}
        conversations={conversations}
        activeId={activeId}
        selectedFolderId={selectedFolderId}
        onSelectConversation={selectConversation}
        onNewChat={newChat}
        onCreateConversationInFolder={async (folderId) => {
          const conv = await createConversation(folderId, "Percakapan baru");
          await refresh();
          setSelectedFolderId(folderId);
          setActiveId(conv.id);
          setMessages([]);
        }}
        onMoveConversation={async (convId, folderId) => {
          await updateConversation(convId, { folderId });
          refresh();
        }}
        onDeleteConversation={async (id) => {
          await deleteConversation(id);
          if (activeId === id) {
            setActiveId(null);
            setMessages([]);
          }
          refresh();
        }}
        onCreateFolder={async (name) => {
          await createFolder(name);
          refresh();
        }}
        onDeleteFolder={async (id) => {
          await deleteFolder(id);
          if (selectedFolderId === id) setSelectedFolderId(null);
          refresh();
        }}
        settingsOpen={settingsOpen}
        setSettingsOpen={setSettingsOpen}
        accent={accent}
        setAccent={setAccent}
        serverConfig={serverConfig}
        serverUrl={serverUrl}
        authToken={authToken}
        onSaveConnection={handleSaveConnection}
        canInstallPwa={Boolean(installPrompt)}
        onInstallPwa={triggerPwaInstall}
      />

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              className="icon-btn"
              onClick={() => setSidebarOpen((o) => !o)}
              title={sidebarOpen ? "Tutup sidebar" : "Buka sidebar"}
              aria-label="Toggle sidebar"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>
            <img
              src="/assets/logo_rune_favicon_traced.svg"
              alt=""
              className="topbar-logo"
            />
            <span className="topbar-title">
              {activeConversation ? activeConversation.title : "Rune"}
            </span>
          </div>

          <div className="theme-pill" role="group" aria-label="Theme toggle">
            <button
              type="button"
              className={`theme-pill-btn ${theme === "light" ? "active" : ""}`}
              onClick={() => setTheme("light")}
              title="Light theme"
              aria-label="Light theme"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            </button>
            <button
              type="button"
              className={`theme-pill-btn ${theme === "dark" ? "active" : ""}`}
              onClick={() => setTheme("dark")}
              title="Dark theme"
              aria-label="Dark theme"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            </button>
          </div>
        </header>

        <Chat
          messages={messages}
          liveActivities={liveActivities}
          streaming={streaming}
          model={model}
          onSetModel={applyModel}
          serverConfig={serverConfig}
          serverUrl={serverUrl}
          authToken={authToken}
          serverError={serverError}
          onSaveConnection={handleSaveConnection}
          confirmPrompt={confirmPrompt}
          onConfirm={handleConfirm}
        />

        <Composer
          input={input}
          setInput={setInput}
          attachments={attachments}
          setAttachments={setAttachments}
          onSend={send}
          onStop={stopStreaming}
          streaming={streaming}
          trusted={trusted}
          setTrusted={setTrusted}
          workspaceName={serverConfig?.workspaceName ?? "Workspace"}
          model={model}
          setModel={applyModel}
          recentModels={recentModels}
        />
      </main>
    </div>
  );
}
