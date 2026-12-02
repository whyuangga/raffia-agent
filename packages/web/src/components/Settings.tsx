import { useEffect, useState } from "react";
import type { AccentTheme, ProviderInfo, PublicConfig } from "@rune/shared";
import { IconBook, IconDatabase, IconPuzzle, IconSettings, IconX } from "./icons";
import GeneralPane from "./settings/GeneralPane";
import ModelsPane from "./settings/ModelsPane";
import PluginsPane from "./settings/PluginsPane";
import SkillsPane from "./settings/SkillsPane";

export { ACCENTS } from "./settings/GeneralPane";

export type SettingsTab = "general" | "models" | "plugins" | "skills";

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
  providers: ProviderInfo[];
  onProvidersChanged: () => Promise<void> | void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onClose: () => void;
}

const TABS: { id: SettingsTab; label: string; Icon: typeof IconSettings }[] = [
  { id: "general", label: "General", Icon: IconSettings },
  { id: "models", label: "Models", Icon: IconDatabase },
  { id: "plugins", label: "Plugins", Icon: IconPuzzle },
  { id: "skills", label: "Skills", Icon: IconBook },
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
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <nav className="settings-nav" aria-label="Kategori settings">
          <div className="settings-title">Settings</div>
          <div className="settings-tabs" role="tablist">
            {TABS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={`settings-tab ${tab === id ? "active" : ""}`}
                onClick={() => setTab(id)}
              >
                <Icon size={17} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </nav>

        <div className="settings-body">
          <button type="button" className="ghost-icon settings-close" onClick={onClose} aria-label="Tutup">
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
              />
            )}
            {tab === "models" && <ModelsPane providers={p.providers} onChanged={p.onProvidersChanged} />}
            {tab === "plugins" && <PluginsPane enabled={p.serverConfig?.pluginsEnabled !== false} />}
            {tab === "skills" && <SkillsPane />}
          </div>
        </div>
      </div>
    </div>
  );
}
