import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type {
  AccentTheme,
  GoalStart,
  GoalState,
  AccessMode,
  AskQuestion,
  AskResponse,
  Attachment,
  ChatMessage,
  CheckpointTurn,
  Conversation,
  FileDiff,
  Folder,
  ProviderInfo,
  PublicConfig,
  RestoreResult,
  RestoreUndoInfo,
  SshTarget,
  ThinkingLevel,
  ToolActivity,
  TurnCheckItem,
  UndoRestoreResult,
  UpdateInfo,
} from "@raffia/shared";
import { thinkingLevels } from "@raffia/shared";
import {
  createConversation,
  createFolder,
  deleteConversation,
  deleteFolder,
  renameFolder,
  pinFolder,
  forkConversation,
  getAuthToken,
  compactConversation,
  continueGoal,
  createWorktree,
  stopGoal,
  getContextWindow,
  pinMessage,
  uncompactConversation,
  getCheckpoints,
  getConversationMessages,
  getRestorePreview,
  getRestoreUndo,
  getPublicConfig,
  getServerUrl,
  getUpdateInfo,
  isNativeApp,
  listConversations,
  listFolders,
  listProviders,
  listSshTargets,
  respondAsk,
  respondConfirmation,
  cancelAutoApprove,
  runCheck,
  saveConnectionSettings,
  steerConversation,
  streamBtw,
  streamChat,
  updateConversation,
} from "./api";
import type { BtwState } from "./components/BtwCard";
import QueueRows from "./components/QueueRows";
import { installBackHandler, useBackLayer, useMaxWidth } from "./back";
import ApprovalBar from "./components/ApprovalBar";
import { fixMessage, type CheckState } from "./check";
import {
  MAX_PENDING_MESSAGES,
  NEW_CHAT_KEY,
  enqueue,
  moveQueue,
  prepend,
  queueOf,
  queuedMessage,
  removeQueued,
  takeFirst,
  unreadSteers,
  loadQueues,
  saveQueues,
  heldAfterRestart,
  steeredInLastTurn,
  type Queues,
} from "./queue";
import { contextTokens, formatRelative, shortModelName } from "./format";
import Sidebar, { DEFAULT_WORKSPACE_NAME } from "./components/Sidebar";
import Home from "./components/Home";
import Thread from "./components/Thread";
import { preloadMarkdown } from "./components/Markdown";
import ChunkError from "./components/ChunkError";
import { loadChunk } from "./lazyChunk";
import Composer from "./components/Composer";
import SessionStats from "./components/SessionStats";

const RightPanel = lazy(
  loadChunk(
    () => import("./components/RightPanel").then((m) => ({ default: m.default })),
    () => ({ default: () => <ChunkError /> })
  )
);
import UpdateButton from "./components/UpdateButton";
import { ConfirmDelete, InlineRename } from "./components/InlineRename";
import { PANEL_DEFAULT, PANEL_MIN, ResizeHandle, SIDEBAR_DEFAULT, SIDEBAR_MIN, usePanelLayout } from "./components/ResizeHandle";
import type { SettingsTab } from "./components/Settings";
import { REOPEN_KEY } from "./phone";
import type { BuiltinId } from "./components/settings/BuiltinSettings";
import type { RecentModel } from "./components/ModelSelector";
import { applyAccentIcons } from "./brand";
import {
  ACCESS_MODE_INFO,
  acknowledgeFullAccess,
  fullAccessAcknowledged,
  FullAccessNotice,
  isAccessMode,
  loadAccessMode,
  saveAccessMode,
} from "./components/AccessMode";
import {
  IconDownload,
  IconFork,
  IconInfo,
  IconSearch,
  IconPencil,
  IconTrash,
  IconX,
  IconPanelLeftOpen,
  IconPanelRight,
  IconUndo,
  IconKanvas,
  IconLayout,
  IconZap,
} from "./components/icons";
import { loadShortcuts, matchShortcut } from "./shortcuts";
import { locale, setLangPref, t, tx, useLang } from "./i18n";
import { usePresence } from "./motion";
import { pcControlling } from "./steps";
import { desktopBridge, desktopUpdate, selfUpdating, useDesktopUpdate } from "./desktop";
import { autoDownloadUpdate, cancelDownload, downloadAndInstall, installDownloaded, installMessage, isPhoneApp, useMobileDownload } from "./mobileUpdate";
import { autoOpenEnabled, pickResultFile, setAutoOpen } from "./files";
import { dropMention, type CommandId } from "./commands";
import { designRequest, loadDesign, loadKanvasState, projectOfPath, saveDesign, saveKanvasState, type ChatMode } from "./kanvas";
import type { DesignOptions, KanvasBuild } from "@raffia/shared";
import { loadThinking, thinkingKey, withThinking } from "./thinking";
import { listenNotificationTaps, notify, notifyEnabled, requestNotifyPermission, setNotifyEnabled } from "./notify";
import { maskActivity, maskText } from "./configEffect";
import type { ConfigEffect } from "@raffia/shared";

// Settings (all tabs, the QR code library, plugin/skill forms) is only loaded when it is first opened:
// a lighter first screen.
const Settings = lazy(
  loadChunk(
    () => import("./components/Settings").then((m) => ({ default: m.default })),
    () => ({ default: ({ onClose }: { onClose: () => void }) => <ChunkError overlay onClose={onClose} /> })
  )
);
const QuickLauncher = lazy(loadChunk(() => import("./components/QuickLauncher"), () => ({ default: () => <></> })));
const SplitChats = lazy(loadChunk(() => import("./components/SplitChats"), () => ({ default: () => <></> })));

// Kanvas (design canvas): only loaded when it is first opened
const Kanvas = lazy(
  loadChunk(
    () => import("./components/Kanvas").then((m) => ({ default: m.default })),
    () => ({ default: ({ onClose }: { onClose: () => void }) => <ChunkError overlay onClose={onClose} /> })
  )
);

// "Kembalikan" / "Urungkan" dialog: only loaded when a restore is opened
const RestoreDialog = lazy(
  loadChunk(
    () => import("./components/RestoreDialog").then((m) => ({ default: m.RestoreDialog })),
    () => ({ default: ({ onCancel }: { onCancel: () => void }) => <ChunkError overlay onClose={onCancel} /> })
  )
);

// The PC-control bar: only loaded while the PC is being controlled
const PcControlBar = lazy(
  loadChunk(
    () => import("./components/PcControlBar"),
    () => ({ default: () => <></> })
  )
);

// The /btw card: only loaded when one arrives
const BtwCard = lazy(
  loadChunk(
    () => import("./components/BtwCard"),
    () => ({ default: () => <></> })
  )
);

// The goal bar and the separate-session bar: only loaded when a goal / a worktree session exists
const GoalBar = lazy(
  loadChunk(
    () => import("./components/GoalBar"),
    () => ({ default: () => <></> })
  )
);
const WorktreeBar = lazy(
  loadChunk(
    () => import("./components/WorktreeBar"),
    () => ({ default: () => <></> })
  )
);

export interface ConfirmPrompt {
  id: string;
  tool: string;
  action: string;
  args: Record<string, unknown>;
  reason?: string;
  /** File changes waiting for this approval (edit tools) */
  diffs?: FileDiff[];
  /** "Selalu izinkan di <site>" can be offered */
  remember?: string;
  /** A plain yes/no question ("Pasang VLC? Ya / Tidak") */
  yesNo?: boolean;
}

/** The browser page / PC window the agent works on, for the right panel ("Tonton langsung") */
export interface BrowserView {
  /** The tool it came from: "pc" = Kendali PC (an app window), else the browser */
  tool?: string;
  data: string;
  mimeType: string;
  caption: string;
  url: string;
  /** When it arrived (ms) */
  at: number;
  /** The conversation it belongs to */
  conversationId: string | null;
}

export interface AskPrompt {
  id: string;
  questions: AskQuestion[];
}

/** "Arahkan sekarang" messages of one reply: handed to the agent (sent), read by it (read), reply over (ended) */
interface SteerState {
  sent: string[];
  read: string[];
  ended: boolean;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const THEME_KEY = "raffia.theme.v2";
const ACCENT_KEY = "raffia.accent.v2";
const LAST_SEEN_KEY = "raffia.lastSeen";
const MOBILE_BP = 860;
/** Project instruction files (AGENTS.md, …) already announced per chat: said once, and again when they change */
const toldInstructions = new Map<string, string>();
/** Notification permission asked for at the first message of this run */
let askedNotify = false;
const PANEL_BP = 1100;

function readLastSeen(): Record<string, number> | null {
  try {
    const raw = localStorage.getItem(LAST_SEEN_KEY);
    return raw ? (JSON.parse(raw) as Record<string, number>) : null;
  } catch {
    return null;
  }
}

function sessionIdFromHash(): string | null {
  const m = /^#\/s\/([\w-]+)/.exec(window.location.hash);
  return m ? m[1] : null;
}

export default function App() {
  // Re-render the whole tree when the UI language changes (Settings → General → Bahasa).
  useLang();
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light"
  );
  const [accent, setAccent] = useState<AccentTheme>(() => {
    const saved = localStorage.getItem(ACCENT_KEY);
    return saved === "abyssal" || saved === "chaos" || saved === "primal" ? saved : "primal";
  });
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => window.innerWidth > MOBILE_BP);
  const [rightOpen, setRightOpen] = useState<boolean>(() => {
    const saved = localStorage.getItem("raffia.rightPanel");
    return window.innerWidth > PANEL_BP && saved !== "closed";
  });
  // The desktop app reloads this window after turning phone access on/off: reopen Settings where it was
  const [reopenTab] = useState<SettingsTab | null>(() => {
    try {
      const v = sessionStorage.getItem(REOPEN_KEY);
      sessionStorage.removeItem(REOPEN_KEY);
      return v === "phone" ? "phone" : null;
    } catch {
      return null;
    }
  });
  const [settingsOpen, setSettingsOpen] = useState(reopenTab !== null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(reopenTab ?? "general");
  // The markdown renderer is its own chunk (lighter first screen): fetch it once the first screen is up
  useEffect(() => {
    const idle = window.requestIdleCallback;
    if (idle) {
      const id = idle(preloadMarkdown, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(preloadMarkdown, 500);
    return () => window.clearTimeout(id);
  }, []);
  // Phone app: a tapped notification opens its chat
  useEffect(() => listenNotificationTaps(), []);
  const [settingsBuiltin, setSettingsBuiltin] = useState<BuiltinId | undefined>(undefined);
  const [infoOpen, setInfoOpen] = useState(false);
  // Ctrl+F: search box in the chat; the tick re-focuses it when Ctrl+F is pressed again
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTick, setSearchTick] = useState(0);
  /** Words to find right away (a sidebar search match was opened) */
  const [searchSeed, setSearchSeed] = useState("");
  const openSearch = useCallback(() => {
    setSearchOpen(true);
    setSearchTick((n) => n + 1);
  }, []);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchSeed("");
    // Back to typing on a PC; on a phone that would pop the keyboard up
    if (!window.matchMedia?.("(pointer: coarse)").matches) document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
  }, []);
  /** Rename / delete started from the session info popover */
  const [infoAction, setInfoAction] = useState<"rename" | "delete" | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** A toast with an "Urungkan" (undo) button, e.g. after moving a session by mistake */
  const [undoToast, setUndoToast] = useState<{ text: string; undo: () => void } | null>(null);

  const [serverUrl, setServerUrl] = useState<string>(() => getServerUrl());
  const [authToken, setAuthToken] = useState<string>(() => getAuthToken());
  const [serverError, setServerError] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const [serverConfig, setServerConfig] = useState<PublicConfig | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Bumped when a conversation's history is loaded (Thread: history fades in as a whole, new messages slide in)
  const [loadSeq, setLoadSeq] = useState(0);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [liveActivities, setLiveActivities] = useState<ToolActivity[]>([]);
  const [confirmPrompt, setConfirmPrompt] = useState<ConfirmPrompt | null>(null);
  const [browserView, setBrowserView] = useState<BrowserView | null>(null);
  /** "Approve all" is on for the running reply: approvals given since without asking (null = off) */
  const [autoApproved, setAutoApproved] = useState<number | null>(null);
  const [askPrompt, setAskPrompt] = useState<AskPrompt | null>(null);
  const [lastSeen, setLastSeen] = useState<Record<string, number> | null>(() => readLastSeen());
  const [refreshToken, setRefreshToken] = useState(0);
  // Right panel: a file to show (result file of a turn / a chip) and a tick while the agent edits files (live reload)
  const [panelFile, setPanelFile] = useState<{ path: string; seq: number } | null>(null);
  /** The AI uses a built-in terminal: the right panel shows it */
  const [terminalRequest, setTerminalRequest] = useState<{ id?: string; seq: number } | null>(null);
  const [fileTick, setFileTick] = useState(0);
  const knownIdsRef = useRef<Set<string> | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(() => localStorage.getItem("raffia.updateDismissed") ?? "");
  // Desktop app: in-app updates (download in the background → "Restart now / Later")
  const deskUpdate = useDesktopUpdate();
  /** Phone app: the APK of a new version being downloaded / ready to install */
  const phoneDl = useMobileDownload();
  const phone = isPhoneApp();
  const [updateLater, setUpdateLater] = useState(() => sessionStorage.getItem("raffia.updateLater") ?? "");
  const [installing, setInstalling] = useState(false);
  // "Restart now" waited for the agent and that wait was cancelled (banner, top bar or Settings): the banner is free again
  const deskWaiting = deskUpdate?.waiting === true;
  const deskInstalling = deskUpdate?.installing === true;
  useEffect(() => {
    if (!deskWaiting && !deskInstalling) setInstalling(false);
  }, [deskWaiting, deskInstalling]);

  // NO hardcoded default model: empty until loaded from LLM_MODEL or entered by user.
  const [model, setModel] = useState<string>(() => localStorage.getItem("raffia.model") ?? "");
  // "" = .env provider; otherwise an id from Settings → Models
  const [providerId, setProviderId] = useState<string>(() => localStorage.getItem("raffia.provider") ?? "");
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [recentModels, setRecentModels] = useState<RecentModel[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem("raffia.recentModels") ?? "[]");
      if (!Array.isArray(parsed)) return [];
      // v1 stored plain model ids (all from the .env provider)
      return parsed
        .map((r: unknown) =>
          typeof r === "string" ? { providerId: "", model: r } : (r as RecentModel)
        )
        .filter((r: RecentModel) => r && typeof r.model === "string");
    } catch {
      return [];
    }
  });
  // Thinking level per model (the model menu); only reasoning models get the control, "auto" sends nothing
  const [thinkingByModel, setThinkingByModel] = useState<Record<string, ThinkingLevel>>(loadThinking);
  const providerBaseUrl = providers.find((x) => (x.id || "env") === (providerId || "env"))?.baseUrl;
  const thinkingOptions = useMemo(
    () => (model.trim() ? thinkingLevels(model, providerBaseUrl) : null),
    [model, providerBaseUrl]
  );
  const currentThinkingKey = thinkingKey(providerId, model);
  const savedThinking = thinkingByModel[currentThinkingKey];
  const thinkingLevel: ThinkingLevel = savedThinking && thinkingOptions?.includes(savedThinking) ? savedThinking : "auto";
  const setThinking = useCallback(
    (level: ThinkingLevel) => setThinkingByModel((prev) => withThinking(prev, currentThinkingKey, level)),
    [currentThinkingKey]
  );
  // Workspace access mode of the current chat; the last picked mode is the default for new chats.
  const [accessMode, setAccessMode] = useState<AccessMode>(() => loadAccessMode());
  // Mode of the chat box (Shift+Tab): Agent (default) · Rencana = research + propose a plan ("Jalankan" goes back
  // to Agent) · Desain = design on the Kanvas
  const [chatMode, setChatMode] = useState<ChatMode>("agent");
  const chatModeRef = useRef<ChatMode>("agent");
  chatModeRef.current = chatMode;
  const [design, setDesignState] = useState<DesignOptions>(() => loadDesign());
  const setDesign = useCallback((d: DesignOptions) => {
    setDesignState(d);
    saveDesign(d);
  }, []);
  // Kanvas next to the chat (saved per chat), full screen, and the project the agent just wrote into
  const [kanvasOpen, setKanvasOpen] = useState(false);
  const [kanvasFull, setKanvasFull] = useState(false);
  const [kanvasFocus, setKanvasFocus] = useState<{ slug: string; seq: number } | null>(null);
  const [kanvasChatW, setKanvasChatW] = useState(() => {
    const v = Number(localStorage.getItem("raffia.kanvasChatW"));
    return Number.isFinite(v) && v >= 320 ? v : 420;
  });
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [streaming, setStreaming] = useState(false);
  // Older messages are being summarized (near the context limit, or "Summarize now")
  const [compacting, setCompacting] = useState(false);
  /** Summarizing in pieces: how far it is (shown in the working line) */
  const [compactProgress, setCompactProgress] = useState<{ done: number; total: number } | null>(null);
  /** Near the context limit with "Tanya dulu" on: the chat whose older messages may be summarized / left out */
  const [compactAskId, setCompactAskId] = useState<string | null>(null);
  /** The chosen model's context window (learned per model by the server) */
  const [modelWindow, setModelWindow] = useState<number | null>(null);
  /** /goal: the latest state seen in a stream, and the next round waiting to be sent once the reply ended */
  const [goalView, setGoalView] = useState<{ convId: string; goal: GoalState; checking?: boolean; note?: string } | null>(null);
  const [goalNext, setGoalNext] = useState<{ convId: string; prompt: string } | null>(null);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  // Messages typed while the agent works ("Antre"), per session: they go out one by one when the reply ends
  // Kept across a restart; what was waiting then waits for "Kirim" again (nothing goes out by itself)
  const [queues, setQueues] = useState<Queues>(() => loadQueues());
  const queuesRef = useRef(queues);
  queuesRef.current = queues;
  useEffect(() => saveQueues(queues), [queues]);
  // Sessions whose queue waits for "Kirim" (the reply was stopped, failed, or ended while another chat was open)
  const [heldQueues, setHeldQueues] = useState<Record<string, true>>(() => heldAfterRestart(queuesRef.current));
  // A reply ended normally: the next waiting message of this session goes out
  const [drainFor, setDrainFor] = useState<string | null>(null);
  // "Arahkan sekarang" of the running reply: handed to the agent (sent) and read by it (read)
  const steerRef = useRef<SteerState>({ sent: [], read: [], ended: true });
  const [steering, setSteering] = useState<string[]>([]);

  // ---------- Persisted preferences ----------
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute("content", theme === "light" ? "#fcfbfc" : "#0c0e13");
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    localStorage.setItem(ACCENT_KEY, accent);
    applyAccentIcons(accent);
  }, [accent]);

  const [fullAccessAsk, setFullAccessAsk] = useState(false);
  const changeAccessMode = useCallback((m: AccessMode) => {
    if (m === "danger-full-access" && !fullAccessAcknowledged()) {
      setFullAccessAsk(true);
      return;
    }
    setAccessMode(m);
    saveAccessMode(m);
  }, []);

  useEffect(() => {
    if (lastSeen) localStorage.setItem(LAST_SEEN_KEY, JSON.stringify(lastSeen));
  }, [lastSeen]);

  useEffect(() => {
    if (!toast) return;
    // Longer messages stay up longer (about 45 ms per character, at least 2.2 s)
    const t = setTimeout(() => setToast(null), Math.max(2200, toast.length * 45));
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!undoToast) return;
    const t = setTimeout(() => setUndoToast(null), 6000);
    return () => clearTimeout(t);
  }, [undoToast]);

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

  const applyModel = useCallback((nextModel: string, nextProvider = "") => {
    const trimmed = nextModel.trim();
    setModel(trimmed);
    setProviderId(nextProvider);
    localStorage.setItem("raffia.model", trimmed);
    localStorage.setItem("raffia.provider", nextProvider);
    if (trimmed) {
      setRecentModels((prev) => {
        const next = [
          { providerId: nextProvider, model: trimmed },
          ...prev.filter((r) => !(r.model === trimmed && r.providerId === nextProvider)),
        ].slice(0, 12);
        localStorage.setItem("raffia.recentModels", JSON.stringify(next));
        return next;
      });
    }
  }, []);

  const openSettings = useCallback((tab: SettingsTab = "general", builtin?: BuiltinId) => {
    setSettingsTab(tab);
    setSettingsBuiltin(builtin);
    setSettingsOpen(true);
  }, []);

  const markSeen = useCallback((id: string) => {
    setLastSeen((prev) => ({ ...(prev ?? {}), [id]: Date.now() }));
  }, []);

  // ---------- Data loading ----------
  const refresh = useCallback(async () => {
    if (isNativeApp() && !getServerUrl()) return;
    try {
      const [f, c] = await Promise.all([listFolders(), listConversations(null)]);
      setFolders(f);
      setConversations(c);
      setServerError(null);
      // Results of scheduled tasks ("⏰ …") that appeared since the last refresh
      const known = knownIdsRef.current;
      if (known) {
        for (const conv of c) {
          if (known.has(conv.id) || !conv.title.startsWith("⏰") || conv.silent) continue;
          setToast(t("Hasil tugas terjadwal: {title}", { title: conv.title.replace(/^⏰\s*/, "") }));
          notify({ title: t("Raffia · tugas terjadwal selesai"), body: conv.title.replace(/^⏰\s*/, ""), sessionId: conv.id, tag: conv.id });
        }
      }
      knownIdsRef.current = new Set(c.map((conv) => conv.id));
      // First run: baseline every session as "seen" so nothing shows as unread
      setLastSeen((prev) => {
        if (prev) return prev;
        const base: Record<string, number> = {};
        for (const conv of c) base[conv.id] = conv.updatedAt;
        return base;
      });
    } catch (e: unknown) {
      setServerError((e as Error)?.message ?? t("Tidak dapat terhubung ke server"));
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
      if (cfg.model && !localStorage.getItem("raffia.model")) applyModel(cfg.model);
    } catch (e: unknown) {
      setServerConfig(null);
      setServerError((e as Error)?.message ?? t("Gagal memuat konfigurasi server"));
    }
  }, [applyModel]);

  const loadProviders = useCallback(async () => {
    if (isNativeApp() && !getServerUrl()) {
      setProviders([]);
      return;
    }
    try {
      setProviders(await listProviders());
    } catch {
      setProviders([]);
    }
  }, []);

  useEffect(() => {
    refresh();
    loadRuntimeConfig();
    loadProviders();
  }, [refresh, loadRuntimeConfig, loadProviders, serverUrl, authToken]);

  // Settings changed from chat (manage_provider / change_setting): applied here, lists loaded again
  const configEffectRef = useRef<(c: ConfigEffect) => void>(() => undefined);
  configEffectRef.current = (c: ConfigEffect) => {
    if (c.refresh?.includes("providers")) void loadProviders();
    if (c.refresh?.includes("config")) void loadRuntimeConfig();
    for (const ch of c.client ?? []) {
      if (ch.key === "model") applyModel(ch.model, ch.providerId);
      else if (ch.key === "language") setLangPref(ch.value);
      else if (ch.key === "theme") setTheme(ch.value);
      else if (ch.key === "accessMode") changeAccessMode(ch.value);
      else if (ch.key === "autoOpen") setAutoOpen(ch.value);
      else if (ch.key === "notify") setNotifyEnabled(ch.value);
    }
  };

  // Pick up chats created in the background (scheduled tasks, other devices)
  useEffect(() => {
    const t = setInterval(() => refresh(), 45_000);
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // Desktop app: "new version available" (the server checks GitHub Releases every 6 h).
  // Phone app: it asks GitHub itself for its own APK, so it needs no PC connection.
  useEffect(() => {
    if (isNativeApp() && !isPhoneApp() && !getServerUrl()) return;
    let alive = true;
    const load = () =>
      getUpdateInfo()
        .then((u) => alive && setUpdate(u))
        .catch(() => undefined);
    load();
    const first = setTimeout(load, 20_000); // the first check runs in the background
    const t = setInterval(load, 60 * 60 * 1000);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(t);
    };
  }, [serverUrl, authToken]);

  // Phone app with "Install updates automatically": fetch the new APK in the background; the banner then offers
  // Install (Android always asks before it installs, so the last tap stays with the user)
  useEffect(() => {
    if (phone && update) void autoDownloadUpdate(update);
  }, [phone, update]);

  const handleSaveConnection = useCallback((nextUrl: string, nextToken: string) => {
    saveConnectionSettings(nextUrl, nextToken);
    knownIdsRef.current = null; // another server: its existing chats are not "new"
    setServerUrl(getServerUrl());
    setAuthToken(getAuthToken());
    setActiveId(null);
    setMessages([]);
  }, []);

  const closeSidebarOnMobile = () => {
    if (window.innerWidth <= MOBILE_BP) setSidebarOpen(false);
  };

  const selectConversation = useCallback(
    async (id: string) => {
      if (streaming && activeIdRef.current !== id) {
        abortRef.current?.abort();
      }
      setGoalNext(null);
      setActiveId(id);
      setLiveActivities([]);
      setConfirmPrompt(null);
      setAutoApproved(null);
      markSeen(id);
      if (window.location.hash !== `#/s/${id}`) {
        history.replaceState(null, "", `#/s/${id}`);
      }
      try {
        const loaded = await getConversationMessages(id);
        setMessages(loaded);
      } catch {
        setMessages([]);
      }
      // same render batch as setMessages: the thread treats these as history (no entrance animation)
      setLoadSeq((n) => n + 1);
      closeSidebarOnMobile();
    },
    [markSeen, streaming]
  );

  // Deep link: #/s/<conversationId>
  useEffect(() => {
    const id = sessionIdFromHash();
    if (id) selectConversation(id);
    const onHash = () => {
      const next = sessionIdFromHash();
      if (next && next !== activeIdRef.current) selectConversation(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const newChat = useCallback((folderId: string | null = null) => {
    abortRef.current?.abort();
    setGoalNext(null);
    setStreaming(false);
    setStreamingId(null);
    setConfirmPrompt(null);
    setAutoApproved(null);
    setLiveActivities([]);
    setSelectedFolderId(folderId);
    setActiveId(null);
    setMessages([]);
    setAccessMode(loadAccessMode());
    history.replaceState(null, "", window.location.pathname + window.location.search);
    if (window.innerWidth <= MOBILE_BP) setSidebarOpen(false);
  }, []);

  const [launcherOpen, setLauncherOpen] = useState(false);
  const [splitPaneIds, setSplitPaneIds] = useState<string[]>([]);
  const [sshTargets, setSshTargets] = useState<SshTarget[]>([]);
  const isLauncherWindow = useMemo(
    () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("launcher") === "1",
    []
  );
  useEffect(() => {
    listSshTargets().then(setSshTargets).catch(() => {});
  }, [settingsOpen]);

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
    setGoalNext(null);
    setGoalView((g) =>
      g && g.convId === activeIdRef.current && g.goal.status === "running"
        ? { convId: g.convId, goal: { ...g.goal, status: "paused", updatedAt: Date.now() }, note: t("dihentikan") }
        : g
    );
    setStreaming(false);
    setStreamingId(null);
    setConfirmPrompt(null);
    setAutoApproved(null);
    setAskPrompt(null);
  }, []);

  const renameConversation = async (id: string, title: string) => {
    // Show the new name right away; the list refresh confirms it
    setConversations((list) => list.map((c) => (c.id === id ? { ...c, title } : c)));
    try {
      await updateConversation(id, { title });
    } catch (e) {
      setToast((e as Error)?.message || t("Gagal mengganti nama sesi"));
    }
    refresh();
  };

  const pinConversation = async (id: string, pinned: boolean) => {
    // Move it right away; the list refresh brings the saved pin time
    setConversations((list) => list.map((c) => (c.id === id ? { ...c, pinnedAt: pinned ? c.pinnedAt ?? Date.now() : null } : c)));
    try {
      await updateConversation(id, { pinned });
    } catch (e) {
      setToast((e as Error)?.message || (pinned ? t("Gagal menyematkan sesi") : t("Gagal melepas sematan")));
    }
    refresh();
  };

  const removeConversation = async (id: string) => {
    // A session that's still working is stopped first, then deleted
    if (streamingId === id) stopStreaming();
    try {
      await deleteConversation(id);
    } catch (e) {
      setToast((e as Error)?.message || t("Gagal menghapus sesi"));
      return;
    }
    setQueues((q) => {
      if (!q[id]) return q;
      const next = { ...q };
      delete next[id];
      return next;
    });
    if (activeId === id) newChat(null);
    setToast(t("Sesi dihapus"));
    refresh();
  };

  const handleConfirm = useCallback(async (id: string, approved: boolean, all = false, remember = false) => {
    setConfirmPrompt(null);
    try {
      await respondConfirmation(id, approved, all, remember);
      if (remember) setToast(t("Tersimpan: agent tidak bertanya lagi di situs ini"));
      // "Approve all": the rest of this reply goes without asking (the bar shows it, with "Cancel")
      // (an auto-approval may already have been counted before this answer came back: keep that count)
      if (all) setAutoApproved((n) => n ?? 0);
    } catch (e) {
      // The request ran out (60 s) or the reply ended: the agent already moved on without it
      if (all) setToast((e as Error)?.message || t("Permintaan izin ini sudah kedaluwarsa."));
    }
  }, []);

  const cancelAuto = useCallback(async () => {
    setAutoApproved(null);
    if (streamingId) await cancelAutoApprove(streamingId).catch(() => {});
  }, [streamingId]);

  const handleAsk = useCallback(async (id: string, body: AskResponse) => {
    setAskPrompt(null);
    try {
      await respondAsk(id, body);
    } catch {
      // expired: the agent already went on without the answer
    }
  }, []);

  const appendToLastAssistant = (text: string) =>
    setMessages((prev) => {
      const copy = [...prev];
      const last = copy[copy.length - 1];
      if (last && last.role === "assistant") {
        const prefix = last.content ? "\n\n" : "";
        copy[copy.length - 1] = { ...last, content: `${last.content}${prefix}${text}` };
      }
      return copy;
    });

  // ---------- Send ----------
  /** Sends the composer's text, or `override` (e.g. the "Continue" button) without touching the composer. */
  const send = useCallback(async (
    override?: string,
    extra?: {
      planTasks?: string[];
      attachments?: Attachment[];
      /** "Edit" on a sent message: it replaces that turn */
      edit?: { turnId: number; restoreFiles: boolean };
      /** #30: retry a turn with another model without changing the chat's active model */
      retryTurn?: { turnId: number; model: string; providerId: string };
      /** #7: dedicated read-only AI bug review pass over uncommitted changes */
      codeReview?: boolean;
      /** Send in this mode (the chat box's mode was just switched and is not in this closure yet) */
      mode?: ChatMode;
      /** Kanvas Jadikan website / aplikasi: a note for the model */
      kanvasBuild?: KanvasBuild;
      /** /goal: this message starts a goal */
      goal?: GoalStart;
      /** #19 Quick launcher: start a brand-new conversation regardless of current activeId */
      freshSession?: boolean;
    }
  ) => {
    const fromComposer = override === undefined;
    const rawText = (fromComposer ? input : override).trim();
    const reviewSlash = fromComposer ? /^\/(periksa|review)(?:\s+([\s\S]*))?$/i.exec(rawText) : null;
    const isCodeReview = Boolean(extra?.codeReview || reviewSlash);
    const text = reviewSlash
      ? reviewSlash[2]?.trim()
        ? `🔍 ${reviewSlash[2].trim()}`
        : `🔍 ${t("Periksa ulang perubahan yang belum di-commit")}`
      : rawText;
    const retry = extra?.retryTurn;
    const sendModel = (retry ? retry.model : model).trim();
    const sendProviderId = retry ? retry.providerId : providerId;
    const currentAttachments = fromComposer ? [...attachments] : (extra?.attachments ?? []);
    if (!retry && !text && currentAttachments.length === 0) return;
    if (!sendModel) return;

    const fresh = extra?.freshSession === true;
    if (fresh) {
      abortRef.current?.abort();
      setGoalNext(null);
      activeIdRef.current = null;
      setActiveId(null);
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    const baseActiveId = fresh ? null : activeId;

    if (fromComposer) {
      setInput("");
      setAttachments([]);
    }
    setStreaming(true);
    setLiveActivities([]);
    setConfirmPrompt(null);
    setAutoApproved(null);
    const steer: SteerState = { sent: [], read: [], ended: false };
    steerRef.current = steer;
    setSteering([]);
    let failed = false;
    let goalSkipDoneNotify = false;
    // Notifications are asked for once, inside this click (browsers only allow the question after a user action)
    if (notifyEnabled() && !askedNotify) {
      askedNotify = true;
      void requestNotifyPermission();
    }

    const activeConv = baseActiveId ? conversations.find((c) => c.id === baseActiveId) : undefined;
    /** Chat title and the reply so far, for the "Raffia is done" notification */
    let convTitle = activeConv?.title ?? "";
    let replyText = "";
    const targetFolderId = activeConv ? activeConv.folderId : selectedFolderId;

    const displayUserText =
      text + (currentAttachments.length ? `\n\n📎 ${currentAttachments.map((a) => a.name).join(", ")}` : "");
    const edit = extra?.edit;
    setMessages((prev) => {
      if (fresh) {
        return [{ role: "user", content: displayUserText.trim() }, { role: "assistant", content: "" }];
      }
      if (retry) {
        const cut = prev.findIndex((m) => m.role === "user" && !m.steered && m.turnId === retry.turnId);
        if (cut >= 0) {
          const turnSlice = prev.slice(cut + 1);
          const nextUser = turnSlice.findIndex((m) => m.role === "user" && !m.steered);
          const turnMsgs = nextUser >= 0 ? turnSlice.slice(0, nextUser) : turnSlice;
          const prevAsst = [...turnMsgs].reverse().find((m) => m.role === "assistant");
          const priorAlts = prevAsst?.altReplies ?? [];
          const altReplies = prevAsst?.content.trim()
            ? [
                ...priorAlts,
                {
                  content: prevAsst.content,
                  model: prevAsst.replyModel ?? model.trim(),
                  ...(typeof prevAsst.workedMs === "number" ? { workedMs: prevAsst.workedMs } : {}),
                  createdAt: Date.now(),
                },
              ]
            : priorAlts.length > 0
              ? priorAlts
              : undefined;
          // Clear turnId on the retried user row so the SSE `turn` event stores the fresh DB row id
          const userMsg = { ...prev[cut], turnId: undefined };
          return [
            ...prev.slice(0, cut),
            userMsg,
            { role: "assistant", content: "", replyModel: sendModel, ...(altReplies ? { altReplies } : {}) },
          ];
        }
      }
      // An edited message takes the place of its turn: the chat from there on goes
      const cut = edit ? prev.findIndex((m) => m.role === "user" && !m.steered && m.turnId === edit.turnId) : -1;
      return [...(cut >= 0 ? prev.slice(0, cut) : prev), { role: "user", content: displayUserText.trim() }, { role: "assistant", content: "" }];
    });
    let editStarted = false;

    const controller = new AbortController();
    abortRef.current = controller;
    const sentThinkingKey = currentThinkingKey;
    const turnActivities: ToolActivity[] = [];
    const startedAt: number[] = [];
    const callIds: (string | undefined)[] = [];
    let convId: string | null = baseActiveId;
    setStreamingId(baseActiveId);

    try {
      const stream = streamChat({
        message: text || "retry",
        model: sendModel,
        providerId: sendProviderId || undefined,
        conversationId: baseActiveId ?? undefined,
        folderId: targetFolderId,
        accessMode,
        attachments: currentAttachments,
        // Plan mode researches and proposes a plan; "Jalankan" sends the approved tasks instead
        ...(isCodeReview
          ? { codeReview: true }
          : extra?.planTasks?.length
            ? { planTasks: extra.planTasks }
            : !retry && (extra?.mode ?? chatMode) === "plan"
              ? { plan: true }
              : !retry && (extra?.mode ?? chatMode) === "design"
                ? { design: designRequest(design) }
                : {}),
        ...(extra?.kanvasBuild ? { kanvasBuild: extra.kanvasBuild } : {}),
        ...(extra?.goal ? { goal: extra.goal } : {}),
        ...(thinkingLevel !== "auto" && !retry ? { thinking: thinkingLevel } : {}),
        ...(edit ? { edit } : {}),
        ...(retry ? { retryTurn: { turnId: retry.turnId } } : {}),
        signal: controller.signal,
      });

      for await (const ev of stream) {
        if (ev.type === "conversation") {
          convId = ev.conversation.id;
          convTitle = ev.conversation.title;
          setStreamingId(convId);
          // Messages queued before a new chat had its session move along with it
          if (baseActiveId === null) {
            const id = convId;
            setQueues((q) => moveQueue(q, NEW_CHAT_KEY, id));
          }
          if (activeIdRef.current === null || activeIdRef.current === convId) {
            setActiveId(convId);
            history.replaceState(null, "", `#/s/${convId}`);
          }
          setConversations((prev) => [ev.conversation, ...prev.filter((c) => c.id !== ev.conversation.id)]);
        } else if (ev.type === "edit") {
          editStarted = true;
          if (ev.failed.length) {
            setToast(t("{n} file gagal dikembalikan: {path}", { n: ev.failed.length, path: `${ev.failed[0].path} (${ev.failed[0].error})` }));
          } else if (ev.restored) {
            setToast(t("{n} file dikembalikan", { n: ev.restored }));
          }
        } else if (ev.type === "turn") {
          // Tag the sent message with its stored id (the "Restore" button finds its turn by it).
          // Opening another session aborts the stream, so the open chat is this one.
          setMessages((prev) => {
            const i = prev.map((m) => m.role).lastIndexOf("user");
            if (i < 0 || prev[i].turnId !== undefined) return prev;
            const copy = [...prev];
            copy[i] = { ...copy[i], turnId: ev.turnId };
            return copy;
          });
        } else if (ev.type === "steered") {
          // The agent read an "Arahkan sekarang" message: the steps so far stay on the reply above it,
          // the message shows as the user's, and the rest of the reply goes below it
          steer.read.push(ev.text);
          setSteering(unreadSteers(steer.sent, steer.read));
          const doneSteps = [...turnActivities];
          turnActivities.length = 0;
          callIds.length = 0;
          startedAt.length = 0;
          setLiveActivities([]);
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant" && doneSteps.length) {
              copy[copy.length - 1] = { ...last, activities: [...(last.activities ?? []), ...doneSteps] };
            }
            return [...copy, { role: "user", content: ev.text, steered: true }, { role: "assistant", content: "" }];
          });
        } else if (ev.type === "token") {
          replyText = (replyText + ev.text).slice(-400);
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") {
              copy[copy.length - 1] = { ...last, content: last.content + ev.text };
            }
            return copy;
          });
        } else if (ev.type === "tool_call") {
          if (ev.name === "terminal" && (ev.args?.action === "run" || ev.args?.action === "write")) {
            setTerminalRequest((prev) => ({ id: typeof ev.args?.id === "string" ? ev.args.id : undefined, seq: (prev?.seq ?? 0) + 1 }));
            if (window.innerWidth > MOBILE_BP) setRightOpen(true);
          }
          turnActivities.push({ name: ev.name, args: ev.args ?? {}, status: "running" });
          callIds.push(ev.callId);
          startedAt.push(performance.now());
          setLiveActivities([...turnActivities]);
        } else if (ev.type === "tool_result") {
          // Parallel tool calls: several tool_call events arrive before their results, so match by callId.
          let i = ev.callId ? callIds.lastIndexOf(ev.callId) : -1;
          if (i < 0) i = turnActivities.findIndex((a) => a.status === "running");
          if (i < 0) i = turnActivities.length - 1;
          const last = turnActivities[i];
          if (last) {
            turnActivities[i] = {
              ...last,
              output: ev.images ? `${ev.output}\n${t("[{n} gambar dikirim ke model]", { n: ev.images })}` : ev.output,
              status: "done",
              durationMs: Math.round(performance.now() - (startedAt[i] ?? performance.now())),
              // Full file texts are only for code editors (ACP): keep the hunks
              ...(ev.diffs?.length ? { diffs: ev.diffs.map(({ oldText: _o, newText: _n, ...d }) => d) } : {}),
              ...(ev.outcome ? { outcome: ev.outcome } : {}),
              ...(ev.sub ? { sub: ev.sub } : {}),
            };
          }
          // An API key typed in chat was saved: masked in the chat from now on
          if (ev.masked?.length) {
            const masked = ev.masked;
            for (let k = 0; k < turnActivities.length; k++) turnActivities[k] = maskActivity(turnActivities[k], masked);
            setMessages((prev) => prev.map((m) => (m.role === "user" && masked.some((x) => m.content.includes(x.find)) ? { ...m, content: maskText(m.content, masked) } : m)));
          }
          if (ev.config) configEffectRef.current(ev.config);
          setLiveActivities([...turnActivities]);
          // A file changed: the file open in the panel (e.g. a website preview) reloads right away
          if (ev.diffs?.length) setFileTick((n) => n + 1);
          // The agent wrote into a Kanvas project: show it (Desain mode also opens the Kanvas)
          const designed = (ev.diffs ?? []).map((d) => projectOfPath(d.kind === "move" && d.newPath ? d.newPath : d.path)).find(Boolean);
          if (designed && (activeIdRef.current === null || activeIdRef.current === convId)) {
            setKanvasFocus((f) => ({ slug: designed, seq: (f?.seq ?? 0) + 1 }));
            if (chatModeRef.current === "design" && window.innerWidth > 1100) setKanvasOpen(true);
          }
        } else if (ev.type === "subagent_progress") {
          // A subagent took a step: its row shows the count and what it does now
          const i = callIds.lastIndexOf(ev.callId);
          const a = i >= 0 ? turnActivities[i] : undefined;
          if (a && a.status === "running") {
            turnActivities[i] = { ...a, sub: { steps: ev.steps, ...(ev.current ? { current: ev.current } : {}), ...(ev.model ? { model: ev.model } : {}) } };
            setLiveActivities([...turnActivities]);
          }
        } else if (ev.type === "shared_files") {
          // Another chat changed the same files shortly before: warning under this reply
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") copy[copy.length - 1] = { ...last, sharedFiles: ev.files };
            return copy;
          });
        } else if (ev.type === "confirm_request") {
          setConfirmPrompt({ id: ev.id, tool: ev.tool, action: ev.action, args: ev.args, reason: ev.reason, diffs: ev.diffs, remember: ev.remember, yesNo: ev.yesNo });
          notify({ title: t("Raffia butuh persetujuanmu"), body: ev.action || convTitle, sessionId: convId ?? undefined, tag: `ask-${convId}`, channelName: t("Chat") });
        } else if (ev.type === "browser_view") {
          setBrowserView({ tool: ev.tool, data: ev.data, mimeType: ev.mimeType, caption: ev.caption, url: ev.url, at: Date.now(), conversationId: convId });
        } else if (ev.type === "confirm_auto") {
          setAutoApproved((n) => (n ?? 0) + 1);
        } else if (ev.type === "confirm_expired") {
          // Not answered in time: the agent already took it as "no", so the card goes away
          setConfirmPrompt((p) => (p && p.id === ev.id ? null : p));
        } else if (ev.type === "goal") {
          if (convId) {
            setGoalView({ convId, goal: ev.goal, checking: ev.checking, note: ev.note });
            if (ev.prompt) {
              setGoalNext({ convId, prompt: ev.prompt });
              goalSkipDoneNotify = true;
            }
            if (!ev.checking && ev.goal.status === "done") {
              goalSkipDoneNotify = true;
              notify({ title: t("Target tercapai"), body: ev.goal.text, sessionId: convId, tag: `goal-${convId}`, channelName: t("Chat") });
            }
          }
        } else if (ev.type === "ask_request") {
          setAskPrompt({ id: ev.id, questions: ev.questions });
          notify({ title: t("Raffia bertanya"), body: ev.questions[0]?.question ?? convTitle, sessionId: convId ?? undefined, tag: `ask-${convId}`, channelName: t("Chat") });
        } else if (ev.type === "compact") {
          setCompacting(ev.status === "start" || ev.status === "progress");
          setCompactProgress(ev.status === "progress" && ev.total && ev.total > 1 ? { done: ev.done ?? 0, total: ev.total } : null);
          if (ev.status === "ask") {
            if (convId) setCompactAskId(convId);
          } else if (ev.status === "done" && ev.fromTurnId !== undefined) {
            setCompactAskId(null);
            // The marker moves to the first message the model still sees word for word
            const from = ev.fromTurnId;
            const chars = ev.summaryChars ?? 0;
            const dropped = !!ev.dropped && !ev.droppedAll;
            const marker = { compactedBefore: chars, compactDropped: dropped || undefined, compactDroppedAll: ev.droppedAll || undefined, compactCount: ev.count };
            const cleared = { compactedBefore: undefined, compactDropped: undefined, compactDroppedAll: undefined, compactCount: undefined };
            setMessages((prev) => prev.map((m) => (m.turnId === from ? { ...m, ...marker } : m.compactedBefore !== undefined ? { ...m, ...cleared } : m)));
            if (ev.droppedAll) {
              /* the marker says it */
            } else if (ev.dropped) setToast(t("Sebagian pesan lama gagal diringkas dan dilepas dari ingatan model: {reason}", { reason: ev.message ?? "?" }));
            else if (ev.message) setToast(t("Sebagian pesan lama belum bisa diringkas: {reason}", { reason: ev.message }));
          } else if (ev.status === "failed") {
            setToast(t("Gagal meringkas percakapan, lanjut tanpa ringkasan: {reason}", { reason: ev.message ?? "?" }));
          }
        } else if (ev.type === "limit") {
          // The reply stopped at the tool-step limit: offer "Continue" under it
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") {
              copy[copy.length - 1] = { ...last, stoppedAtLimit: true, ...(ev.done ? { limitDone: true } : {}) };
            }
            return copy;
          });
        } else if (ev.type === "usage") {
          // New token totals of this session (the row under the chat box)
          const total = ev.total;
          if (total && convId) {
            const id = convId;
            setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, usage: total } : c)));
          }
        } else if (ev.type === "files") {
          setMessages((prev) => {
            const copy = prev.map((m, idx) =>
              idx < prev.length - 1 && m.checks?.items.some((it) => !it.stale)
                ? { ...m, checks: { ...m.checks, items: m.checks.items.map((it) => (it.stale ? it : { ...it, stale: true })) } }
                : m
            );
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant")
              copy[copy.length - 1] = { ...last, ...(ev.files.length ? { files: ev.files } : {}), ...(ev.changes ? { fileChanges: ev.changes } : {}) };
            return copy;
          });
          setFileTick((n) => n + 1);
          // Show the main result in the right panel (Settings → General can turn this off)
          const pick = autoOpenEnabled() && activeIdRef.current === convId ? pickResultFile(ev.files) : null;
          if (pick) openInPanel(pick, window.innerWidth > PANEL_BP);
        } else if (ev.type === "plan_progress") {
          // Carrying out an approved plan: tick the tasks off on the reply
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") copy[copy.length - 1] = { ...last, planProgress: { tasks: ev.tasks, done: ev.done } };
            return copy;
          });
        } else if (ev.type === "worked") {
          // "Worked for …" under the reply
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") copy[copy.length - 1] = { ...last, workedMs: ev.ms };
            return copy;
          });
        } else if (ev.type === "checks") {
          // #29: verification summary card under the reply
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") copy[copy.length - 1] = { ...last, checks: ev.checks };
            return copy;
          });
        } else if (ev.type === "reply_meta") {
          // #30 / #31: record which model produced this reply (used by version switcher)
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") {
              copy[copy.length - 1] = {
                ...last,
                replyModel: ev.replyModel,
                ...(ev.altReplies ? { altReplies: ev.altReplies } : {}),
              };
            }
            return copy;
          });
        } else if (ev.type === "thought") {
          // "Berpikir 5 dtk" above the reply: the model's thinking time, added up over its steps
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") copy[copy.length - 1] = { ...last, thoughtMs: (last.thoughtMs ?? 0) + ev.ms };
            return copy;
          });
        } else if (ev.type === "instructions") {
          const key = convId ?? "";
          const files = ev.files.join(", ");
          if (toldInstructions.get(key) !== files) {
            toldInstructions.set(key, files);
            setToast(t("Mengikuti petunjuk proyek: {files}", { files }));
          }
        } else if (ev.type === "notice") {
          // The model refused the thinking level: the reply came without it, and the menu goes back to "Otomatis"
          if (ev.code === "thinking_unsupported") {
            setToast(t("Model ini tidak mendukung tingkat berpikir, jadi dikirim tanpa pengaturan itu."));
            setThinkingByModel((prev) => withThinking(prev, sentThinkingKey, "auto"));
          }
          // Kendali PC stopped with the shortcut (Ctrl+Alt+Shift+Backspace) while the agent operated an app
          if (ev.code === "pc_stopped") setToast(t("Kendali PC dihentikan. Agent tidak akan klik atau ketik lagi."));
          // A key hit its limit or was refused: the same model goes on with the provider's next key
          if (ev.code === "key_switched") setToast(t("Pindah ke key \"{label}\" (key sebelumnya kena batas atau ditolak). Modelnya tetap sama.", { label: ev.label }));
        } else if (ev.type === "error") {
          failed = true;
          appendToLastAssistant(`⚠️ ${ev.message}`);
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
        failed = true;
        if (edit && !editStarted) {
          // The edit was refused before anything changed: show the chat as it is
          setToast((e as Error)?.message ?? String(e));
          void reloadMessages();
        } else {
          appendToLastAssistant(`⚠️ ${(e as Error)?.message ?? String(e)}`);
        }
      }
    } finally {
      // "Arahkan sekarang" the agent didn't get to read goes back to the front of the queue: nothing is lost
      steer.ended = true;
      const queueKey = convId ?? NEW_CHAT_KEY;
      const unread = unreadSteers(steer.sent, steer.read);
      steer.read = unreadSteers(steer.read, steer.sent);
      steer.sent = [];
      setSteering([]);
      const requeue = (texts: string[]) => {
        if (texts.length) setQueues((q) => prepend(q, queueKey, texts.map((x) => queuedMessage(x))));
      };
      if (controller.signal.aborted && unread.length && convId) {
        // Stopped: the agent may have read a steering message right before the stop without its event arriving.
        // Ask the server what it stored, so that message doesn't show twice (in the chat and back in the queue).
        if (queueOf(queuesRef.current, queueKey).length) setHeldQueues((h) => ({ ...h, [queueKey]: true }));
        void (async () => {
          let left = unread;
          try {
            await new Promise((r) => setTimeout(r, 600));
            const stored = await getConversationMessages(convId);
            left = unreadSteers(unread, steeredInLastTurn(stored));
            // Show it in the chat — unless a new reply started meanwhile (it has its own messages on screen)
            if (left.length < unread.length && activeIdRef.current === convId && abortRef.current === controller) {
              setMessages(stored);
              setLoadSeq((n) => n + 1);
            }
          } catch {
            /* server unreachable: keep everything in the queue (nothing is lost) */
          }
          requeue(left);
          if (left.length) setHeldQueues((h) => ({ ...h, [queueKey]: true }));
        })();
      } else {
        requeue(unread);
        // Done (or stopped by an error) while nobody looks: say so — not when the user pressed Stop, nor when
        // the next queued message or /goal round goes out right away (and "Target tercapai" already notified)
        if (!controller.signal.aborted && !goalSkipDoneNotify && !queueOf(queuesRef.current, queueKey).length) {
          const reply = replyText.replace(/[#*`>_~|]/g, "").replace(/\s+/g, " ").trim();
          notify({
            title: failed ? t("Raffia berhenti karena ada masalah") : t("Raffia selesai"),
            body: [convTitle, reply.length > 140 ? `…${reply.slice(-140)}` : reply].filter(Boolean).join(" — ") || t("Balasan sudah siap."),
            sessionId: convId ?? undefined,
            tag: `done-${convId}`,
            channelName: t("Chat"),
          });
        }
        if (controller.signal.aborted || failed) {
          // Stopped or failed: the queue waits for "Kirim"
          if (unread.length || queueOf(queuesRef.current, queueKey).length) setHeldQueues((h) => ({ ...h, [queueKey]: true }));
        } else {
          setDrainFor(queueKey);
        }
      }
      setStreaming(false);
      setStreamingId(null);
      setConfirmPrompt(null);
      setAutoApproved(null);
      setAskPrompt(null);
      setCompacting(false);
      setCompactProgress(null);
      if (convId && activeIdRef.current === convId) markSeen(convId);
      setRefreshToken((t) => t + 1);
      refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, attachments, model, providerId, activeId, selectedFolderId, conversations, accessMode, chatMode, design, thinkingLevel, currentThinkingKey, refresh, markSeen]);

  // ---------- Queue ("Antre") and steering ("Arahkan sekarang") ----------
  const queueKey = activeId ?? NEW_CHAT_KEY;
  const holdQueue = useCallback((key: string) => setHeldQueues((h) => (h[key] ? h : { ...h, [key]: true })), []);

  // A reply ended normally: the next waiting message goes out (with the Plan / access mode active now)
  useEffect(() => {
    if (!drainFor || streaming || confirmPrompt || askPrompt) return;
    const key = drainFor;
    setDrainFor(null);
    if (heldQueues[key]) return;
    const next = takeFirst(queues, key);
    if (!next) return;
    // Another chat is open now, or no model: it waits for "Kirim" there
    if ((activeId ?? NEW_CHAT_KEY) !== key || !model.trim()) return holdQueue(key);
    setQueues(next.rest);
    void send(next.item.text, { attachments: next.item.attachments });
  }, [drainFor, streaming, confirmPrompt, askPrompt, heldQueues, queues, activeId, model, send, holdQueue]);

  // An emptied queue isn't held anymore
  useEffect(() => {
    setHeldQueues((h) => {
      const stale = Object.keys(h).filter((k) => !queues[k]?.length);
      if (!stale.length) return h;
      const next = { ...h };
      for (const k of stale) delete next[k];
      return next;
    });
  }, [queues]);

  /** Puts a message at the front of the queue (steering that couldn't be handed over) */
  const requeueFront = useCallback(
    (key: string, text: string) => {
      setQueues((q) => prepend(q, key, [queuedMessage(text)]));
      if (!heldQueues[key]) setDrainFor(key);
    },
    [heldQueues]
  );

  /** Enter while the agent works: the composer's message waits in the queue (at most MAX_PENDING_MESSAGES) */
  const queueFromComposer = () => {
    const text = input.trim();
    if (!text && attachments.length === 0) return false;
    const next = enqueue(queues, activeId, queuedMessage(text, [...attachments]));
    if (!next) {
      setToast(t("Antrean penuh (maks. {n} pesan). Hapus salah satu atau tunggu balasan selesai.", { n: MAX_PENDING_MESSAGES }));
      return false;
    }
    setQueues(next);
    setInput("");
    setAttachments([]);
    return true;
  };

  /** Hands a message to the working agent; it reads it before its next step. Falls back to the queue. */
  const steerText = async (text: string) => {
    const target = streamingId;
    const key = target ?? queueKey;
    const st = steerRef.current;
    if (!streaming || !target || st.ended) return requeueFront(key, text);
    let result: "ok" | "not-running";
    try {
      result = await steerConversation(target, text);
    } catch (e) {
      setToast((e as Error)?.message || t("Gagal menyelipkan pesan"));
      return requeueFront(key, text);
    }
    if (result === "ok" && !st.ended) {
      st.sent.push(text);
      setSteering(unreadSteers(st.sent, st.read));
      return;
    }
    // The reply ended meanwhile: read already (its event came first), or it goes out as an ordinary message
    const i = result === "ok" ? st.read.indexOf(text) : -1;
    if (i >= 0) st.read.splice(i, 1);
    else requeueFront(key, text);
  };

  /** Ctrl+Enter while the agent works */
  const steerFromComposer = () => {
    const text = input.trim();
    if (!text) return;
    if (attachments.length) {
      if (queueFromComposer()) setToast(t("Pesan berlampiran tidak bisa diselipkan, jadi masuk antrean."));
      return;
    }
    setInput("");
    void steerText(text);
  };

  const queueActions = {
    onEdit: (id: string) => {
      const item = queueOf(queues, activeId).find((m) => m.id === id);
      if (!item) return;
      setQueues((q) => removeQueued(q, activeId, id));
      setInput((cur) => (cur.trim() ? `${cur.trimEnd()}\n${item.text}` : item.text));
      if (item.attachments.length) setAttachments((prev) => [...prev, ...item.attachments]);
    },
    onRemove: (id: string) => setQueues((q) => removeQueued(q, activeId, id)),
    onSteer: (id: string) => {
      const item = queueOf(queues, activeId).find((m) => m.id === id);
      if (!item || item.attachments.length) return;
      setQueues((q) => removeQueued(q, activeId, id));
      void steerText(item.text);
    },
    onResume: () => {
      setHeldQueues((h) => {
        const next = { ...h };
        delete next[queueKey];
        return next;
      });
      if (!streaming) setDrainFor(queueKey);
    },
  };

  /** "Continue" under a reply that stopped at the tool-step limit: asks the agent to go on (fresh step budget). */
  /** "Jalankan" under a plan card: leave Plan mode and carry out the (edited) tasks */
  const runPlan = useCallback(
    (tasks: string[]) => {
      if (!model.trim()) return setToast(t("Belum terkirim: pilih model dulu."));
      setChatMode("agent");
      const list = tasks.map((x, i) => `${i + 1}. ${x}`).join("\n");
      void send(`${t("Jalankan rencana ini:")}\n${list}`, { planTasks: tasks });
    },
    [send, model]
  );

  /** Comments on parts of the plan card: the AI revises the plan (stays in Rencana mode, nothing is changed yet) */
  const commentPlan = useCallback(
    (message: string) => {
      if (!model.trim()) return setToast(t("Belum terkirim: pilih model dulu."));
      setChatMode("plan");
      void send(message, { mode: "plan" });
    },
    [send, model]
  );

  const continueTask = useCallback(() => {
    // Without a model nothing would be sent: say so instead of a dead button
    if (!model.trim()) return setToast(t("Belum terkirim: pilih model dulu."));
    void send(t("Lanjutkan"));
  }, [send, model]);

  const handleFork = useCallback(
    async (upToTurn: number, turnId?: number) => {
      if (!activeId) return;
      try {
        const forked = await forkConversation(activeId, upToTurn, turnId);
        await refresh();
        await selectConversation(forked.id);
        setToast(t("Sesi di-fork"));
      } catch (e: unknown) {
        setToast((e as Error)?.message ?? t("Gagal fork sesi"));
      }
    },
    [activeId, refresh, selectConversation]
  );

  // ---------- Summarize now (older messages → summary for the model; the chat stays visible) ----------
  const handleCompactNow = useCallback(async (mode?: "drop") => {
    const convId = activeIdRef.current;
    if (!convId || streaming || compacting || !model.trim()) return;
    setCompacting(true);
    setCompactAskId(null);
    try {
      const r = await compactConversation(convId, model.trim(), providerId || undefined, mode);
      const usage = r.usage;
      if (usage) setConversations((prev) => prev.map((c) => (c.id === convId ? { ...c, usage } : c)));
      if (r.compacted) {
        if (activeIdRef.current === convId) {
          setMessages(await getConversationMessages(convId));
          setLoadSeq((n) => n + 1);
        }
        setToast(
          r.error
            ? t("Sebagian pesan lama belum bisa diringkas: {reason}", { reason: r.error })
            : r.droppedAll
              ? t("Model sudah melupakan {n} pesan lama (masih tersimpan dan bisa dicari)", { n: r.count ?? 0 })
              : t("Percakapan sebelumnya diringkas")
        );
      } else {
        setToast(t("Belum ada pesan lama yang bisa diringkas"));
      }
    } catch (e: unknown) {
      setToast((e as Error)?.message ?? t("Gagal meringkas percakapan"));
    } finally {
      setCompacting(false);
    }
  }, [streaming, compacting, model, providerId]);

  // ---------- /goal ----------
  const startGoal = useCallback(
    (raw: string) => {
      if (streaming) return setToast(t("Tunggu jawaban yang sedang ditulis selesai, lalu kirim /goal lagi."));
      if (!model.trim()) return setToast(t("Belum terkirim: pilih model dulu."));
      // "--tes" / "--test" at the end: the checker also runs the workspace's test command each round
      const check = /\s--(tes|test)\s*$/i.test(` ${raw}`);
      const text = raw.replace(/\s*--(tes|test)\s*$/i, "").trim();
      if (!text) return;
      void send(`🎯 ${text}`, { goal: { text, check } });
    },
    [send, streaming, model]
  );
  const resumeGoal = useCallback(async () => {
    const convId = activeIdRef.current;
    if (!convId || streaming) return;
    try {
      const r = await continueGoal(convId);
      setGoalView({ convId, goal: r.goal });
      void send(r.prompt);
    } catch (e: unknown) {
      setToast((e as Error)?.message ?? t("Gagal"));
    }
  }, [send, streaming]);
  const endGoal = useCallback(async () => {
    const convId = activeIdRef.current;
    if (!convId) return;
    setGoalNext((n) => (n?.convId === convId ? null : n));
    setGoalView((g) => (g?.convId === convId ? null : g));
    setConversations((prev) => prev.map((c) => (c.id === convId ? { ...c, goal: undefined } : c)));
    await stopGoal(convId).catch(() => {});
  }, []);
  // The reply ended and the checker wants another round: it goes out by itself
  useEffect(() => {
    if (streaming || !goalNext) return;
    if (goalNext.convId !== activeIdRef.current) {
      setGoalNext(null);
      return;
    }
    const prompt = goalNext.prompt;
    setGoalNext(null);
    void send(prompt);
  }, [streaming, goalNext, send]);

  // "Ingat lagi semua": the summary goes away, the model sees every message again
  const handleUncompact = useCallback(async () => {
    const convId = activeIdRef.current;
    if (!convId || streaming) return;
    try {
      await uncompactConversation(convId);
      if (activeIdRef.current === convId) {
        setMessages(await getConversationMessages(convId));
        setLoadSeq((n) => n + 1);
      }
      setToast(t("Model mengingat lagi semua pesan. Kalau nanti kepenuhan, pesan lama diringkas lagi."));
    } catch (e: unknown) {
      setToast((e as Error)?.message ?? t("Gagal"));
    }
  }, [streaming]);

  // Pin a message: the model always keeps it, even after a summary
  const handlePin = useCallback(async (turnId: number, pinned: boolean) => {
    const convId = activeIdRef.current;
    if (!convId) return;
    try {
      await pinMessage(convId, turnId, pinned);
      setMessages((prev) => prev.map((m) => (m.turnId === turnId ? { ...m, pinned: pinned || undefined } : m)));
      setToast(pinned ? t("Pesan disematkan: model selalu mengingatnya") : t("Sematan pesan dilepas"));
    } catch (e: unknown) {
      setToast((e as Error)?.message ?? t("Gagal"));
    }
  }, []);

  // The ring follows the chosen model's context window (the server learns it per model)
  useEffect(() => {
    const m = model.trim();
    if (!m) {
      setModelWindow(null);
      return;
    }
    let live = true;
    const id = setTimeout(() => {
      getContextWindow(m)
        .then((r) => live && setModelWindow(r.tokens))
        .catch(() => live && setModelWindow(null));
    }, 300);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [model, serverConfig]);

  // ---------- "/btw": a side question (answered next to the chat, not saved; the agent keeps working) ----------
  const [btw, setBtw] = useState<BtwState | null>(null);
  const btwAbortRef = useRef<AbortController | null>(null);
  const closeBtw = useCallback(() => {
    btwAbortRef.current?.abort();
    btwAbortRef.current = null;
    setBtw(null);
  }, []);
  const askBtw = useCallback(
    async (question: string) => {
      const convId = activeIdRef.current;
      if (!convId) return;
      if (!model.trim()) {
        setToast(t("Pilih model terlebih dahulu"));
        return;
      }
      // A new side question replaces the one still open
      btwAbortRef.current?.abort();
      const ac = new AbortController();
      btwAbortRef.current = ac;
      const update = (patch: Partial<BtwState>) => {
        if (btwAbortRef.current === ac) setBtw((b) => (b ? { ...b, ...patch } : b));
      };
      setBtw({ convId, question, answer: "", status: "loading" });
      try {
        const req = { question, model: model.trim(), ...(providerId ? { providerId } : {}) };
        for await (const e of streamBtw(convId, req, ac.signal)) {
          if (e.type === "text") update({ answer: e.text });
          else if (e.type === "usage") setConversations((prev) => prev.map((c) => (c.id === convId ? { ...c, usage: e.total } : c)));
          else if (e.type === "done") update({ status: "done" });
          else if (e.type === "error") update({ status: "error", error: e.message });
        }
        // The stream ended without "done" (connection dropped): keep what arrived
        if (btwAbortRef.current === ac) {
          setBtw((b) => (b && b.status === "loading" ? { ...b, status: b.answer ? "done" : "error" } : b));
        }
      } catch (err) {
        if (!ac.signal.aborted) update({ status: "error", error: (err as Error)?.message });
      }
    },
    [model, providerId]
  );
  // The card belongs to the session it was asked in
  useEffect(() => {
    if (btw && btw.convId !== activeId) closeBtw();
  }, [activeId, btw, closeBtw]);

  // ---------- Checkpoints ("Restore" undoes the file changes since a turn) ----------
  const [checkpoints, setCheckpoints] = useState<CheckpointTurn[]>([]);
  const [restoreTurnId, setRestoreTurnId] = useState<number | null>(null);
  // The last restore can be undone until the next message ("Undo" bar above the composer)
  const [restoreUndo, setRestoreUndo] = useState<{ convId: string; info: RestoreUndoInfo } | null>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const [undoHidden, setUndoHidden] = useState<string | null>(null);
  useEffect(() => {
    if (!activeId) {
      setCheckpoints([]);
      setRestoreUndo(null);
      return;
    }
    let alive = true;
    getCheckpoints(activeId)
      .then((c) => alive && setCheckpoints(c))
      .catch(() => alive && setCheckpoints([])); // older servers have no checkpoints
    getRestoreUndo(activeId)
      .then((info) => alive && setRestoreUndo(info.available ? { convId: activeId, info } : null))
      .catch(() => alive && setRestoreUndo(null));
    return () => {
      alive = false;
    };
  }, [activeId, refreshToken]);
  const showUndoBar = Boolean(restoreUndo && restoreUndo.convId === activeId && undoHidden !== activeId && !streaming);
  const restoreTurns = useMemo(() => new Map(checkpoints.map((c) => [c.turnId, c.files])), [checkpoints]);
  const handleRestore = useCallback((turnId: number) => setRestoreTurnId(turnId), []);

  /** Reload the open chat from the server (after a restore changed its history). */
  const reloadMessages = useCallback(async () => {
    const convId = activeIdRef.current;
    if (!convId) return;
    try {
      setMessages(await getConversationMessages(convId));
    } catch {
      setMessages([]);
    }
    setLoadSeq((n) => n + 1);
  }, []);

  // ---------- Edit a sent message (the chat is redone from there; "Urungkan" brings the old part back) ----------
  const loadEditInfo = useCallback(async (turnId: number, opts: { files: boolean; content: boolean }) => {
    const convId = activeIdRef.current;
    if (!convId) return { files: 0, shell: 0 };
    const [preview, stored] = await Promise.all([
      opts.files ? getRestorePreview(convId, turnId).catch(() => null) : null,
      opts.content ? getConversationMessages(convId) : null,
    ]);
    const content = stored?.find((m) => m.role === "user" && m.turnId === turnId)?.content;
    return {
      files: preview?.files.length ?? 0,
      shell: preview?.shell ?? 0,
      conflicts: preview?.files.filter((f) => f.conflict).length ?? 0,
      ...(content !== undefined ? { content } : {}),
    };
  }, []);
  // ---------- "Cek sekarang": the project's tests; a failure goes straight back to the agent ----------
  const [check, setCheck] = useState<CheckState | null>(null);
  const checkRef = useRef(check);
  checkRef.current = check;
  const checkAbort = useRef<AbortController | null>(null);
  /** The tests are over: messages queued meanwhile go out (or wait for "Kirim" when another chat is open) */
  const releaseQueue = useCallback((convId: string) => {
    if (queueOf(queuesRef.current, convId).length) setDrainFor(convId);
  }, []);
  // The check may end after the user moved on: read the current chat / queue then, not when it started
  const checkLatest = useRef({ activeId, streaming, queues, send });
  checkLatest.current = { activeId, streaming, queues, send };
  const runCheckNow = useCallback(
    async (turnId: number, fromCard = false) => {
      const convId = activeId;
      if (!convId) return;
      checkAbort.current?.abort();
      const ac = new AbortController();
      checkAbort.current = ac;
      const at = { convId, turnId };
      setCheck({ ...at, phase: "running" });
      try {
        const r = await runCheck(convId, ac.signal, fromCard);
        if (ac.signal.aborted) return;
        if (r.status === "none") return setCheck({ ...at, phase: "none" }), releaseQueue(convId);
        if (fromCard) {
          // Reload stored TurnChecks (#29) so the card updates cleanly and offers "Minta perbaiki" if needed
          const stored = await getConversationMessages(convId).catch(() => null);
          if (stored && activeIdRef.current === convId) setMessages(stored);
          setCheck(null);
          releaseQueue(convId);
          return;
        }
        if (r.ok) return setCheck({ ...at, phase: "done", result: r, sent: null }), releaseQueue(convId);
        const text = fixMessage(r);
        const now = checkLatest.current;
        if (now.activeId === convId && !now.streaming) {
          setCheck({ ...at, phase: "done", result: r, sent: "sent" });
          void now.send(text);
          return;
        }
        // The agent is busy again, or another chat is open: the request waits in this session's queue
        const next = enqueue(now.queues, convId, queuedMessage(text));
        if (!next) {
          setCheck({ ...at, phase: "done", result: r, sent: null });
          setToast(t("Antrean penuh (maks. {n} pesan). Hapus salah satu atau tunggu balasan selesai.", { n: MAX_PENDING_MESSAGES }));
          releaseQueue(convId);
          return;
        }
        setQueues(next);
        if (now.activeId !== convId) holdQueue(convId);
        setCheck({ ...at, phase: "done", result: r, sent: "queued" });
      } catch (e) {
        if (ac.signal.aborted) return;
        setCheck({ ...at, phase: "error", message: (e as Error)?.message || String(e) });
        releaseQueue(convId);
      } finally {
        if (checkAbort.current === ac) checkAbort.current = null;
      }
    },
    [activeId, holdQueue, releaseQueue]
  );
  const cancelCheck = useCallback(() => {
    const running = checkRef.current?.phase === "running" ? checkRef.current.convId : null;
    checkAbort.current?.abort();
    setCheck(null);
    if (running) releaseQueue(running);
  }, [releaseQueue]);
  // While the tests run, Enter puts the message in the queue (the agent would change files under the running tests)
  const checkBusy = Boolean(check && check.phase === "running" && check.convId === activeId);

  const editMessage = useCallback(
    (turnId: number, message: string, restoreFiles: boolean) => {
      if (streaming || !activeId) return;
      setUndoHidden(null);
      setRestoreUndo(null);
      void send(message, { edit: { turnId, restoreFiles } });
    },
    [streaming, activeId, send]
  );

  // #30: Retry a turn with another model without changing the chat's active model
  const retryTurnWithModel = useCallback(
    (turnId: number, nextModel: string, nextProviderId: string) => {
      if (streaming || !activeId || !nextModel.trim()) return;
      setCheck(null);
      void send("retry", { retryTurn: { turnId, model: nextModel.trim(), providerId: nextProviderId } });
    },
    [streaming, activeId, send]
  );

  // #29: "Minta perbaiki" inside the verification card
  const fixCardCheck = useCallback(
    (item: TurnCheckItem) => {
      if (streaming || !model.trim()) return;
      const text = fixMessage({
        status: "done",
        command: item.command,
        source: "guess",
        ok: false,
        exitCode: item.exitCode ?? 1,
        durationMs: item.durationMs ?? 0,
        output: item.output ?? "",
      });
      void send(text);
    },
    [streaming, model, send]
  );

  // #7: Dedicated read-only AI bug review pass over uncommitted changes
  const startCodeReview = useCallback(
    (note?: string) => {
      if (streaming) return setToast(t("Tunggu jawaban yang sedang ditulis selesai."));
      if (!model.trim()) return setToast(t("Belum terkirim: pilih model dulu."));
      void send(note?.trim() ? `🔍 ${note.trim()}` : `🔍 ${t("Periksa ulang perubahan yang belum di-commit")}`, { codeReview: true });
    },
    [streaming, model, send]
  );

  const finishUndoRestore = useCallback(
    async (result: UndoRestoreResult) => {
      const wasEdit = Boolean(restoreUndo?.info.edited);
      setUndoOpen(false);
      setRestoreUndo(null);
      if (result.chatRestored) {
        await reloadMessages();
        // the message was put back into the composer by the restore: it is in the chat again
        if (result.prompt !== undefined) setInput((cur) => (cur === result.prompt ? "" : cur));
      }
      setRefreshToken((n) => n + 1);
      refresh();
      if (result.failed.length) {
        setToast(t("{n} file gagal dikembalikan: {path}", { n: result.failed.length, path: `${result.failed[0].path} (${result.failed[0].error})` }));
      } else {
        setToast(wasEdit ? t("Edit pesan diurungkan") : t("Pemulihan diurungkan"));
      }
    },
    [refresh, reloadMessages, restoreUndo]
  );

  const finishRestore = useCallback(
    async (result: RestoreResult) => {
      setRestoreTurnId(null);
      setUndoHidden(null);
      if (result.truncated) {
        await reloadMessages();
        if (result.prompt !== undefined) setInput(result.prompt);
      }
      setRefreshToken((n) => n + 1);
      refresh();
      if (result.failed.length) {
        setToast(t("{n} file gagal dikembalikan: {path}", { n: result.failed.length, path: `${result.failed[0].path} (${result.failed[0].error})` }));
      } else if (result.restored) {
        setToast(t("{n} file dikembalikan", { n: result.restored }));
      } else if (result.truncated) {
        setToast(t("Percakapan dikembalikan"));
      }
    },
    [refresh, reloadMessages]
  );

  // ---------- Derived ----------
  const activeConversation = conversations.find((c) => c.id === activeId);

  // Opening a session restores the access mode it last ran with (once per opened session).
  const modeSyncedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!activeId) {
      modeSyncedFor.current = null;
      return;
    }
    if (modeSyncedFor.current === activeId) return;
    const conv = conversations.find((c) => c.id === activeId);
    if (!conv) return;
    modeSyncedFor.current = activeId;
    if (isAccessMode(conv.accessMode)) setAccessMode(conv.accessMode);
  }, [activeId, conversations]);
  const inSession = activeId !== null || messages.length > 0;

  // Ctrl/⌘+F inside a session: our search box (the chat isn't a plain page, and the desktop app has no find bar)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector(".ce-root")) return;
      const el = e.target as HTMLElement | null;
      const typing = Boolean(el && (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT"));
      // Never swallow Shift+<letter/symbol> while typing in an input if the user bound a Shift-only shortcut
      if (typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) return;
      const sc = loadShortcuts();
      if (matchShortcut(e, sc.quickLauncher)) {
        e.preventDefault();
        setLauncherOpen((v) => !v);
        return;
      }
      if (settingsOpen) return;
      if (inSession && matchShortcut(e, sc.searchChat)) {
        e.preventDefault();
        openSearch();
        return;
      }
      if (matchShortcut(e, sc.newChat)) {
        e.preventDefault();
        newChat(selectedFolderId);
        return;
      }
      if (inSession && matchShortcut(e, sc.splitChat)) {
        e.preventDefault();
        setSplitPaneIds((prev) => {
          if (prev.length > 0) return [];
          const other = conversations.find((c) => c.id !== activeId)?.id ?? "";
          return [other];
        });
        return;
      }
      if (matchShortcut(e, sc.toggleSidebar)) {
        e.preventDefault();
        setSidebarOpen((o) => !o);
        return;
      }
      if (matchShortcut(e, sc.toggleRightPanel)) {
        e.preventDefault();
        setRightOpen((o) => {
          localStorage.setItem("raffia.rightPanel", o ? "closed" : "open");
          return !o;
        });
        return;
      }
      if (matchShortcut(e, sc.openSettings)) {
        e.preventDefault();
        openSettings("general");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inSession, settingsOpen, openSearch, newChat, selectedFolderId, conversations, activeId, openSettings]);

  useEffect(() => {
    const onOpenConv = (ev: Event) => {
      const id = (ev as CustomEvent<string>).detail;
      if (typeof id === "string" && id) {
        void refresh().then(() => selectConversation(id));
      }
    };
    const onStartTask = (ev: Event) => {
      const prompt = (ev as CustomEvent<string>).detail;
      if (typeof prompt === "string" && prompt.trim()) {
        void send(prompt.trim(), { freshSession: true });
      }
    };
    window.addEventListener("raffia:open-conv", onOpenConv);
    window.addEventListener("raffia:start-task", onStartTask);
    return () => {
      window.removeEventListener("raffia:open-conv", onOpenConv);
      window.removeEventListener("raffia:start-task", onStartTask);
    };
  }, [refresh, selectConversation, send]);

  // Another session (or Home): the search box closes
  useEffect(() => {
    setSearchOpen(false);
  }, [activeId]);

  // A match from the sidebar search: open its session and find the words there
  const openSearchHit = useCallback(
    async (id: string, query: string) => {
      await selectConversation(id);
      setSearchSeed(query.replace(/^"(.+)"$/, "$1"));
      setSearchOpen(true);
      setSearchTick((n) => n + 1);
    },
    [selectConversation]
  );

  const unreadIds = useMemo(() => {
    const set = new Set<string>();
    if (!lastSeen) return set;
    for (const c of conversations) {
      if (c.id === activeId) continue;
      const seen = lastSeen[c.id];
      if (seen !== undefined && c.updatedAt > seen + 1500) set.add(c.id);
      // Never opened and created in the background (scheduled task result with actual findings)
      else if (seen === undefined && c.title.startsWith("⏰") && !c.silent) set.add(c.id);
    }
    return set;
  }, [conversations, lastSeen, activeId]);

  const shells = useMemo(() => {
    const all: ToolActivity[] = [];
    for (const m of messages) for (const a of m.activities ?? []) if (a.name === "shell") all.push(a);
    for (const a of liveActivities) if (a.name === "shell") all.push(a);
    return all;
  }, [messages, liveActivities]);

  const contextWindow = modelWindow ?? serverConfig?.contextWindow ?? 128000;
  // /goal bar: the latest state from a stream, else (or when newer) the one saved on the session
  const savedGoal = conversations.find((c) => c.id === activeId)?.goal;
  const shownGoal =
    goalView && goalView.convId === activeId && (!savedGoal || goalView.checking || goalView.goal.updatedAt >= savedGoal.updatedAt)
      ? goalView
      : savedGoal
        ? { goal: savedGoal, checking: false, note: undefined }
        : null;
  // After a summary only the summary + the newer messages count (that is what the model gets)
  const usedPct = Math.min(100, Math.round(((contextTokens(messages) + (serverConfig?.baseTokens ?? 0) + (serverConfig?.mcpTokens ?? 0)) / contextWindow) * 100));
  const workspaceName = serverConfig?.workspaceName ?? "workspace";

  // ---------- Kanvas ----------
  const kanvasKey = activeId ?? "";
  const kanvasShown = inSession && kanvasOpen;
  // Each chat remembers whether its Kanvas was open; a new chat that just got its id keeps the open Kanvas
  const kanvasPrevKey = useRef(kanvasKey);
  useEffect(() => {
    const prev = kanvasPrevKey.current;
    kanvasPrevKey.current = kanvasKey;
    if (prev === "" && kanvasKey && kanvasOpen) {
      saveKanvasState(kanvasKey, { open: true });
      return;
    }
    setKanvasOpen(loadKanvasState(kanvasKey).open);
    setKanvasFull(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kanvasKey]);
  const openKanvas = useCallback(() => {
    setKanvasOpen(true);
    saveKanvasState(kanvasKey, { open: true });
  }, [kanvasKey]);
  const closeKanvas = useCallback(() => {
    setKanvasOpen(false);
    setKanvasFull(false);
    saveKanvasState(kanvasKey, { open: false });
  }, [kanvasKey]);
  /** Agent / Rencana / Desain; picking Desain in a session opens the Kanvas on wide screens */
  const changeMode = useCallback(
    (m: ChatMode) => {
      setChatMode(m);
      if (m === "design" && activeId && window.innerWidth > 1100) openKanvas();
    },
    [activeId, openKanvas]
  );
  /** Text from the Kanvas (＋ Section, Sebut di chat) goes into the chat box */
  const composeFromKanvas = useCallback((text: string) => {
    setInput((prev) => (prev.trim() ? `${prev.replace(/\s*$/, " ")}${text}` : text));
    if (window.innerWidth <= 1100) {
      setKanvasOpen(false);
      setKanvasFull(false);
    } else setKanvasFull(false);
    requestAnimationFrame(() => {
      const ta = document.querySelector<HTMLTextAreaElement>(".composer-input");
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, []);
  /**
   * Jadikan website (Agent tidies the made folder) / Jadikan aplikasi (Rencana plans the build): the chat box
   * switches to that mode and the message goes out right away. Not while a reply is running.
   */
  const buildFromKanvas = useCallback(
    (text: string, mode: "agent" | "plan", build: KanvasBuild): boolean => {
      if (streaming) {
        setToast(t("Tunggu balasan yang sedang berjalan selesai dulu."));
        return false;
      }
      if (!model.trim()) {
        setToast(t("Belum terkirim: pilih model dulu."));
        return false;
      }
      setChatMode(mode);
      // Narrow screens: back to the chat to follow the reply
      if (window.innerWidth <= 1100) {
        setKanvasOpen(false);
        setKanvasFull(false);
      } else setKanvasFull(false);
      void send(text, { mode, kanvasBuild: build });
      return true;
    },
    [streaming, model, send]
  );
  const setChatWidth = useCallback((w: number) => {
    setKanvasChatW(Math.round(w));
    localStorage.setItem("raffia.kanvasChatW", String(Math.round(w)));
  }, []);

  const panelVisible = inSession && rightOpen && !kanvasShown;
  // Keep the panel / Settings mounted briefly after closing so they can animate out
  const panelPresence = usePresence(panelVisible, 240);
  const settingsPresence = usePresence(settingsOpen, 180);
  const layout = usePanelLayout({ sidebarOpen, panelOpen: panelVisible });

  /** Show a workspace file in the right panel; `reveal` also opens the panel (narrow screens keep it closed when automatic) */
  const openInPanel = useCallback((path: string, reveal = true) => {
    setPanelFile((prev) => ({ path, seq: (prev?.seq ?? 0) + 1 }));
    if (reveal) setRightOpen(true);
  }, []);

  // Desktop app: the work folder in the file manager; says so when that did not work (no file manager, folder gone)
  const openFolderBridge = desktopBridge()?.files?.openFolder;
  const openWorkFolder = openFolderBridge
    ? async () => {
        const ok = await openFolderBridge("").catch(() => false);
        if (!ok) setToast(t("Tidak bisa membuka folder kerja di file manager."));
      }
    : undefined;
  const toggleRight = () => {
    setRightOpen((o) => {
      localStorage.setItem("raffia.rightPanel", o ? "closed" : "open");
      return !o;
    });
  };
  const closeSettings = () => {
    setSettingsOpen(false);
    // The Groq key for voice input may have changed → refresh which mic engine the composer uses
    void loadRuntimeConfig();
  };

  // ---------- Back (phone gesture / button, installed web app): closes the top layer first ----------
  // Registered oldest-first, so whatever opened last closes first. The sidebar and right panel only count
  // where they cover the chat (narrow screens).
  const sidebarOverlay = useMaxWidth(MOBILE_BP);
  const panelOverlay = useMaxWidth(1100);
  useBackLayer(sidebarOpen && sidebarOverlay, () => setSidebarOpen(false));
  useBackLayer(rightOpen && panelOverlay && !kanvasShown, toggleRight);
  useBackLayer(kanvasShown && panelOverlay, closeKanvas);
  useBackLayer(kanvasShown && kanvasFull, () => setKanvasFull(false));
  useBackLayer(searchOpen, closeSearch);
  useBackLayer(btw !== null, closeBtw);
  useBackLayer(infoOpen, () => {
    setInfoOpen(false);
    setInfoAction(null);
  });
  useBackLayer(settingsOpen, closeSettings);
  useBackLayer(fullAccessAsk, () => setFullAccessAsk(false));
  useBackLayer(restoreTurnId !== null, () => setRestoreTurnId(null));
  useBackLayer(undoOpen, () => setUndoOpen(false));
  useEffect(() => installBackHandler((text) => setToast(text)), []);

  /** Example task on Home: fill the composer (the user still presses Send) with the cursor at the end */
  const pickExample = useCallback((text: string) => {
    setInput(text);
    requestAnimationFrame(() => {
      const ta = document.querySelector<HTMLTextAreaElement>(".composer-input");
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, []);

  const composerProps = {
    input,
    setInput,
    attachments,
    setAttachments,
    onSend: () => {
      if (streaming) return void queueFromComposer();
      if (checkBusy) {
        if (queueFromComposer()) setToast(t("Tes proyek masih berjalan: pesan masuk antrean dan dikirim setelah tes selesai."));
        return;
      }
      void send();
    },
    onSteer: steerFromComposer,
    onStop: stopStreaming,
    streaming,
    mode: { value: chatMode, onChange: changeMode, design, onDesign: setDesign, planModel: serverConfig?.planModel || undefined },
    conversationId: activeId,
    commands: {
      available: (activeId
        ? ["new", "plan", "design", "goal", "review", "compact", "continue", "btw", "settings"]
        : ["new", "plan", "design", "goal", "review", "settings"]) as CommandId[],
      run: (id: CommandId) => {
        if (id === "new") newChat(activeConversation?.folderId ?? selectedFolderId ?? null);
        else if (id === "plan") changeMode(chatMode === "plan" ? "agent" : "plan");
        else if (id === "design") {
          changeMode("design");
          if (activeId) openKanvas();
        }
        else if (id === "review") startCodeReview();
        else if (id === "compact") void handleCompactNow();
        else if (id === "continue") {
          if (!streaming) void send(t("Lanjutkan"));
        }
        else if (id === "settings") openSettings("general");
      },
      runText: (id: CommandId, text: string) => {
        if (id === "btw") void askBtw(text);
        else if (id === "goal") startGoal(text);
      },
    },
    modelSelector: {
      model,
      providerId,
      providers,
      setModel: applyModel,
      recentModels,
      onManageProviders: () => openSettings("models"),
      ...(thinkingOptions ? { thinking: { level: thinkingLevel, levels: thinkingOptions, set: setThinking } } : {}),
    },
    voice: serverConfig?.voice,
    onVoiceSetup: () => openSettings("plugins", "voice"),
  };

  if (isLauncherWindow) {
    return (
      <Suspense fallback={null}>
        <QuickLauncher
          standalone
          runningIds={streamingId ? [streamingId] : []}
          conversations={conversations}
          model={model}
          providerId={providerId}
          folderId={selectedFolderId}
          onClose={() => {}}
        />
      </Suspense>
    );
  }

  return (
    <div
      className={`app ${inSession ? "in-session" : "at-home"} ${sidebarOpen ? "sb-open" : "sb-closed"} ${kanvasShown ? "kanvas-open" : ""}`}
      style={{ "--sb-w": `${layout.sidebar}px`, "--rp-w": `${layout.panel}px` } as CSSProperties}
    >
      <Sidebar
        open={sidebarOpen}
        onOpenFolder={openWorkFolder}
        onOpenSearchHit={(id, q) => void openSearchHit(id, q)}
        onToggle={() => setSidebarOpen((o) => !o)}
        folders={folders}
        conversations={conversations}
        activeId={activeId}
        streamingId={streamingId}
        unreadIds={unreadIds}
        onSelectConversation={selectConversation}
        onNewChat={newChat}
        onCreateConversationInFolder={async (folderId) => {
          const conv = await createConversation(folderId, t("Percakapan baru"));
          await refresh();
          setSelectedFolderId(folderId);
          await selectConversation(conv.id);
        }}
        onMoveConversation={async (convId, folderId) => {
          const before = conversations.find((c) => c.id === convId)?.folderId ?? null;
          try {
            await updateConversation(convId, { folderId });
          } catch (e) {
            setToast((e as Error)?.message || t("Gagal memindahkan sesi"));
            return;
          }
          refresh();
          const name = folders.find((f) => f.id === folderId)?.name ?? DEFAULT_WORKSPACE_NAME;
          setToast(null);
          setUndoToast({
            text: t("Dipindah ke {name}", { name }),
            undo: async () => {
              setUndoToast(null);
              await updateConversation(convId, { folderId: before }).catch(() => {});
              refresh();
            },
          });
        }}
        onDeleteConversation={removeConversation}
        onRenameConversation={renameConversation}
        onPinConversation={pinConversation}
        onCreateFolder={async (name) => {
          await createFolder(name);
          refresh();
        }}
        onRenameFolder={async (id, name) => {
          await renameFolder(id, name);
          refresh();
        }}
        testCheck={Boolean(serverConfig?.testCheck)}
        onPinFolder={async (id, pinned) => {
          // Move it right away; the list refresh brings the saved pin time
          setFolders((list) => list.map((f) => (f.id === id ? { ...f, pinnedAt: pinned ? f.pinnedAt ?? Date.now() : null } : f)));
          try {
            await pinFolder(id, pinned);
          } catch (e) {
            setToast((e as Error)?.message || (pinned ? t("Gagal menyematkan workspace") : t("Gagal melepas sematan")));
          }
          refresh();
        }}
        onDeleteFolder={async (id) => {
          await deleteFolder(id);
          if (selectedFolderId === id) setSelectedFolderId(null);
          refresh();
        }}
        onOpenSettings={() => openSettings("general")}
      />

      {sidebarOpen && (
        <ResizeHandle
          edge="right"
          label={t("Lebar sidebar")}
          width={layout.sidebar}
          min={SIDEBAR_MIN}
          max={layout.sidebarMax}
          defaultWidth={SIDEBAR_DEFAULT}
          onResize={layout.setSidebar}
        />
      )}

      <main className={`main ${kanvasShown ? "with-kanvas" : ""}`} style={kanvasShown ? ({ "--chat-w": `${kanvasChatW}px` } as CSSProperties) : undefined}>
        <header className="topbar">
          <div className="topbar-left">
            {!sidebarOpen && (
              <button
                type="button"
                className="ghost-icon"
                onClick={() => setSidebarOpen(true)}
                title={t("Buka sidebar")}
                aria-label={t("Buka sidebar")}
              >
                <IconPanelLeftOpen size={18} />
              </button>
            )}
            {inSession && <span className="topbar-title">{activeConversation?.title ?? "New session"}</span>}
          </div>

          {inSession && (
            <div className="topbar-right">
              <button
                type="button"
                className={`ghost-icon ${kanvasShown ? "active" : ""}`}
                onClick={() => (kanvasShown ? closeKanvas() : openKanvas())}
                title={kanvasShown ? t("Tutup Kanvas") : t("Buka Kanvas (desain)")}
                aria-label={kanvasShown ? t("Tutup Kanvas") : t("Buka Kanvas (desain)")}
                aria-pressed={kanvasShown}
              >
                <IconKanvas size={18} />
              </button>
              <button
                type="button"
                className={`ghost-icon ${splitPaneIds.length > 0 ? "active" : ""}`}
                onClick={() =>
                  setSplitPaneIds((prev) => {
                    if (prev.length > 0) return [];
                    const other = conversations.find((c) => c.id !== activeId)?.id ?? "";
                    return [other];
                  })
                }
                title={t("Buka chat berdampingan")}
                aria-label={t("Buka chat berdampingan")}
              >
                <IconLayout size={18} />
              </button>
              <button
                type="button"
                className="ghost-icon"
                onClick={() => setLauncherOpen(true)}
                title={t("Peluncur cepat")}
                aria-label={t("Peluncur cepat")}
              >
                <IconZap size={18} />
              </button>
              <button
                type="button"
                className={`ghost-icon ${searchOpen ? "active" : ""}`}
                onClick={() => (searchOpen ? closeSearch() : openSearch())}
                title={t("Cari di chat (Ctrl+F)")}
                aria-label={t("Cari di chat")}
              >
                <IconSearch size={18} />
              </button>
              <div className="info-wrap">
                <button
                  type="button"
                  className="ghost-icon"
                  onClick={() => {
                    setInfoOpen((o) => !o);
                    setInfoAction(null);
                  }}
                  title={t("Info sesi")}
                  aria-label={t("Info sesi")}
                >
                  <IconInfo size={18} />
                </button>
                {infoOpen && (
                  <>
                    <div
                      className="click-catcher"
                      onClick={() => {
                        setInfoOpen(false);
                        setInfoAction(null);
                      }}
                    />
                    <div className="menu-pop info-pop">
                      {infoAction === "rename" && activeConversation ? (
                        <div className="info-title">
                          <InlineRename
                            value={activeConversation.title}
                            onSave={(title) => renameConversation(activeConversation.id, title)}
                            onDone={() => setInfoAction(null)}
                          />
                        </div>
                      ) : (
                        <div className="info-title">{activeConversation?.title ?? "New session"}</div>
                      )}
                      <div className="kv">
                        <span>Model</span>
                        <span className="mono-xs">{model ? shortModelName(model) : "—"}</span>
                      </div>
                      <div className="kv">
                        <span>Workspace</span>
                        <span className="mono-xs">{workspaceName}</span>
                      </div>
                      <div className="kv">
                        <span>Host</span>
                        <span className="mono-xs">{serverConfig?.hostName ?? "—"}</span>
                      </div>
                      {activeConversation && sshTargets.length > 0 && (
                        <div className="kv">
                          <span>SSH</span>
                          <select
                            className="mono-xs"
                            style={{ maxWidth: 145, padding: "2px 4px", borderRadius: 4, border: "1px solid var(--border)", background: "var(--bg)", color: "var(--fg)" }}
                            value={activeConversation.sshTargetId ?? ""}
                            onChange={async (e) => {
                              const nextSsh = e.target.value || null;
                              const updated = await updateConversation(activeConversation.id, { sshTargetId: nextSsh });
                              setConversations((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
                            }}
                          >
                            <option value="">{t("PC ini (lokal)")}</option>
                            {sshTargets.map((st) => (
                              <option key={st.id} value={st.id}>
                                {st.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div className="kv">
                        <span>{t("Pesan")}</span>
                        <span>{messages.filter((m) => m.role !== "tool").length}</span>
                      </div>
                      {activeConversation && (
                        <div className="kv">
                          <span>{t("Dibuat")}</span>
                          <span>{t("{time} lalu", { time: formatRelative(activeConversation.createdAt) })}</span>
                        </div>
                      )}
                      <div className="kv">
                        <span>{t("Akses")}</span>
                        <span>{ACCESS_MODE_INFO[accessMode].label}</span>
                      </div>
                      {activeConversation &&
                        (infoAction === "delete" ? (
                          <ConfirmDelete
                            onCancel={() => setInfoAction(null)}
                            onConfirm={() => {
                              setInfoOpen(false);
                              setInfoAction(null);
                              removeConversation(activeConversation.id);
                            }}
                          />
                        ) : (
                          <>
                            <div className="menu-sep" />
                            {!activeConversation.worktree && (
                              <button
                                type="button"
                                className="menu-item"
                                disabled={streaming && streamingId === activeConversation.id}
                                title={t("Sesi ini bekerja di salinan proyek sendiri (git worktree + branch baru), jadi tidak bentrok dengan sesi lain. Nanti tinggal Gabungkan ke main.")}
                                onClick={async () => {
                                  setInfoOpen(false);
                                  try {
                                    const r = await createWorktree(activeConversation.id);
                                    setConversations((prev) => prev.map((x) => (x.id === r.conversation.id ? r.conversation : x)));
                                    setToast(t("Sesi ini sekarang bekerja di {branch} (folder terpisah)", { branch: r.conversation.worktree?.branch ?? "" }));
                                  } catch (e: unknown) {
                                    setToast((e as Error)?.message ?? t("Gagal"));
                                  }
                                }}
                              >
                                <span>{t("Jadikan sesi terpisah")}</span>
                                <IconFork size={14} />
                              </button>
                            )}
                            <button type="button" className="menu-item" onClick={() => setInfoAction("rename")}>
                              <span>{t("Ganti nama")}</span>
                              <IconPencil size={14} />
                            </button>
                            <button type="button" className="menu-item danger" onClick={() => setInfoAction("delete")}>
                              <span>{t("Hapus sesi")}</span>
                              <IconTrash size={14} />
                            </button>
                          </>
                        ))}
                    </div>
                  </>
                )}
              </div>
              <UpdateButton desk={deskUpdate} phoneDl={phone ? phoneDl : null} info={update} onInfo={setUpdate} onToast={setToast} />
              {!kanvasShown && !rightOpen && (
                <button
                  type="button"
                  className="ghost-icon"
                  onClick={toggleRight}
                  title={t("Buka panel")}
                  aria-label={t("Buka panel")}
                >
                  <IconPanelRight size={18} />
                </button>
              )}
            </div>
          )}
        </header>

        {deskUpdate?.stage === "ready" && deskUpdate.version && deskUpdate.waiting ? (
          <div className="update-banner" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>{tx("Versi baru {version} siap · menunggu agent selesai, lalu Raffia restart sendiri", { version: <strong>{deskUpdate.version}</strong> })}</span>
            <button
              type="button"
              className="update-link subtle"
              onClick={async () => {
                await desktopUpdate.cancelWait();
                setInstalling(false);
              }}
            >
              {t("Batalkan")}
            </button>
          </div>
        ) : deskUpdate?.stage === "ready" && deskUpdate.version && updateLater !== deskUpdate.version ? (
          <div className="update-banner" role="status">
            <IconDownload size={14} />
            <span>{tx("Versi baru {version} siap", { version: <strong>{deskUpdate.version}</strong> })}</span>
            <button
              type="button"
              className="update-link"
              disabled={installing}
              onClick={async () => {
                setInstalling(true);
                if (!(await desktopUpdate.restart())) setInstalling(false);
              }}
            >
              {installing ? <span className="spinner" /> : null}
              {installing ? t("Memasang…") : t("Restart sekarang")}
            </button>
            <button
              type="button"
              className="update-link subtle"
              disabled={installing}
              title={t("Dipasang otomatis saat Raffia ditutup")}
              onClick={() => {
                sessionStorage.setItem("raffia.updateLater", deskUpdate.version!);
                setUpdateLater(deskUpdate.version!);
              }}
            >
              {t("Nanti")}
            </button>
          </div>
        ) : deskUpdate?.stage === "downloading" && deskUpdate.version && updateDismissed !== deskUpdate.version ? (
          <div className="update-banner" role="status">
            <IconDownload size={14} />
            <span>{tx("Mengunduh versi {version}…", { version: <strong>{deskUpdate.version}</strong> })}</span>
            <span className="update-progress" aria-hidden="true">
              <span style={{ width: `${deskUpdate.percent ?? 0}%` }} />
            </span>
            <span className="faint-text mono-xs">{deskUpdate.percent ?? 0}%</span>
            <button
              type="button"
              className="ghost-icon"
              aria-label={t("Tutup")}
              title={t("Sembunyikan — tetap diunduh di latar belakang")}
              onClick={() => {
                localStorage.setItem("raffia.updateDismissed", deskUpdate.version!);
                setUpdateDismissed(deskUpdate.version!);
              }}
            >
              <IconX size={13} />
            </button>
          </div>
        ) : phone && phoneDl.stage === "downloading" ? (
          <div className="update-banner" role="status">
            <IconDownload size={14} />
            <span>{tx("Mengunduh versi {version}…", { version: <strong>{phoneDl.version ?? ""}</strong> })}</span>
            <span className="update-progress" aria-hidden="true">
              <span style={{ width: `${phoneDl.percent}%` }} />
            </span>
            <span className="faint-text mono-xs">{phoneDl.percent}%</span>
            <button type="button" className="ghost-icon" aria-label={t("Batalkan unduhan")} title={t("Batalkan unduhan")} onClick={() => void cancelDownload()}>
              <IconX size={13} />
            </button>
          </div>
        ) : phone && phoneDl.stage === "ready" && phoneDl.version && updateLater !== phoneDl.version ? (
          <div className="update-banner" role="status">
            <IconDownload size={14} />
            <span>{tx("Versi baru {version} sudah diunduh", { version: <strong>{phoneDl.version}</strong> })}</span>
            <button
              type="button"
              className="update-link"
              onClick={async () => {
                const msg = installMessage(await installDownloaded(), phoneDl.version);
                if (msg) setToast(msg);
              }}
            >
              {t("Pasang")}
            </button>
            <button
              type="button"
              className="update-link subtle"
              onClick={() => {
                sessionStorage.setItem("raffia.updateLater", phoneDl.version!);
                setUpdateLater(phoneDl.version!);
              }}
            >
              {t("Nanti")}
            </button>
          </div>
        ) : !selfUpdating(deskUpdate) &&
          update?.available &&
          update.latest &&
          updateDismissed !== update.latest &&
          !(phone && updateLater === update.latest) ? (
          <div className="update-banner" role="status">
            <IconDownload size={14} />
            <span>
              {tx("Versi {latest} tersedia {now}", {
                latest: <strong>{update.latest}</strong>,
                now: <span className="faint-text">{t("(sekarang {current})", { current: update.current ?? "" })}</span>,
              })}
            </span>
            {phone ? (
              <button
                type="button"
                className="update-link"
                onClick={async () => {
                  const msg = installMessage(await downloadAndInstall(update), update.latest);
                  if (msg) setToast(msg);
                }}
              >
                {t("Unduh & pasang")}
              </button>
            ) : (
              <a className="update-link" href={update.downloadUrl ?? update.url ?? "#"} target="_blank" rel="noreferrer">
                {t("Unduh")}
              </a>
            )}
            {/* Phone: narrow bar; the release notes link stays in Settings → Updates */}
            {!phone && update.url && update.downloadUrl && (
              <a className="update-link subtle" href={update.url} target="_blank" rel="noreferrer">
                {t("Catatan rilis")}
              </a>
            )}
            <button
              type="button"
              className="ghost-icon"
              aria-label={t("Tutup")}
              title={t("Sembunyikan sampai versi berikutnya")}
              onClick={() => {
                localStorage.setItem("raffia.updateDismissed", update.latest!);
                setUpdateDismissed(update.latest!);
              }}
            >
              <IconX size={13} />
            </button>
          </div>
        ) : null}

        {!inSession ? (
          <Home
            composer={<Composer variant="hero" {...composerProps} />}
            serverConfig={serverConfig}
            serverUrl={serverUrl}
            authToken={authToken}
            serverError={serverError}
            onSaveConnection={handleSaveConnection}
            folders={folders}
            selectedFolderId={selectedFolderId}
            setSelectedFolderId={setSelectedFolderId}
            accessMode={accessMode}
            setAccessMode={changeAccessMode}
            model={model}
            onOpenSettings={() => openSettings("general")}
            onOpenModels={() => openSettings("models")}
            hasProviders={providers.some((x) => x.enabled)}
            onPickExample={pickExample}
            composerText={input}
            onHideExamples={() => setToast(t("Contoh disembunyikan. Tampilkan lagi di Settings → General."))}
          />
        ) : (
          <div className="session">
            <div className="session-main">
              <Thread
                messages={messages}
                liveActivities={liveActivities}
                streaming={streaming}
                askPrompt={askPrompt}
                onAsk={handleAsk}
                onFork={handleFork}
                canFork={Boolean(activeId) && !streaming}
                restoreTurns={restoreTurns}
                onRestore={handleRestore}
                loadSeq={loadSeq}
                compacting={compacting}
                compactProgress={compactProgress}
                onContinue={continueTask}
                onRunPlan={runPlan}
                onPlanComment={commentPlan}
                onOpenChat={(id) => void selectConversation(id)}
                onOpenFile={openInPanel}
                search={searchOpen ? { focusTick: searchTick, onClose: closeSearch, seed: searchSeed } : null}
                onEditMessage={editMessage}
                loadEditInfo={loadEditInfo}
                onPin={activeId ? handlePin : undefined}
                onUncompact={activeId && !streaming ? handleUncompact : undefined}
                onCheck={serverConfig?.testCheck && activeId ? (tid) => void runCheckNow(tid, false) : undefined}
                onRunCardCheck={activeId ? (tid) => void runCheckNow(tid, true) : undefined}
                onFixCheck={activeId ? fixCardCheck : undefined}
                check={check && check.convId === activeId ? check : null}
                onCancelCheck={cancelCheck}
                onRetryTurn={activeId ? retryTurnWithModel : undefined}
                onSaveAsSkill={
                  activeId && !streaming
                    ? () =>
                        void send(
                          t(
                            "Simpan cara pengerjaan tugas tadi sebagai skill baru dengan save_skill (proactive: true) agar saya bisa menyetujuinya."
                          )
                        )
                    : undefined
                }
                providers={providers}
                currentModel={model}
                currentProviderId={providerId}
              />
              <div className="thread-bottom">
                {showUndoBar && restoreUndo && (
                  <div className="undo-bar" role="status">
                    <IconUndo size={14} />
                    <span className="undo-bar-text">
                      {restoreUndo.info.edited
                        ? t("Pesan diedit")
                        : restoreUndo.info.files.length
                          ? t("{n} file dikembalikan", { n: restoreUndo.info.files.length })
                          : t("Percakapan dikembalikan")}
                    </span>
                    <button type="button" className="undo-bar-btn" onClick={() => setUndoOpen(true)}>
                      {t("Urungkan")}
                    </button>
                    <button type="button" className="ghost-icon xs" onClick={() => setUndoHidden(activeId)} aria-label={t("Tutup")} title={t("Tutup")}>
                      <IconX size={13} />
                    </button>
                  </div>
                )}
                {compactAskId && compactAskId === activeId && !compacting && (
                  <div className="undo-bar compact-ask" role="status">
                    <span className="undo-bar-text">{t("Percakapan hampir memenuhi context model.")}</span>
                    <button type="button" className="undo-bar-btn" disabled={streaming} onClick={() => void handleCompactNow()}>
                      {t("Ringkas sekarang")}
                    </button>
                    <button type="button" className="undo-bar-btn" disabled={streaming} onClick={() => void handleCompactNow("drop")} title={t("Gratis: tidak memanggil model. Pesan lama tetap tersimpan dan bisa dicari.")}>
                      {t("Buang yang lama")}
                    </button>
                    <button type="button" className="ghost-icon xs" onClick={() => setCompactAskId(null)} aria-label={t("Tutup")} title={t("Tutup")}>
                      <IconX size={13} />
                    </button>
                  </div>
                )}
                {activeConversation?.worktree && (
                  <Suspense fallback={null}>
                    <WorktreeBar
                      convId={activeConversation.id}
                      worktree={activeConversation.worktree}
                      busy={streaming && streamingId === activeId}
                      onChanged={(c) => setConversations((prev) => prev.map((x) => (x.id === c.id ? c : x)))}
                      onToast={setToast}
                    />
                  </Suspense>
                )}
                {shownGoal && activeId && (
                  <Suspense fallback={null}>
                    <GoalBar
                      goal={shownGoal.goal}
                      checking={shownGoal.checking}
                      note={shownGoal.note}
                      busy={streaming && streamingId === activeId}
                      queued={goalNext?.convId === activeId}
                      onContinue={() => void resumeGoal()}
                      onStop={() => void endGoal()}
                    />
                  </Suspense>
                )}
                {btw && btw.convId === activeId && (
                  <Suspense fallback={null}>
                    <BtwCard btw={btw} onClose={closeBtw} />
                  </Suspense>
                )}
                {streaming && streamingId === activeId && pcControlling(liveActivities) && (
                  <Suspense fallback={null}>
                    <PcControlBar active shortcut={desktopBridge()?.platform === "win32"} onStop={stopStreaming} />
                  </Suspense>
                )}
                <ApprovalBar
                  prompt={confirmPrompt}
                  autoApproved={autoApproved}
                  streaming={streaming}
                  onAnswer={handleConfirm}
                  onCancelAuto={cancelAuto}
                />
                <QueueRows
                  items={queueOf(queues, activeId)}
                  steering={streamingId === activeId ? steering : []}
                  held={Boolean(heldQueues[queueKey])}
                  streaming={streaming}
                  {...queueActions}
                />
                <Composer
                  variant="thread"
                  followUp={messages.some((m) => m.role === "assistant" && (m.content.trim() || m.activities?.length))}
                  {...composerProps}
                  accessMode={{ mode: accessMode, workspaceName, onChange: changeAccessMode }}
                />
                <div className="composer-meta">
                  <SessionStats
                    turns={messages.filter((m) => m.role === "user" && !m.steered).length}
                    steps={messages.reduce((n, m) => n + (m.activities?.length ?? 0), 0) + (streamingId === activeId ? liveActivities.length : 0)}
                    usage={activeConversation?.usage}
                  />
                  <ContextRing
                    pct={usedPct}
                    tokensLabel={t("{n} token context", { n: contextWindow.toLocaleString(locale()) })}
                    onCompact={activeId && !streaming && model.trim() ? () => void handleCompactNow() : undefined}
                    onDrop={activeId && !streaming && model.trim() ? () => void handleCompactNow("drop") : undefined}
                    busy={compacting}
                  />
                </div>
              </div>
            </div>

            {splitPaneIds.length > 0 && (
              <Suspense fallback={null}>
                <SplitChats
                  paneIds={splitPaneIds}
                  mainId={activeId}
                  conversations={conversations}
                  folderId={selectedFolderId}
                  model={model}
                  providerId={providerId}
                  accessMode={accessMode}
                  onChangePaneId={(idx, nextId) => setSplitPaneIds((prev) => prev.map((x, i) => (i === idx ? nextId : x)))}
                  onClosePane={(idx) => setSplitPaneIds((prev) => prev.filter((_, i) => i !== idx))}
                  onAddPane={() =>
                    setSplitPaneIds((prev) => {
                      if (prev.length >= 3) return prev;
                      const used = new Set([activeId, ...prev]);
                      const next = conversations.find((c) => !used.has(c.id))?.id ?? "";
                      return [...prev, next];
                    })
                  }
                  onPromoteToMain={(cid) => {
                    const prevMain = activeId;
                    void selectConversation(cid);
                    setSplitPaneIds((prev) => prev.map((x) => (x === cid ? (prevMain ?? "") : x)));
                  }}
                  onConversationsChanged={() => void refresh()}
                />
              </Suspense>
            )}
          </div>
        )}
      </main>

      {/* Kanvas: large design canvas beside the chat (drag the divider), full screen, or over the chat on narrow screens */}
      {kanvasShown && (
        <>
          {!kanvasFull && (
            <ResizeHandle
              edge="right"
              label={t("Lebar chat")}
              width={kanvasChatW}
              min={320}
              max={Math.max(320, Math.round(window.innerWidth * 0.5))}
              defaultWidth={420}
              onResize={setChatWidth}
            />
          )}
          <Suspense fallback={null}>
            <Kanvas
              accessMode={accessMode}
              chatKey={kanvasKey}
              fullscreen={kanvasFull}
              onToggleFullscreen={() => setKanvasFull((v) => !v)}
              onClose={closeKanvas}
              fileTick={fileTick}
              focusProject={kanvasFocus}
              onCompose={composeFromKanvas}
              onDesignMode={() => changeMode("design")}
              onBuildChat={buildFromKanvas}
              onToast={setToast}
            />
          </Suspense>
        </>
      )}

      {/* Right panel: full-height card mirroring the sidebar; its own header holds the collapse button. */}
      {panelPresence.mounted && (
        <>
          <div className={`rp-backdrop ${panelPresence.closing ? "closing" : ""}`} onClick={panelPresence.closing ? undefined : toggleRight} />
          {!panelPresence.closing && (
          <ResizeHandle
            edge="left"
            label={t("Lebar panel kanan")}
            width={layout.panel}
            min={PANEL_MIN}
            max={layout.panelMax}
            defaultWidth={PANEL_DEFAULT}
            onResize={layout.setPanel}
          />
          )}
          <Suspense fallback={null}>
            <RightPanel
              closing={panelPresence.closing}
              onOpenFolder={openWorkFolder}
              workspaceName={workspaceName}
              refreshToken={refreshToken}
              shells={shells}
              streaming={streaming}
              model={model}
              accessMode={accessMode}
              browserView={browserView && browserView.conversationId === activeId ? browserView : null}
              browserLive={streaming && streamingId === activeId}
              onStop={stopStreaming}
              onClose={toggleRight}
              openRequest={panelFile}
              fileTick={fileTick}
              terminalRequest={terminalRequest}
              conversationId={activeId ?? undefined}
              onAiReview={!streaming && model.trim() ? () => startCodeReview() : undefined}
              onUserSavedFile={() => {
                setFileTick((n) => n + 1);
                setMessages((prev) =>
                  prev.map((m) =>
                    m.checks?.items.some((it) => !it.stale)
                      ? { ...m, checks: { ...m.checks, items: m.checks.items.map((it) => (it.stale ? it : { ...it, stale: true })) } }
                      : m
                  )
                );
              }}
              onSendToChat={(text) => {
                // While the agent works, the text waits in the chat box (Enter queues it)
                if (streaming) {
                  setInput((prev) => (prev.trim() ? `${prev}\n\n${text}` : text));
                  setToast(t("Ditambahkan ke kotak chat"));
                } else void send(text);
                if (window.innerWidth <= MOBILE_BP) toggleRight();
              }}
              onPutInChat={(text) => {
                setInput((prev) => (prev.trim() ? `${prev}\n\n${text}` : text));
                // Phones: the panel covers the chat box, so close it to show where the text went
                if (window.innerWidth <= MOBILE_BP) toggleRight();
                else setToast(t("Ditambahkan ke kotak chat"));
              }}
              onMention={(path) => {
                setInput((prev) => dropMention(prev, prev.length, prev.length, path).text);
                // Phones: the panel covers the chat box, so close it to show where the file went
                if (window.innerWidth <= MOBILE_BP) toggleRight();
                else setToast(t("Ditambahkan ke kotak chat"));
              }}
            />
          </Suspense>
        </>
      )}

      {launcherOpen && (
        <Suspense fallback={null}>
          <QuickLauncher
            runningIds={streamingId ? [streamingId] : []}
            conversations={conversations}
            model={model}
            providerId={providerId}
            folderId={selectedFolderId}
            onStartTask={(prompt) => void send(prompt, { freshSession: true })}
            onOpenConversation={(cid) => void selectConversation(cid)}
            onClose={() => setLauncherOpen(false)}
          />
        </Suspense>
      )}

      {settingsPresence.mounted && (
        <Suspense fallback={null}>
          <Settings
            closing={settingsPresence.closing}
            theme={theme}
            setTheme={setTheme}
            accent={accent}
            setAccent={setAccent}
            serverConfig={serverConfig}
            serverUrl={serverUrl}
            authToken={authToken}
            onSaveConnection={handleSaveConnection}
            initialTab={settingsTab}
            initialBuiltin={settingsBuiltin}
            providers={providers}
            onProvidersChanged={loadProviders}
            canInstallPwa={Boolean(installPrompt)}
            onInstallPwa={triggerPwaInstall}
            currentModel={{ providerId, model }}
            recentModels={recentModels}
            folders={folders}
            onOpenConversation={(id) => {
              setSettingsOpen(false);
              refresh().then(() => selectConversation(id));
            }}
            onUpdateInfo={setUpdate}
            onClose={closeSettings}
          />
        </Suspense>
      )}

      {fullAccessAsk && (
        <FullAccessNotice
          onCancel={() => setFullAccessAsk(false)}
          onConfirm={() => {
            acknowledgeFullAccess();
            setFullAccessAsk(false);
            setAccessMode("danger-full-access");
            saveAccessMode("danger-full-access");
          }}
        />
      )}

      {restoreTurnId !== null && activeId && (
        <Suspense fallback={null}>
          <RestoreDialog
            mode="restore"
            conversationId={activeId}
            turnId={restoreTurnId}
            onCancel={() => setRestoreTurnId(null)}
            onDone={finishRestore}
          />
        </Suspense>
      )}

      {undoOpen && activeId && (
        <Suspense fallback={null}>
          <RestoreDialog mode="undo" conversationId={activeId} onCancel={() => setUndoOpen(false)} onUndone={finishUndoRestore} />
        </Suspense>
      )}

      {undoToast ? (
        <div className="toast toast-undo" role="status">
          <span>{undoToast.text}</span>
          <button type="button" className="toast-action" onClick={undoToast.undo}>
            {t("Urungkan")}
          </button>
        </div>
      ) : (
        toast && <div className="toast">{toast}</div>
      )}
    </div>
  );
}

function ContextRing({
  pct,
  tokensLabel,
  onCompact,
  onDrop,
  busy,
}: {
  pct: number;
  tokensLabel: string;
  onCompact?: () => void;
  onDrop?: () => void;
  busy?: boolean;
}) {
  const r = 6;
  const c = 2 * Math.PI * r;
  const level = pct >= 85 ? "high" : pct >= 50 ? "mid" : "low";
  const [open, setOpen] = useState(false);
  useBackLayer(open, () => setOpen(false));
  const wrapRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <span className="ctx-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`ctx-ring ${level}${busy ? " busy" : ""}`}
        title={t("Perkiraan pemakaian konteks · {tokens}", { tokens: tokensLabel })}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16">
          <circle cx="8" cy="8" r={r} className="ctx-track" />
          <circle
            cx="8"
            cy="8"
            r={r}
            className="ctx-fill"
            strokeDasharray={`${(Math.max(pct, 2) / 100) * c} ${c}`}
            transform="rotate(-90 8 8)"
          />
        </svg>
        <span>{pct}%</span>
      </button>
      {open && (
        <div className="ctx-pop" role="dialog" aria-label={t("Konteks")}>
          <div className="ctx-pop-title">{t("Perkiraan pemakaian konteks · {tokens}", { tokens: tokensLabel })}</div>
          <p className="ctx-pop-hint">{t("Saat hampir penuh, pesan lama diringkas atau dibuang dari ingatan model (atur di Settings → Agent). Riwayat di layar tetap utuh dan bisa dicari.")}</p>
          <button
            type="button"
            className="btn-secondary ctx-pop-btn"
            disabled={!onCompact || busy}
            onClick={() => {
              setOpen(false);
              onCompact?.();
            }}
          >
            📝 {busy ? t("Meringkas…") : t("Ringkas sekarang")}
          </button>
          <button
            type="button"
            className="btn-secondary ctx-pop-btn"
            disabled={!onDrop || busy}
            title={t("Gratis: tidak memanggil model. Pesan lama tetap tersimpan dan bisa dicari.")}
            onClick={() => {
              setOpen(false);
              onDrop?.();
            }}
          >
            ✂️ {t("Buang yang lama")}
          </button>
        </div>
      )}
    </span>
  );
}
