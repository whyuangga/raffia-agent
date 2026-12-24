import { lazy, Suspense, useEffect, useState } from "react";
import type { AccentTheme, Folder, ProviderInfo, PublicConfig, UpdateInfo } from "@raffia/shared";
import { tk, t, type TKey } from "../i18n";
import { IconArchive, IconBook, IconBrain, IconClock, IconCode, IconDatabase, IconGauge, IconKey, IconPhone, IconPlug, IconPuzzle, IconSettings, IconTerminal, IconX } from "./icons";
import { isNativeApp } from "../api";
import { loadChunk } from "../lazyChunk";
import ChunkError from "./ChunkError";
import GeneralPane from "./settings/GeneralPane";
import ModelsPane from "./settings/ModelsPane";
import PluginsPane from "./settings/PluginsPane";
import type { BuiltinId } from "./settings/BuiltinSettings";
import SkillsPane from "./settings/SkillsPane";
import MemoryPane from "./settings/MemoryPane";
import SchedulesPane from "./settings/SchedulesPane";
import DataPane from "./settings/DataPane";
import PhonePane from "./settings/PhonePane";
import EditorPane from "./settings/EditorPane";

// Loaded on demand (catalog, forms and brand glyphs are only needed when the MCP tab is opened).
const McpPane = lazy(loadChunk(() => import("./settings/McpPane"), () => ({ default: () => <ChunkError /> })));
const UsagePane = lazy(loadChunk(() => import("./settings/UsagePane"), () => ({ default: () => <ChunkError /> })));
const ShortcutsPane = lazy(loadChunk(() => import("./settings/ShortcutsPane"), () => ({ default: () => <ChunkError /> })));
const SshPane = lazy(loadChunk(() => import("./settings/SshPane"), () => ({ default: () => <ChunkError /> })));

export { ACCENTS } from "./settings/GeneralPane";

export type SettingsTab = "general" | "shortcuts" | "ssh" | "phone" | "editor" | "models" | "plugins" | "mcp" | "skills" | "memory" | "schedules" | "usage" | "data";

interface Props {
  theme: "light" | "dark";
  setTheme: (t: "light" | "dark") => void;
  accent: AccentTheme;
  setAccent: (a: AccentTheme) => void;
  serverConfig: PublicConfig | null;
  serverUrl: string;
  authToken: string;
  onSaveConnection: (serverUrl: string, authToken: string) => void;
  initialTab?: SettingsTab;
  /** Plugins tab: open this built-in plugin's settings right away (e.g. "voice" from the composer mic) */
  initialBuiltin?: BuiltinId;
  providers: ProviderInfo[];
  onProvidersChanged: () => Promise<void> | void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  /** Composer model + recent picks (defaults for scheduled tasks) */
  currentModel: { providerId: string; model: string };
  recentModels: { providerId: string; model: string }[];
  folders: Folder[];
  onOpenConversation: (id: string) => void;
  onUpdateInfo: (u: UpdateInfo) => void;
  onClose: () => void;
  /** Playing the exit animation (still mounted for a moment after closing) */
  closing?: boolean;
}

const TABS: { id: SettingsTab; label: TKey; Icon: typeof IconSettings }[] = [
  { id: "general", label: tk("General"), Icon: IconSettings },
  { id: "shortcuts", label: tk("Pintasan"), Icon: IconKey },
  { id: "ssh", label: tk("Server SSH"), Icon: IconTerminal },
  { id: "phone", label: tk("Akses dari HP"), Icon: IconPhone },
  { id: "editor", label: tk("Editor kode"), Icon: IconCode },
  { id: "models", label: tk("Models"), Icon: IconDatabase },
  { id: "plugins", label: tk("Plugins"), Icon: IconPuzzle },
  { id: "mcp", label: tk("MCP"), Icon: IconPlug },
  { id: "skills", label: tk("Skills"), Icon: IconBook },
  { id: "memory", label: tk("Memori"), Icon: IconBrain },
  { id: "schedules", label: tk("Tugas terjadwal"), Icon: IconClock },
  { id: "usage", label: tk("Pemakaian"), Icon: IconGauge },
  { id: "data", label: tk("Data"), Icon: IconArchive },
];

export default function Settings(p: Props) {
  const [tab, setTab] = useState<SettingsTab>(p.initialTab ?? "general");
  const { onClose } = p;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Let inner editors (e.g. provider form) handle Escape first.
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className={`modal-backdrop ${p.closing ? "closing" : ""}`} onMouseDown={p.closing ? undefined : onClose}>
      <div
        className={`modal settings-modal ${p.closing ? "closing" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <nav className="settings-nav" aria-label={t("Kategori settings")}>
          <div className="settings-title">Settings</div>
          <div className="settings-tabs" role="tablist">
            {/* The phone app is the phone: "Phone access" and code editors belong to the PC */}
            {TABS.filter((x) => (x.id !== "phone" && x.id !== "editor") || !isNativeApp()).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={`settings-tab ${tab === id ? "active" : ""}`}
                onClick={() => setTab(id)}
              >
                <Icon size={17} />
                <span>{t(label)}</span>
              </button>
            ))}
          </div>
        </nav>

        <div className="settings-body">
          <button type="button" className="ghost-icon settings-close" onClick={onClose} aria-label={t("Tutup")}>
            <IconX size={17} />
          </button>
          <div className="settings-scroll" role="tabpanel">
            {tab === "general" && (
              <GeneralPane
                theme={p.theme}
                setTheme={p.setTheme}
                accent={p.accent}
                setAccent={p.setAccent}
                serverConfig={p.serverConfig}
                serverUrl={p.serverUrl}
                authToken={p.authToken}
                onSaveConnection={p.onSaveConnection}
                canInstallPwa={p.canInstallPwa}
                onInstallPwa={p.onInstallPwa}
                onUpdateInfo={p.onUpdateInfo}
              />
            )}
            {tab === "phone" && <PhonePane />}
            {tab === "shortcuts" && (
              <Suspense fallback={null}>
                <ShortcutsPane />
              </Suspense>
            )}
            {tab === "ssh" && (
              <Suspense fallback={null}>
                <SshPane />
              </Suspense>
            )}
            {tab === "editor" && <EditorPane />}
            {tab === "models" && <ModelsPane providers={p.providers} onChanged={p.onProvidersChanged} />}
            {tab === "plugins" && (
              <PluginsPane
                enabled={p.serverConfig?.pluginsEnabled !== false}
                initialDetail={p.initialTab === "plugins" ? p.initialBuiltin : undefined}
              />
            )}
            {tab === "mcp" && (
              <Suspense fallback={null}>
                <McpPane enabled={p.serverConfig?.mcpEnabled !== false} />
              </Suspense>
            )}
            {tab === "skills" && <SkillsPane />}
            {tab === "memory" && <MemoryPane />}
            {tab === "data" && <DataPane />}
            {tab === "usage" && (
              <Suspense fallback={null}>
                <UsagePane />
              </Suspense>
            )}
            {tab === "schedules" && (
              <SchedulesPane
                providers={p.providers}
                current={p.currentModel}
                recent={p.recentModels}
                folders={p.folders}
                onOpenConversation={p.onOpenConversation}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
